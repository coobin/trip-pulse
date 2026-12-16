import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { browseCtrip } from '../src/ctrip.js';
import {
  accountAction,
  currentAccount,
  expireLogin,
  notifyExpired,
  status,
  refreshSession,
} from '../src/ctrip-session.js';

const q = { origin: '长沙', destination: '巴厘岛', dep_date: '2027-04-10', back_date: '2027-04-18' };
function noFlights(body, status = 200) {
  const page = new EventEmitter();
  page.url = () => 'https://flights.ctrip.com/online/list/round-csx-dps';
  page.goto = async () => {
    page.emit('response', {
      url: () => 'https://flights.ctrip.com/international/search/api/search/batchSearch',
      status: () => status,
      json: async () => body,
    });
    return { ok: () => true, status: () => 200 };
  };
  page.waitForFunction = page.evaluate = async () => {};
  page.locator = () => ({ count: async () => 0, innerText: async () => '未找到符合条件的航班' });
  return page;
}

test('携程访问限制、无票、登录失效和匿名查询相互区分', async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'trippulse-session-'));
  process.env.DATA_DIR = dir;
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'ctrip', 'session.json');
  mkdirSync(path.dirname(file));
  writeFileSync(
    file,
    JSON.stringify({ version: 'saved', storage: { cookies: [], origins: [] }, checkedAt: 123 }),
  );
  const sample = {
    context: () => ({
      storageState: async () => ({
        cookies: [
          { domain: '.ctrip.com', value: 'private' },
          { domain: 'notctrip.com', value: 'foreign' },
        ],
        origins: [{ origin: 'https://other.example.com' }],
      }),
    }),
  };
  await refreshSession(sample, 'saved');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.doesNotMatch(readFileSync(file, 'utf8'), /foreign|other.example/);
  assert.deepEqual(status(), { state: 'active', checkedAt: 123 });
  expireLogin('outdated');
  assert.equal(status().state, 'active');
  await assert.rejects(browseCtrip(noFlights({}, 432), q), /安全验证/);
  assert.equal(status().state, 'active');
  const empty = await browseCtrip(noFlights({ data: { needUserLogin: false } }), q);
  assert.match(empty.message, /未找到/);
  assert.deepEqual(empty.items, []);
  const denied = { status: 0, msg: 'success', data: { needUserLogin: true } };
  const page = noFlights(denied);
  await assert.rejects(browseCtrip(page, q), /登录已失效/);
  assert.equal(page.listenerCount('response'), 0);
  assert.equal(status().state, 'expired');
  assert.doesNotMatch(readFileSync(file, 'utf8'), /private/);
  let sent = 0;
  for (let i = 0; i < 3; i++) await notifyExpired(async () => ++sent > 1);
  assert.equal(sent, 2);
  const restarted = await import('../src/ctrip-session.js?reload');
  assert.equal(restarted.status().state, 'expired');
  await restarted.notifyExpired(async () => assert.fail('重启后重复推送'));
  accountAction('logout');
  await refreshSession(sample, 'saved');
  assert.equal(currentAccount().storage, undefined);
  await assert.rejects(browseCtrip(noFlights(denied), q), /需要登录/);
  assert.equal(status().state, 'anonymous');
  assert.throws(() => accountAction('poll', 'unknown'), /请求已结束/);
});

test('扫码首个响应丢失后可重试，其他请求不能接管，取消后释放登录任务', async (t) => {
  const { chromium } = await import('playwright-core');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'trippulse-request-'));
  process.env.DATA_DIR = dir;
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { accountAction: action } = await import('../src/ctrip-session.js?request');
  const browser = Promise.withResolvers();
  const launch = t.mock.method(chromium, 'launch', () => browser.promise);
  const id = 'a'.repeat(48);
  try {
    assert.match(action('start', id).progress, /启动/);
    assert.equal(action('start', id).token, id);
    assert.equal(launch.mock.callCount(), 1);
    assert.throws(() => action('start', 'b'.repeat(48)), /已有/);
    assert.throws(() => action('poll', 'b'.repeat(48)), /已结束/);
    assert.equal(action('cancel', id).state, 'anonymous');
    assert.throws(() => action('poll', id), /已结束/);
  } finally {
    browser.reject(new Error('模拟取消启动'));
  }
});
