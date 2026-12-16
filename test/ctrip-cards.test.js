import test from 'node:test';
import assert from 'node:assert/strict';
import { readCards, parseCard } from '../src/ctrip.js';

const out = 'TR125_1807286700000TR280_1807313100000';
const back = 'MF892_1807979400000MF8831_1807998900000';
const selection = { stage: 'out', key: 'TR125+TR280@00:05', action: 'choose' };

function mockCard(codes, { printed = [], start = '00:05', action = '选为去程\n剩1张' } = {}) {
  const button = {
    innerText: action,
    clicks: 0,
    click() {
      this.clicks++;
    },
  };
  const fields = {
    '.depart-box .time': start,
    '.arrive-box .time': '10:25',
    '.flight-price span.price': '¥2,803',
    '.flight-price .tip, .flight-price .sub-price-item': '往返含税价',
    '.flight-action': action,
  };
  return {
    innerText: action,
    button,
    querySelector(s) {
      if (s.startsWith('.airline-name [')) return codes ? { id: 'airlineName' + codes + '-1200' } : null;
      return fields[s] ? { textContent: fields[s] } : null;
    },
    querySelectorAll(s) {
      return s.includes('.btn-book') ? [button] : printed.map((textContent) => ({ textContent }));
    },
  };
}
test('去程没有可见航班号且按钮显示余票，重排后仍只点击正确的两段去程', () => {
  const chosen = mockCard(out);
  const other = mockCard(out.replace('TR280', 'TR282'));
  const retimed = mockCard(out, { start: '00:15' });
  const { rows } = readCards([chosen, other], { stage: 'out' });
  const quote = parseCard(rows[0], '2027-04-10', true);
  assert.equal(quote.key, selection.key);
  assert.equal(quote.seats, 1);
  assert.equal(readCards([retimed, other, chosen], selection), 'clicked');
  assert.equal(chosen.button.clicks, 1);
  assert.equal(other.button.clicks + retimed.button.clicks, 0);
  assert.equal(readCards([retimed, other], selection), 'stale');
});
test('返程只截取匹配的去程前缀之后的航班，拒绝错配、残缺标识和冲突的可见航班号', () => {
  const options = { stage: 'back', outbound: ['TR125', 'TR280'] };
  const card = (codes, printed) => mockCard(codes, { printed, start: '00:30', action: '订票' });
  const { rows } = readCards(
    [
      card(out + back),
      card(out.replace('280', '282') + back),
      card(out + 'MF892_123'),
      card(out + back, ['MF892', 'MF8247']),
      card(out),
      card(null, ['MF892 波音', 'MF8831 空客']),
    ],
    options,
  );
  assert.equal(rows.length, 2);
  for (const row of rows) assert.equal(parseCard(row, '2027-04-18', true).key, 'MF892+MF8831@00:30');
});
test('单程和普通文字按钮仍可读，不能把订票按钮当成选为去程', () => {
  const printed = ['TR125', 'TR280'];
  const booking = mockCard(out, { action: '订票' });
  assert.equal(readCards([booking], selection), 'stale');
  assert.equal(booking.button.clicks, 0);
  assert.equal(readCards([booking], { stage: 'single' }).rows.length, 1);
  assert.equal(readCards([mockCard(null, { printed, action: '选为去程' })], selection), 'clicked');
});

test('第 13 张去程卡片延迟出现，查价仍能选中目标并只匹配指定返程', async (t) => {
  const { EventEmitter } = await import('node:events');
  const { browseCtrip } = await import('../src/ctrip.js');
  const { matchQuote } = await import('../src/flights.js');
  const page = new EventEmitter();
  const scrolls = [];
  const chosen = mockCard(out);
  const firstBatch = Array.from({ length: 12 }, (_, i) => mockCard(out.replace('TR280', 'TR' + (300 + i))));
  const inbound = mockCard(out + back, { start: '00:30', action: '订票' });
  const query = {
    origin: '长沙',
    destination: '巴厘岛',
    dep_date: '2027-04-10',
    back_date: '2027-04-18',
    source: 'ctrip',
    selection: { out: selection.key, backs: ['MF892+MF8831@00:30'] },
  };
  page.url = () => 'https://flights.ctrip.com/online/list/round-csx-dps';
  page.goto = async () => ({ status: () => 200, ok: () => true });
  page.waitForFunction = async () => {};
  page.waitForTimeout = async () => {};
  page.locator = () => ({
    count: async () => 12,
    evaluateAll: async (fn, options) => {
      if (options.scroll) scrolls.push(options.scroll);
      const nodes = chosen.button.clicks
        ? [inbound]
        : scrolls.length < 5
          ? firstBatch
          : [...firstBatch, chosen];
      return fn(nodes, { ...options, scroll: false });
    },
  });
  const result = await browseCtrip(page, query, selection.key, query.selection.backs, null, 'test');
  assert.equal(chosen.button.clicks, 1);
  assert.ok(scrolls.includes('bottom') && scrolls.includes('last'));
  assert.equal(result.out.key, selection.key);
  assert.deepEqual(
    result.items.map((i) => i.key),
    query.selection.backs,
  );
  assert.equal(matchQuote(query, result).status, 'ok');
});
