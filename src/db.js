import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(process.cwd(), 'data'));
fs.mkdirSync(DATA_DIR, { recursive: true });

const DB_PATH = path.join(DATA_DIR, 'tracker.db');
const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS flight_watches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    origin TEXT NOT NULL,
    destination TEXT NOT NULL,
    dep_date TEXT NOT NULL,
    back_date TEXT DEFAULT '',
    preferred_flight TEXT DEFAULT '',
    target_price REAL DEFAULT 0,
    low_seats_threshold INTEGER DEFAULT 3,
    enabled INTEGER DEFAULT 1,
    last_alert_price REAL,
    last_alert_seats INTEGER,
    last_alert_at TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS hotel_watches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    dest_name TEXT NOT NULL,
    keywords TEXT NOT NULL,
    area_tag TEXT DEFAULT '',
    check_in TEXT NOT NULL,
    check_out TEXT NOT NULL,
    target_price REAL DEFAULT 0,
    enabled INTEGER DEFAULT 1,
    last_alert_price REAL,
    last_alert_at TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS price_records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    watch_type TEXT NOT NULL,
    watch_id INTEGER NOT NULL,
    watch_name TEXT NOT NULL,
    checked_at TEXT NOT NULL,
    price REAL,
    matched_name TEXT DEFAULT '',
    seats_left INTEGER,
    extra_info TEXT DEFAULT '{}',
    booking_url TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'ok',
    error_msg TEXT DEFAULT ''
  );

  CREATE INDEX IF NOT EXISTS idx_records_watch
    ON price_records (watch_type, watch_id, checked_at DESC);

  CREATE TABLE IF NOT EXISTS alert_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    watch_type TEXT NOT NULL,
    watch_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    booking_url TEXT DEFAULT '',
    sent_at TEXT NOT NULL,
    bark_status TEXT NOT NULL,
    response_text TEXT DEFAULT ''
  );
`);

// 兼容旧库：补充自由组合模式字段
const flightCols = db.prepare('PRAGMA table_info(flight_watches)').all().map(c => c.name);
if (!flightCols.includes('combo_mode')) {
  db.exec('ALTER TABLE flight_watches ADD COLUMN combo_mode INTEGER DEFAULT 0');
}
if (!flightCols.includes('preferred_back_flight')) {
  db.exec("ALTER TABLE flight_watches ADD COLUMN preferred_back_flight TEXT DEFAULT ''");
}

// 旧监控和旧报价全部来源于飞猪。改选行程后保存旧历史，分开统计。
for (const table of ['flight_watches','price_records']) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all().map(c=>c.name);
  if (!columns.includes('source')) db.exec(`ALTER TABLE ${table} ADD COLUMN source TEXT NOT NULL DEFAULT 'flyai'`);
  if (!columns.includes('revision')) db.exec(`ALTER TABLE ${table} ADD COLUMN revision INTEGER NOT NULL DEFAULT 0`);
}
if (!flightCols.includes('selection_json')) {
  db.exec("ALTER TABLE flight_watches ADD COLUMN selection_json TEXT DEFAULT ''");
}

function flightRow(row) {
  if (!row) return row;
  const {selection_json, ...rest} = row;
  return {...rest, selection:selection_json ? JSON.parse(selection_json) : null};
}

export function nowShanghaiISO() {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(now);
  const map = Object.fromEntries(parts.map(p => [p.type, p.value]));
  return `${map.year}-${map.month}-${map.day} ${map.hour}:${map.minute}:${map.second}`;
}

const DEFAULT_SETTINGS = {
  bark_url: process.env.BARK_URL || '',
  bark_group: process.env.BARK_GROUP || 'TripPulse',
  bark_sound: process.env.BARK_SOUND || 'bell',
  serpapi_api_key: process.env.SERPAPI_API_KEY || '',
  cron_schedule: process.env.CRON_SCHEDULE || '*/30 * * * *',
  alert_cooldown_hours: process.env.ALERT_COOLDOWN_HOURS || '6',
  notify_on_new_low: 'true',
  notify_on_target: 'true',
  notify_on_low_seats: 'true',
};

const upsertSettingStmt = db.prepare(
  'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING'
);
for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
  upsertSettingStmt.run(k, String(v));
}

// 如果环境变量新配了 BARK_URL 而数据库里还是空的，自动同步一次
if (process.env.BARK_URL) {
  const cur = db.prepare('SELECT value FROM settings WHERE key = ?').get('bark_url');
  if (!cur || !cur.value) {
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run('bark_url', process.env.BARK_URL);
  }
}

// 首次启动自动预置方案 2 的长沙↔巴厘岛往返机票监控
const flightCount = db.prepare('SELECT COUNT(*) AS c FROM flight_watches').get().c;
if (flightCount === 0) {
  db.prepare(`
    INSERT INTO flight_watches
      (name, origin, destination, dep_date, back_date, preferred_flight, target_price, low_seats_threshold, enabled, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
  `).run(
    '长沙 ↔ 巴厘岛（方案2 往返）',
    '长沙',
    '巴厘岛',
    '2027-04-10',
    '2027-04-18',
    'MF8334',
    2200,
    3,
    nowShanghaiISO()
  );
}

export function getSettings() {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const out = { ...DEFAULT_SETTINGS };
  for (const r of rows) out[r.key] = r.value;
  return out;
}

export function saveSettings(patch) {
  const stmt = db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  );
  for (const [k, v] of Object.entries(patch)) {
    if (k in DEFAULT_SETTINGS && v !== undefined && v !== null) {
      stmt.run(k, String(v).trim());
    }
  }
  return getSettings();
}

// --- Flights ---
export function listFlightWatches() {
  return db.prepare('SELECT * FROM flight_watches ORDER BY id ASC').all().map(flightRow);
}

export function getFlightWatch(id) {
  return flightRow(db.prepare('SELECT * FROM flight_watches WHERE id = ?').get(id));
}

export function createFlightWatch(data) {
  const res = db.prepare(`
    INSERT INTO flight_watches
      (name, origin, destination, dep_date, back_date, preferred_flight, combo_mode, preferred_back_flight, target_price, low_seats_threshold, enabled, created_at, source, selection_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    data.name.trim(),
    data.origin.trim(),
    data.destination.trim(),
    data.dep_date.trim(),
    (data.back_date || '').trim(),
    (data.preferred_flight || '').trim().toUpperCase(),
    data.combo_mode ? 1 : 0,
    (data.preferred_back_flight || '').trim().toUpperCase(),
    Number(data.target_price) || 0,
    Number(data.low_seats_threshold ?? 3) || 0,
    data.enabled === false ? 0 : 1,
    nowShanghaiISO(), data.source || 'flyai', data.selection ? JSON.stringify(data.selection) : ''
  );
  return getFlightWatch(res.lastInsertRowid);
}

export function updateFlightWatch(id, data) {
  const cur = getFlightWatch(id);
  if (!cur) return null;
  const next = {...cur, ...data};
  const selection = next.selection ? JSON.stringify(next.selection) : '';
  const changed = ['origin','destination','dep_date','back_date','preferred_flight','preferred_back_flight']
    .some(k=>next[k] !== cur[k]) || Boolean(next.combo_mode)!==Boolean(cur.combo_mode) ||
    JSON.stringify(next.selection)!==JSON.stringify(cur.selection);
  db.prepare(`
    UPDATE flight_watches SET
      name = ?, origin = ?, destination = ?, dep_date = ?, back_date = ?,
      preferred_flight = ?, combo_mode = ?, preferred_back_flight = ?,
      target_price = ?, low_seats_threshold = ?, enabled = ?, selection_json = ?, revision = ?,
      last_alert_at = ?, last_alert_price = ?, last_alert_seats = ?
    WHERE id = ?
  `).run(
    (data.name ?? cur.name).trim(),
    (data.origin ?? cur.origin).trim(),
    (data.destination ?? cur.destination).trim(),
    (data.dep_date ?? cur.dep_date).trim(),
    (data.back_date ?? cur.back_date ?? '').trim(),
    (data.preferred_flight ?? cur.preferred_flight ?? '').trim().toUpperCase(),
    data.combo_mode !== undefined ? (data.combo_mode ? 1 : 0) : (cur.combo_mode || 0),
    (data.preferred_back_flight ?? cur.preferred_back_flight ?? '').trim().toUpperCase(),
    data.target_price !== undefined ? Number(data.target_price) || 0 : cur.target_price,
    data.low_seats_threshold !== undefined ? Number(data.low_seats_threshold) || 0 : cur.low_seats_threshold,
    data.enabled !== undefined ? (data.enabled ? 1 : 0) : cur.enabled,
    selection, cur.revision + Number(changed), changed ? null : cur.last_alert_at,
    changed ? null : cur.last_alert_price, changed ? null : cur.last_alert_seats, id
  );
  return getFlightWatch(id);
}

export function deleteFlightWatch(id) {
  db.prepare('DELETE FROM price_records WHERE watch_type = ? AND watch_id = ?').run('flight', id);
  db.prepare('DELETE FROM flight_watches WHERE id = ?').run(id);
}

export function markFlightAlerted(id, price, seats) {
  db.prepare(
    'UPDATE flight_watches SET last_alert_price = ?, last_alert_seats = ?, last_alert_at = ? WHERE id = ?'
  ).run(price, seats, nowShanghaiISO(), id);
}

// --- Hotels ---
export function listHotelWatches() {
  return db.prepare('SELECT * FROM hotel_watches ORDER BY id ASC').all();
}

export function getHotelWatch(id) {
  return db.prepare('SELECT * FROM hotel_watches WHERE id = ?').get(id);
}

export function createHotelWatch(data) {
  const name = data.name.trim();
  const res = db.prepare(`
    INSERT INTO hotel_watches
      (name, dest_name, keywords, area_tag, check_in, check_out, target_price, enabled, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    name,
    (data.dest_name || '巴厘岛').trim(),
    (data.keywords || name).trim(),
    (data.area_tag || '').trim(),
    data.check_in.trim(),
    data.check_out.trim(),
    Number(data.target_price) || 0,
    data.enabled === false ? 0 : 1,
    nowShanghaiISO()
  );
  return getHotelWatch(res.lastInsertRowid);
}

export function updateHotelWatch(id, data) {
  const cur = getHotelWatch(id);
  if (!cur) return null;
  db.prepare(`
    UPDATE hotel_watches SET
      name = ?, dest_name = ?, keywords = ?, area_tag = ?,
      check_in = ?, check_out = ?, target_price = ?, enabled = ?
    WHERE id = ?
  `).run(
    (data.name ?? cur.name).trim(),
    (data.dest_name ?? cur.dest_name).trim(),
    (data.keywords ?? cur.keywords).trim(),
    (data.area_tag ?? cur.area_tag ?? '').trim(),
    (data.check_in ?? cur.check_in).trim(),
    (data.check_out ?? cur.check_out).trim(),
    data.target_price !== undefined ? Number(data.target_price) || 0 : cur.target_price,
    data.enabled !== undefined ? (data.enabled ? 1 : 0) : cur.enabled,
    id
  );
  return getHotelWatch(id);
}

export function deleteHotelWatch(id) {
  db.prepare('DELETE FROM price_records WHERE watch_type = ? AND watch_id = ?').run('hotel', id);
  db.prepare('DELETE FROM hotel_watches WHERE id = ?').run(id);
}

export function markHotelAlerted(id, price) {
  db.prepare(
    'UPDATE hotel_watches SET last_alert_price = ?, last_alert_at = ? WHERE id = ?'
  ).run(price, nowShanghaiISO(), id);
}

// --- Records ---
export function insertPriceRecord(rec) {
  const res = db.prepare(`
    INSERT INTO price_records
      (watch_type, watch_id, watch_name, checked_at, price, matched_name, seats_left, extra_info, booking_url, status, error_msg, source, revision)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    rec.watch_type,
    rec.watch_id,
    rec.watch_name,
    rec.checked_at || nowShanghaiISO(),
    rec.price ?? null,
    rec.matched_name || '',
    rec.seats_left ?? null,
    typeof rec.extra_info === 'string' ? rec.extra_info : JSON.stringify(rec.extra_info || {}),
    rec.booking_url || '',
    rec.status || 'ok',
    rec.error_msg || '', rec.source || 'flyai', rec.revision || 0
  );
  return res.lastInsertRowid;
}

export function getWatchHistoryStats(watchType, watchId, revision = 0) {
  const agg = db.prepare(`
    SELECT
      COUNT(*) AS total_checks,
      SUM(CASE WHEN status = 'ok' AND price IS NOT NULL THEN 1 ELSE 0 END) AS ok_checks,
      MIN(CASE WHEN status = 'ok' AND price IS NOT NULL THEN price END) AS min_price,
      MAX(CASE WHEN status = 'ok' AND price IS NOT NULL THEN price END) AS max_price
    FROM price_records
    WHERE watch_type = ? AND watch_id = ? AND revision = ?
  `).get(watchType, watchId, revision);

  const recentOk = db.prepare(`
    SELECT id, checked_at, price, matched_name, seats_left, extra_info, booking_url
    FROM price_records
    WHERE watch_type = ? AND watch_id = ? AND revision = ? AND status = 'ok' AND price IS NOT NULL
    ORDER BY id DESC
    LIMIT 2
  `).all(watchType, watchId, revision);

  const latestAny = db.prepare(`
    SELECT id, checked_at, price, matched_name, seats_left, extra_info, booking_url, status, error_msg
    FROM price_records
    WHERE watch_type = ? AND watch_id = ? AND revision = ?
    ORDER BY id DESC
    LIMIT 1
  `).get(watchType, watchId, revision);

  const series = db.prepare(`
    SELECT checked_at, price, seats_left
    FROM price_records
    WHERE watch_type = ? AND watch_id = ? AND revision = ? AND status = 'ok' AND price IS NOT NULL
    ORDER BY id DESC
    LIMIT 120
  `).all(watchType, watchId, revision).reverse();

  return {
    total_checks: agg.total_checks || 0,
    ok_checks: agg.ok_checks || 0,
    min_price: agg.min_price ?? null,
    max_price: agg.max_price ?? null,
    latest: latestAny || null,
    latest_ok: recentOk[0] || null,
    prev_ok: recentOk[1] || null,
    series,
  };
}

export function listRecords({ watch_type, watch_id, limit = 200 } = {}) {
  const where = [];
  const params = [];
  if (watch_type) {
    where.push('watch_type = ?');
    params.push(watch_type);
  }
  if (watch_id) {
    where.push('watch_id = ?');
    params.push(Number(watch_id));
  }
  const sql = `
    SELECT * FROM price_records
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY id DESC
    LIMIT ?
  `;
  params.push(Math.min(Number(limit) || 200, 2000));
  return db.prepare(sql).all(...params);
}

export function insertAlertLog(log) {
  db.prepare(`
    INSERT INTO alert_logs (watch_type, watch_id, title, body, booking_url, sent_at, bark_status, response_text)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    log.watch_type,
    log.watch_id,
    log.title,
    log.body,
    log.booking_url || '',
    log.sent_at || nowShanghaiISO(),
    log.bark_status,
    log.response_text || ''
  );
}

export function listAlertLogs(limit = 50) {
  return db.prepare('SELECT * FROM alert_logs ORDER BY id DESC LIMIT ?').all(limit);
}

export function exportRecordsCsv() {
  const rows = db.prepare('SELECT * FROM price_records ORDER BY id DESC').all();
  const headers = ['ID', '类型', '平台', '监控项', '查询时间', '价格(CNY)', '匹配航班/酒店', '余票', '状态', '错误信息', '预订链接'];
  const esc = v => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [headers.join(',')];
  for (const r of rows) {
    lines.push([
      r.id,
      r.watch_type === 'flight' ? '机票' : '酒店',
      r.source === 'ctrip' ? '携程' : '飞猪',
      r.watch_name,
      r.checked_at,
      r.price ?? '',
      r.matched_name,
      r.seats_left ?? '',
      r.status,
      r.error_msg,
      r.booking_url,
    ].map(esc).join(','));
  }
  return '\uFEFF' + lines.join('\r\n');
}

export { DB_PATH };
