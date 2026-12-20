import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { matchQuote, validateFlight, isSeatsMonitoringEnabled } from '../src/flights.js';
import { ctripUrl, parseCard } from '../src/ctrip.js';

const leg = (key, price) => ({ key, price, segments: [], url: 'https://example.com/' + key });
const out = leg('MF8334+MF891@14:00', 2100);
const b1 = leg('MF892+MF8831@00:30', 2500);
const b2 = leg('MF892+MF8247@00:30', 2300);
test('余票阈值为 0 时只监控价格', () => {
  assert.equal(isSeatsMonitoringEnabled(0), false);
  assert.equal(isSeatsMonitoringEnabled('0'), false);
  assert.equal(isSeatsMonitoringEnabled(3), true);
});
const q = {
  origin: '长沙',
  destination: '巴厘岛',
  dep_date: '2027-04-10',
  back_date: '2027-04-18',
  source: 'ctrip',
  selection: { out: out.key, backs: [b1.key, b2.key] },
};
test('携程生成去程、返程日期及城市代码，拒绝不完整的选择', () => {
  assert.ok(ctripUrl(q).includes('round-csx-dps?depdate=2027-04-10_2027-04-18&'));
  assert.ok(ctripUrl({ ...q, back_date: '' }).includes('oneway-csx-dps'));
  assert.throws(() => validateFlight({ ...q, selection: null }));
  assert.throws(() => validateFlight({ ...q, selection: { out: out.key, backs: [] } }));
  validateFlight(q);
  validateFlight({ ...q, selection: null, source: 'flyai' });
});
test('携程往返列表只接受完整含税价格，保留跨日到达和航段顺序', () => {
  const row = {
    price: '¥2,302',
    tip: '往返含税价',
    days: '+1天',
    start: '22:10',
    end: '23:05',
    numbers: ['MF8202 波音', 'MF891 空客'],
    seats: '剩4张',
  };
  const item = parseCard(row, '2027-12-31', true);
  assert.equal(item.segments[0].arrTime, '01-01 23:05');
  assert.equal(item.key, 'MF8202+MF891@22:10');
  assert.equal(item.price, 2302);
  assert.equal(item.seats, 4);
  for (const patch of [{ price: '+¥85' }, { price: '¥2xx' }, { tip: '单程' }, { price: '' }, { numbers: [] }]) {
    assert.equal(parseCard({ ...row, ...patch }, '2027-12-31', true), null);
  }
});
test('只从可接受返程中取最低往返总价，忽略其他低价和去程起价', () => {
  const result = matchQuote(q, { out, items: [b1, leg('CA992@22:00', 1000), b2] });
  assert.equal(result.price, 2300);
  assert.match(result.matched_name, /MF8247/);
  assert.equal(result.extra_info.source, 'ctrip');
});
test('前缀相似、次序错误、额外航段、时刻变更、未返回指定去程均不记价', () => {
  for (const key of [
    'MF892+MF88310@00:30',
    'MF8831+MF892@00:30',
    'MF892+MF8831+CA123@00:30',
    'MF892+MF8831@00:45',
  ]) {
    const result = matchQuote(q, { out, items: [leg(key, 800)] });
    assert.equal(result.status, 'empty');
    assert.equal(result.price, undefined);
  }
  assert.equal(matchQuote(q, { items: [b1] }).status, 'empty');
  assert.equal(matchQuote(q, { out: b2, items: [b1] }).status, 'empty');
});
test('两张单程才相加，两张预订链接都要保留', () => {
  const result = matchQuote({ ...q, combo_mode: true }, { out, items: [b1, b2] });
  assert.equal(result.price, 4400);
  assert.equal(result.booking_url, out.url);
  assert.equal(result.extra_info.back_booking_url, b2.url);
  assert.equal(
    matchQuote({ ...q, back_date: '', selection: { out: out.key, backs: [] } }, { out, items: [out] }).price,
    2100,
  );
});
test('旧库升级不丢历史，调阈值保留统计，改选返程分开统计', async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'trip-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  process.env.DATA_DIR = dir;
  const old = new DatabaseSync(path.join(dir, 'tracker.db'));
  old.exec(`CREATE TABLE flight_watches(id INTEGER PRIMARY KEY, name TEXT, origin TEXT, destination TEXT,
    dep_date TEXT,back_date TEXT,preferred_flight TEXT,target_price REAL,low_seats_threshold INTEGER,
    enabled INTEGER,created_at TEXT,last_alert_at TEXT,last_alert_seats INTEGER,last_alert_price REAL);
    INSERT INTO flight_watches(id,name) VALUES(1,'旧监控');
    CREATE TABLE price_records(id INTEGER PRIMARY KEY,watch_type TEXT,watch_id INTEGER,
      watch_name TEXT,checked_at TEXT,price REAL,matched_name TEXT,seats_left INTEGER,extra_info TEXT,
      booking_url TEXT,status TEXT,error_msg TEXT);
    INSERT INTO price_records (watch_type,watch_id,price,status) VALUES('flight',1,888,'ok');`);
  old.close();
  const db = await import('../src/db.js');
  assert.equal(db.getFlightWatch(1).source, 'flyai');
  assert.equal(db.getWatchHistoryStats('flight', 1).min_price, 888);
  const w = db.createFlightWatch({ ...q, name: '新监控' });
  db.insertPriceRecord({
    watch_type: 'flight',
    watch_id: w.id,
    watch_name: w.name,
    source: w.source,
    price: 2300,
  });
  assert.deepEqual(db.getFlightWatch(w.id).selection, q.selection);
  assert.equal(db.updateFlightWatch(w.id, { target_price: 2000 }).revision, 0);
  const v = db.updateFlightWatch(w.id, { selection: { out: out.key, backs: [b1.key] } });
  assert.equal(v.revision, 1);
  assert.equal(db.getWatchHistoryStats('flight', w.id, 1).min_price, null);
  assert.equal(db.listRecords().length, 2);
  assert.match(db.exportRecordsCsv(), /携程/);
});
