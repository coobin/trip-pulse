import fs from 'node:fs';
import { getPreview, startPreview } from './previews.js';
import path from 'node:path';
import express from 'express';
import { authelia } from './authelia.js';
import cron from 'node-cron';

// 启动前加载本地 .env（如果存在且环境变量未预设）
function loadDotEnv() {
  const envPath = path.join(process.cwd(), '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = val;
  }
}
loadDotEnv();

import {
  getSettings,
  saveSettings,
  listFlightWatches,
  getFlightWatch,
  createFlightWatch,
  updateFlightWatch,
  deleteFlightWatch,
  listHotelWatches,
  createHotelWatch,
  updateHotelWatch,
  deleteHotelWatch,
  getWatchHistoryStats,
  listRecords,
  listAlertLogs,
  exportRecordsCsv,
  nowShanghaiISO,
  DB_PATH,
} from './db.js';
import { ensureFlyaiConfig, searchFlightsRaw, searchHotelsRaw } from './flyai.js';
import { hotelUrl, searchCtripHotels, queryCtripHotel } from './ctrip-hotel.js';
import { validateStay } from './hotel-input.js';
import { searchLegs, validateFlight } from './flights.js';
import { accountAction, status as accountStatus } from './ctrip-session.js';
import { queryFliggyDetails } from './fliggy-hotel.js';
import { fliggyAction, fliggyStatus, fliggyUrl } from './fliggy-session.js';
import { ctripUrl, clearPreview } from './ctrip.js';
import { searchGoogleFlights } from './serpapi.js';
import { sendBark } from './bark.js';
import { runCheckAll, getMonitorState } from './monitor.js';

const app = express();
const authenticate = authelia();
if (authenticate) app.use(authenticate);
app.use(express.json());
app.use(express.static(path.join(process.cwd(), 'public')));

let scheduledTask = null;
let activeCronExpr = null;

function setupCron(expr) {
  if (!cron.validate(expr)) {
    throw new Error(`无效的 Cron 表达式：${expr}`);
  }
  if (scheduledTask) {
    scheduledTask.stop();
    scheduledTask = null;
  }
  activeCronExpr = expr;
  scheduledTask = cron.schedule(
    expr,
    () => {
      console.log(`[cron] ${nowShanghaiISO()} 触发定时查价 (${expr})`);
      runCheckAll().catch(err => console.error('[cron] 查价异常:', err));
    },
    { timezone: 'Asia/Shanghai' }
  );
  console.log(`[cron] 定时任务已启动: "${expr}" (Asia/Shanghai)`);
}

function enrichWatch(type, w) {
  if (type === 'hotel') {
    const channels = w.channels.map(c => ({
      ...c,
      stats: formatStats(getWatchHistoryStats(type, w.id, c.revision, c.source)),
      ctrip_url: c.source === 'ctrip' ? hotelUrl({ ...w, hotel_id: c.hotel_id }) : '',
    }));
    // 单平台旧客户端仍从顶层读取统计。
    return { ...w, enabled: Boolean(w.enabled), channels, stats: channels[0]?.stats };
  }
  let ctrip_url = '';
  try { ctrip_url = ctripUrl(w); } catch { /* 未映射的城市不能生成链接 */ }
  return {
    ...w, ctrip_url, enabled: Boolean(w.enabled),
    stats: formatStats(getWatchHistoryStats(type, w.id, w.revision)),
  };
}

function formatStats(stats) {
  const latestPrice = stats.latest_ok?.price ?? null;
  const prevPrice = stats.prev_ok?.price ?? null;
  const delta = latestPrice !== null && prevPrice !== null ? Number((latestPrice - prevPrice).toFixed(2)) : null;
  let extra = {};
  if (stats.latest_ok?.extra_info) {
    try {
      extra = JSON.parse(stats.latest_ok.extra_info);
    } catch {
      extra = {};
    }
  }
  return {
    total_checks: stats.total_checks,
    ok_checks: stats.ok_checks,
    min_price: stats.min_price,
    max_price: stats.max_price,
    latest_price: latestPrice,
    prev_price: prevPrice,
    delta,
    latest_checked_at: stats.latest?.checked_at || null,
    latest_ok_at: stats.latest_ok?.checked_at || null,
    latest_status: stats.latest?.status || null,
    latest_error: stats.latest?.error_msg || '',
    latest_matched_name: stats.latest_ok?.matched_name || '',
    latest_seats_left: stats.latest_ok?.seats_left ?? null,
    latest_booking_url: stats.latest_ok?.booking_url || '',
    extra,
    series: stats.series,
    ...(stats.free && { free: stats.free }),
  };
}

// --- API Routes ---
app.get('/api/overview', (req, res) => {
  const settings = getSettings();
  const flights = listFlightWatches().map(w => enrichWatch('flight', w));
  const hotels = listHotelWatches().map(w => enrichWatch('hotel', w));
  res.json({
    server_time: nowShanghaiISO(),
    cron_schedule: activeCronExpr,
    flyai_key_configured: ensureFlyaiConfig(),
    bark_configured: Boolean(settings.bark_url),
    monitor: getMonitorState(),
    flights,
    hotels,
  });
});

app.get('/api/records', (req, res) => {
  const { watch_type, watch_id, limit } = req.query;
  res.json({ records: listRecords({ watch_type, watch_id, limit }) });
});

app.get('/api/records.csv', (req, res) => {
  const csv = exportRecordsCsv();
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="trip-pulse-history.csv"');
  res.send(csv);
});

app.get('/api/alerts', (req, res) => {
  res.json({ alerts: listAlertLogs(100) });
});

function accountRoutes(provider, name, status, operate) {
  app.get('/api/' + provider + '/status', (req,res) => {
    res.set('Cache-Control','no-store');
    try { res.json(status()); }
    catch { res.status(500).json({error:name+'会话读取失败'}); }
  });
  app.post('/api/' + provider + '/session', (req,res) => {
    res.set('Cache-Control','no-store');
    if (!req.is('application/json') || !req.get('Origin') ||
        !['http://','https://'].some(scheme => req.get('Origin') === scheme + req.get('host'))) {
      return res.status(403).json({error:'请从本机看板操作'+name+'账号'});
    }
    const {action,token} = req.body || {};
    try {
      res.json(operate(action,token));
    } catch (err) {
      res.status(409).json({error:/^(携程|已有|无效|飞猪|淘宝|请先在酒店)/.test(err.message) ? err.message : name+'会话读写失败'});
    }
  });
}

accountRoutes('ctrip','携程',accountStatus,(action,token) => {
  const result = accountAction(action,token);
  if (action === 'logout') clearPreview();
  return result;
});
accountRoutes('fliggy','飞猪',fliggyStatus,(action,token) => {
  let stay;
  if (action === 'start' || action === 'check') {
    for (const w of listHotelWatches()) {
      const channel = w.channels.find(c => c.source === 'flyai' && /^[1-9]\d{0,15}$/.test(c.hotel_id));
      if (channel) {
        stay = {hotel_id:channel.hotel_id, check_in:w.check_in, check_out:w.check_out};
        break;
      }
    }
  }
  return fliggyAction(action,token,stay);
});

// 浏览器查价可能超过代理的单次请求超时。只在内存里短暂保留预览，巡检不读这里。
app.get(['/api/flights/legs/:id', '/api/hotels/preview/:id'], getPreview);

// Flights CRUD
app.post('/api/flights/legs', async (req,res) => {
  const {source, origin, destination, dep_date, back_date, combo_mode, out} = req.body || {};
  const q = {source,origin,destination,dep_date,back_date,combo_mode};
  if (!['ctrip','flyai'].includes(source) || !origin || !destination || !dep_date ||
      (combo_mode && !back_date) || (back_date && back_date < dep_date)) {
    return res.status(400).json({error:'请检查平台、出发地、目的地与行程日期'});
  }
  try {
    if (req.body.async && source === 'ctrip') {
      return startPreview(res, progress => searchLegs(q, out, undefined, progress), { flight: true });
    }
    const result = await searchLegs(q,out);
    res.json(result);
  } catch (err) {
    res.status(502).json({error:err.message});
  }
});

app.post('/api/flights/preview', async (req, res) => {
  const { origin, destination, dep_date, back_date } = req.body || {};
  if (!origin || !destination || !dep_date) {
    return res.status(400).json({ error: '请先填写出发城市、目的城市和去程日期' });
  }
  try {
    const { items, message } = await searchFlightsRaw({
      origin: String(origin).trim(),
      destination: String(destination).trim(),
      dep_date: String(dep_date).trim(),
      back_date: back_date ? String(back_date).trim() : '',
    });
    res.json({ items: items.slice(0, 20), message });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/flights/compare', async (req, res) => {
  const { origin, destination, dep_date, back_date } = req.body || {};
  if (!origin || !destination || !dep_date) {
    return res.status(400).json({ error: '请先填写出发城市、目的城市和去程日期' });
  }
  try {
    const settings = getSettings();
    const result = await searchGoogleFlights({
      apiKey: settings.serpapi_api_key,
      departureToken: req.body.departure_token,
      origin: String(origin).trim(),
      destination: String(destination).trim(),
      dep_date: String(dep_date).trim(),
      back_date: back_date ? String(back_date).trim() : '',
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/flights', (req, res) => {
  const { name, origin, destination, dep_date } = req.body || {};
  if (!name || !origin || !destination || !dep_date) {
    return res.status(400).json({ error: '名称、出发地、目的地、出发日期为必填项' });
  }
  try { validateFlight(req.body); }
  catch (err) { return res.status(400).json({error:err.message}); }
  const created = createFlightWatch(req.body);
  res.status(201).json(enrichWatch('flight', created));
  if (created.enabled) runCheckAll({ onlyType: 'flight', onlyId: created.id }).catch(err =>
    console.error('[server] 新增机票自动首查失败:', err)
  );
});

app.put('/api/flights/:id', (req, res) => {
  const old = getFlightWatch(Number(req.params.id));
  if (!old) return res.status(404).json({error:'监控项不存在'});
  if (req.body.source && req.body.source !== old.source) return res.status(400).json({error:'切换平台请新建监控，以保留独立历史'});
  try { validateFlight({...old,...req.body,source:old.source}); }
  catch (err) { return res.status(400).json({error:err.message}); }
  const updated = updateFlightWatch(old.id, req.body || {});
  if (!updated) return res.status(404).json({ error: '未找到该机票监控项' });
  res.json(enrichWatch('flight', updated));
});

app.delete('/api/flights/:id', (req, res) => {
  deleteFlightWatch(Number(req.params.id));
  res.json({ ok: true });
});

// Hotels CRUD + Live Preview
app.post('/api/hotels/preview', async (req, res) => {
  const { source = 'flyai', dest_name, keywords, check_in, check_out, hotel_id } = req.body || {};
  const stay = { check_in, check_out, hotel_id: String(hotel_id || '') };
  try {
    validateStay(stay);
    if (!['ctrip','flyai'].includes(source)) throw Error('不支持该平台');
    if (hotel_id) (source === 'ctrip' ? hotelUrl : fliggyUrl)(stay);
  } catch (err) { return res.status(400).json({ error: err.message }); }
  const run = async () => {
    if (source === 'ctrip') {
      if (hotel_id) return { quote: await queryCtripHotel(stay) };
      const items = await searchCtripHotels(String(keywords || '').trim());
      return { items: items.map(it => ({ ...it, detailUrl: hotelUrl({ ...stay, hotel_id: it.hotel_id }) })) };
    }
    if (hotel_id) return { quote: { booking_url: fliggyUrl(stay), extra_info: await queryFliggyDetails(stay) } };
    try {
      const items = await searchHotelsRaw({ dest_name, keywords, check_in, check_out });
      return { items: items.slice(0, 10).map(it => ({ ...it, hotel_id: it.shId })) };
    } catch {
      throw Error('飞猪酒店搜索失败，请检查平台授权或稍后重试');
    }
  };
  if (req.body.async) return startPreview(res, run);
  try { res.json(await run()); }
  catch (err) { res.status(502).json({ error: err.message }); }
});

function saveHotel(req, res) {
  const isNew = req.method === 'POST';
  let saved;
  try {
    saved = isNew ? createHotelWatch(req.body || {}) : updateHotelWatch(Number(req.params.id), req.body || {});
  } catch (err) {
    if (err.code || err instanceof TypeError) return res.status(500).json({ error: '酒店监控写入失败' });
    return res.status(400).json({ error: err.message });
  }
  if (!saved) return res.status(404).json({ error: '未找到该酒店监控项' });
  res.status(isNew ? 201 : 200).json(enrichWatch('hotel', saved));
}
app.post('/api/hotels', saveHotel);
app.put('/api/hotels/:id', saveHotel);

app.delete('/api/hotels/:id', (req, res) => {
  deleteHotelWatch(Number(req.params.id));
  res.json({ ok: true });
});

// Settings
app.get('/api/settings', (req, res) => {
  res.json(getSettings());
});

app.put('/api/settings', (req, res) => {
  const body = req.body || {};
  if (body.cron_schedule && !cron.validate(String(body.cron_schedule).trim())) {
    return res.status(400).json({ error: `无效的 Cron 表达式：${body.cron_schedule}` });
  }
  const saved = saveSettings(body);
  if (saved.cron_schedule !== activeCronExpr) {
    setupCron(saved.cron_schedule);
  }
  res.json(saved);
});

// Actions
app.post('/api/run-now', async (req, res) => {
  const { onlyType, onlyId } = req.body || {};
  try {
    if (req.body?.async && onlyType === 'hotel' && Number.isSafeInteger(onlyId) && onlyId > 0) {
      return startPreview(res, () => runCheckAll({ onlyType, onlyId }));
    }
    const summary = await runCheckAll({ onlyType, onlyId });
    res.json(summary);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/test-bark', async (req, res) => {
  const settings = getSettings();
  const barkUrl = req.body?.bark_url ?? settings.bark_url;
  const r = await sendBark({
    barkUrl,
    title: '✈️ TripPulse · 测试推送',
    body: `Bark 推送已打通！当前时间：${nowShanghaiISO()}\n后续机票或心仪酒店降价时，你会第一时间收到提醒。`,
    group: req.body?.bark_group || settings.bark_group,
    sound: req.body?.bark_sound || settings.bark_sound,
  });
  res.status(r.status === 'ok' ? 200 : 400).json(r);
});

// Boot
const PORT = Number(process.env.PORT) || 8787;
const settings = getSettings();
ensureFlyaiConfig();
setupCron(settings.cron_schedule);

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[server] TripPulse 已启动: http://0.0.0.0:${PORT}`);
  console.log(`[server] SQLite 数据文件: ${DB_PATH}`);

  // 首次部署若还没有任何查询记录，启动 3 秒后自动跑一轮初始化记录
  const existing = listRecords({ limit: 1 });
  if (existing.length === 0) {
    setTimeout(() => {
      console.log('[server] 检测到首次启动无历史记录，自动执行首轮查价...');
      runCheckAll().catch(err => console.error('[server] 首轮查价失败:', err));
    }, 3000);
  }
});
