import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { queryFliggyDetails } from './fliggy-hotel.js';
import { fliggyUrl } from './fliggy-session.js';

const LOCAL_FLYAI_BIN = path.join(process.cwd(), 'node_modules', '.bin', 'flyai');

function getFlyaiBin() {
  if (fs.existsSync(LOCAL_FLYAI_BIN)) return LOCAL_FLYAI_BIN;
  return 'flyai';
}

// 确保容器/本机的 ~/.flyai/config.json 写入了环境变量中的 FLYAI_API_KEY
export function ensureFlyaiConfig() {
  const key = (process.env.FLYAI_API_KEY || '').trim();
  if (!key || key === 'your_flyai_api_key_here') return false;
  const dir = path.join(os.homedir(), '.flyai');
  const file = path.join(dir, 'config.json');
  fs.mkdirSync(dir, { recursive: true });
  let cfg = {};
  try {
    if (fs.existsSync(file)) cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    cfg = {};
  }
  if (cfg.FLYAI_API_KEY !== key) {
    cfg.FLYAI_API_KEY = key;
    fs.writeFileSync(file, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  }
  return true;
}

// 全局串行队列 + 请求间隔，避免触发飞猪 MCP 429 频率限制
let queueTail = Promise.resolve();
let lastCallAt = 0;
const MIN_GAP_MS = 2800;

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function execFlyaiOnce(args) {
  return new Promise((resolve, reject) => {
    execFile(getFlyaiBin(), args, { timeout: 30000, maxBuffer: 5 * 1024 * 1024 }, (err, stdout, stderr) => {
      const out = (stdout || '').trim();
      const errText = (stderr || '').trim();
      if (err) {
        const msg = errText || out || err.message;
        const e = new Error(msg);
        e.isRateLimit = /429|Rate limit/i.test(msg);
        return reject(e);
      }
      try {
        resolve(JSON.parse(out));
      } catch {
        reject(new Error(`FlyAI 返回非 JSON: ${out.slice(0, 200)}`));
      }
    });
  });
}

export function callFlyai(args) {
  ensureFlyaiConfig();
  const job = queueTail.then(async () => {
    const wait = MIN_GAP_MS - (Date.now() - lastCallAt);
    if (wait > 0) await sleep(wait);

    let attempt = 0;
    while (true) {
      lastCallAt = Date.now();
      try {
        return await execFlyaiOnce(args);
      } catch (err) {
        attempt += 1;
        if (err.isRateLimit && attempt <= 2) {
          await sleep(5000 * attempt);
          continue;
        }
        throw err;
      }
    }
  });
  queueTail = job.catch(() => {});
  return job;
}

function parsePriceNumber(val) {
  if (val === null || val === undefined) return null;
  const s = String(val).replace(/,/g, '');
  if (/x/i.test(s)) return null; // 未配置正式 Key 时会出现 ¥6xx 打码价
  const m = s.match(/(\d+(?:\.\d+)?)/);
  return m ? Number(m[1]) : null;
}

function formatJourney(j) {
  const segs = j.segments || [];
  if (!segs.length) return '';
  const dep = (segs[0].depDateTime || '').slice(5, 16);
  const arr = (segs[segs.length - 1].arrDateTime || '').slice(5, 16);
  const flights = segs.map(s => `${s.marketingTransportName || ''}${s.marketingTransportNo || ''}`).join('+');
  const via = segs.slice(0, -1).map(s => s.arrCityName).filter(Boolean).join('+');
  const td = Number(j.totalDuration || 0);
  const durStr = td ? `${Math.floor(td / 60)}h${td % 60}m` : '';
  return `${dep}→${arr} ${flights}${via ? `(经${via})` : '(直飞)'}${durStr ? ' ' + durStr : ''}`;
}

function minSeatsOfItem(item) {
  const quantities = [];
  for (const j of item.journeys || []) {
    for (const s of j.segments || []) {
      const q = Number(s.quantity);
      if (Number.isFinite(q) && q > 0) quantities.push(q);
    }
  }
  return quantities.length ? Math.min(...quantities) : null;
}

function flightNumbersOfItem(item) {
  const nums = [];
  for (const j of item.journeys || []) {
    for (const s of j.segments || []) {
      if (s.marketingTransportNo) nums.push(String(s.marketingTransportNo).toUpperCase());
    }
  }
  return nums;
}

function extractJourneysDetail(item) {
  const js = item.journeys || [];
  return js.map((j, idx) => ({
    label: js.length > 1 ? (idx === 0 ? '去程' : '返程') : '行程',
    segments: (j.segments || []).map(s => ({
      number: String(s.marketingTransportNo || '').trim().toUpperCase(),
      flightNo: `${s.marketingTransportName || ''}${s.marketingTransportNo || ''}`,
      depTime: (s.depDateTime || '').slice(5, 16),
      arrTime: (s.arrDateTime || '').slice(5, 16),
      depCity: s.depCityName || s.depAirportName || '',
      arrCity: s.arrCityName || s.arrAirportName || '',
    })),
  }));
}

export async function searchFlightsRaw({ origin, destination, dep_date, back_date }) {
  const args = [
    'search-flight',
    '--origin', origin,
    '--destination', destination,
    '--dep-date', dep_date,
    '--sort-type', '3',
  ];
  if (back_date) {
    args.push('--back-date', back_date);
  }

  const res = await callFlyai(args);
  const items = res?.data?.itemList || [];
  if (!items.length) {
    return { items: [], message: res?.message || '暂无票源' };
  }

  const parsed = items.map(item => {
    const price = parsePriceNumber(item.ticketPrice ?? item.adultPrice);
    const journeys = (item.journeys || []).map(formatJourney);
    return {
      price,
      seats: minSeatsOfItem(item),
      flightNos: flightNumbersOfItem(item),
      summary: journeys.join(' ｜ '),
      outbound: journeys[0] || '',
      inbound: journeys[1] || '',
      journeysDetail: extractJourneysDetail(item),
      tags: item.tags || [],
      jumpUrl: item.jumpUrl || '',
    };
  }).filter(x => x.price !== null);

  parsed.sort((a, b) => a.price - b.price);
  return { items: parsed, message: parsed.length ? '' : '返回票价无法解析（请检查 FLYAI_API_KEY）' };
}

function pickFlight(parsed, preferredStr) {
  const prefTokens = (preferredStr || '')
    .trim()
    .toUpperCase()
    .split(/[,+\s/]+/)
    .filter(Boolean);
  if (prefTokens.length) {
    const prefMatch = parsed.find(x =>
      prefTokens.every(tok => x.flightNos.some(no => no === tok))
    );
    return prefMatch ? { chosen: prefMatch, matched: true } : { chosen: null, matched: false };
  }
  return { chosen: parsed[0], matched: false };
}

export async function queryFlightWatch(watch) {
  // 自由组合模式：分别查去程单程与返程单程，相加作为总价
  if (watch.combo_mode && watch.back_date) {
    const outRes = await searchFlightsRaw({
      origin: watch.origin,
      destination: watch.destination,
      dep_date: watch.dep_date,
      back_date: '',
    });
    if (!outRes.items.length) {
      return { status: 'empty', error_msg: `去程${outRes.message || '暂无票源'}` };
    }
    const inRes = await searchFlightsRaw({
      origin: watch.destination,
      destination: watch.origin,
      dep_date: watch.back_date,
      back_date: '',
    });
    if (!inRes.items.length) {
      return { status: 'empty', error_msg: `返程${inRes.message || '暂无票源'}` };
    }

    const outPick = pickFlight(outRes.items, watch.preferred_flight);
    if (!outPick.chosen) {
      return {
        status: 'empty',
        error_msg: `去程未匹配到指定航班 ${watch.preferred_flight}（本轮去程最低 ¥${outRes.items[0].price}）`,
      };
    }
    const inPick = pickFlight(inRes.items, watch.preferred_back_flight);
    if (!inPick.chosen) {
      return {
        status: 'empty',
        error_msg: `返程未匹配到指定航班 ${watch.preferred_back_flight}（本轮返程最低 ¥${inRes.items[0].price}）`,
      };
    }
    const totalPrice = Number((outPick.chosen.price + inPick.chosen.price).toFixed(2));
    const seatCandidates = [outPick.chosen.seats, inPick.chosen.seats].filter(
      s => s !== null && s !== undefined
    );
    const seatsLeft = seatCandidates.length ? Math.min(...seatCandidates) : null;

    return {
      status: 'ok',
      price: totalPrice,
      seats_left: seatsLeft,
      matched_name: `去 ¥${outPick.chosen.price} ${outPick.chosen.summary} ｜ 返 ¥${inPick.chosen.price} ${inPick.chosen.summary}`,
      booking_url: outPick.chosen.jumpUrl,
      extra_info: {
        combo_mode: true,
        matched_preferred: outPick.matched && inPick.matched,
        outbound_price: outPick.chosen.price,
        inbound_price: inPick.chosen.price,
        back_booking_url: inPick.chosen.jumpUrl,
        journeys: [
          {
            label: `去程（单程 ¥${outPick.chosen.price}）`,
            segments: outPick.chosen.journeysDetail?.[0]?.segments || [],
          },
          {
            label: `返程（单程 ¥${inPick.chosen.price}）`,
            segments: inPick.chosen.journeysDetail?.[0]?.segments || [],
          },
        ],
      },
    };
  }

  const { items: parsed, message } = await searchFlightsRaw({
    origin: watch.origin,
    destination: watch.destination,
    dep_date: watch.dep_date,
    back_date: watch.back_date,
  });

  if (!parsed.length) {
    return { status: 'empty', error_msg: message || '暂无票源' };
  }

  // 如果用户指定了关注航班号（如 MF8334 或 MF8334+MF8333），优先盯匹配所有指定航班号的方案
  const { chosen, matched: matchedByPreferred } = pickFlight(parsed, watch.preferred_flight);
  if (!chosen) {
    return {
      status: 'empty',
      error_msg: `未匹配到指定航班 ${watch.preferred_flight}（本轮全场最低 ¥${parsed[0].price}）`,
    };
  }

  return {
    status: 'ok',
    price: chosen.price,
    seats_left: chosen.seats,
    matched_name: chosen.summary,
    booking_url: chosen.jumpUrl,
    extra_info: {
      matched_preferred: matchedByPreferred,
      journeys: chosen.journeysDetail,
      overall_lowest_price: parsed[0].price,
      overall_lowest_summary: parsed[0].summary,
      top_options: parsed.slice(0, 5).map(o => ({
        price: o.price,
        seats: o.seats,
        outbound: o.outbound,
        inbound: o.inbound,
        tags: o.tags,
        jumpUrl: o.jumpUrl,
      })),
    },
  };
}

export async function searchHotelsRaw({ dest_name, keywords, check_in, check_out }) {
  const args = [
    'search-hotel',
    '--dest-name', dest_name || '巴厘岛',
    '--check-in-date', check_in,
    '--check-out-date', check_out,
  ];
  if (keywords) {
    args.push('--key-words', keywords);
  }
  const res = await callFlyai(args);
  const items = res?.data?.itemList || [];
  return items.map(it => ({
    name: it.name || '',
    price: parsePriceNumber(it.price),
    raw_price: it.price || '',
    star: it.star || '',
    address: it.address || '',
    score: it.score || '',
    detailUrl: it.detailUrl || '',
    mainPic: it.mainPic || '',
    shId: String(it.shId || ''),
  }));
}

export async function queryHotelWatch(watch, channel) {
  const items = await searchHotelsRaw({
    dest_name: watch.dest_name,
    keywords: watch.keywords || watch.name,
    check_in: watch.check_in,
    check_out: watch.check_out,
  });

  const result = matchFlyaiHotel(items, channel);
  if (result.status === 'ok' && /^[1-9]\d{0,15}$/.test(channel.hotel_id)) {
    const stay = { ...watch, hotel_id: channel.hotel_id };
    result.booking_url = fliggyUrl(stay);
    Object.assign(result.extra_info, await queryFliggyDetails(stay));
  }
  return result;
}

export function matchFlyaiHotel(items, channel) {
  const normalize = name => String(name || '').toLowerCase().replace(/\s/g, '');
  const matches = items.filter(it => channel.hotel_id
    ? String(it.shId) === channel.hotel_id
    : normalize(it.name) === normalize(channel.hotel_name));
  if (matches.length !== 1) {
    return { status: 'empty', error_msg: matches.length ? '有多家同名酒店，请重新选店' : '未匹配到指定飞猪酒店或该日期无房' };
  }
  const chosen = matches[0];
  if (!(chosen.price > 0)) return { status: 'empty', error_msg: '飞猪未显示有效房价，请检查授权或房态' };
  return {
    status: 'ok', price: chosen.price, matched_name: chosen.name, booking_url: chosen.detailUrl,
    extra_info: { exact_match: true, hotel_id: chosen.shId, star: chosen.star, address: chosen.address,
      score: chosen.score, mainPic: chosen.mainPic },
  };
}
