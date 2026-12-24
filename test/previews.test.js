import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { getPreview, startPreview } from '../src/previews.js';

function response() {
  return {
    set() {},
    status(status) { this.http = status; return this; },
    json(data) { return { status: this.http ?? 200, ...data }; },
  };
}
const poll = id => getPreview({ params: { id } }, response());

test('机票预览从查询完成时起保留 15 分钟，读取不续期，酒店仍为 90 秒', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  let finish;
  const { pending } = startPreview(response(), progress => {
    progress('正在获取返程');
    return new Promise(resolve => { finish = resolve; });
  }, { flight: true });
  await setImmediate();
  t.mock.timers.tick(1_000_000);
  assert.deepEqual(poll(pending), { status: 202, pending, progress: '正在获取返程' });
  finish({ items: [1] });
  const hotel = startPreview(response(), () => ({ items: [2] }));
  await setImmediate();
  assert.deepEqual(poll(pending), { status: 200, items: [1], quotedAt: Date.now(), remainingMs: 900_000 });
  assert.deepEqual(poll(hotel.pending), { status: 200, items: [2] });
  t.mock.timers.tick(90_000);
  assert.equal(poll(hotel.pending).status, 404);
  t.mock.timers.tick(809_999);
  assert.equal(poll(pending).remainingMs, 1);
  t.mock.timers.tick(1);
  assert.equal(poll(pending).code, 'PREVIEW_EXPIRED');
  assert.equal(poll('unknown').code, 'PREVIEW_EXPIRED');
});

test('平台错误不会触发过期重试', async () => {
  const { pending } = startPreview(response(), () => { throw Error('携程需要登录'); }, { flight: true });
  await setImmediate();
  assert.deepEqual(poll(pending), { status: 502, error: '携程需要登录' });
});
