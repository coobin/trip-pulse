import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

function dashboard({ confirm = true, blocked = false } = {}) {
  let click;
  const requests = [];
  const toast = { classList: { remove() {} } };
  const element = { addEventListener() {} };
  runInNewContext(script, {
    window: {},
    document: {
      querySelector: selector => selector === '#toast' ? toast : element,
      addEventListener: (event, handler) => { if (event === 'click') click = handler; },
    },
    confirm: () => confirm,
    setInterval() {}, setTimeout() {}, clearTimeout() {}, URLSearchParams,
    fetch: async (url, options) => {
      if (options.method === 'DELETE') {
        requests.push({ url, body: options.body });
        if (blocked || !options.body) return new Response('Forbidden', { status: 403 });
        return Response.json({ ok: true });
      }
      return Response.json({ flights: [], hotels: [], monitor: {} });
    },
  });
  return { click: dataset => click({ target: { dataset } }), requests, toast };
}

for (const [button, resource] of [['delFlight', 'flights'], ['delHotel', 'hotels']]) {
  test(`删除 ${resource} 时发送 JSON 请求体，避免 HTTP/2 代理拒绝空请求`, async () => {
    const { click, requests, toast } = dashboard();
    await click({ [button]: '2' });
    assert.deepEqual(requests, [{ url: `/api/${resource}/2`, body: '{}' }]);
    assert.equal(toast.textContent, '已删除');
  });
}

test('代理拒绝删除时显示失败状态', async () => {
  const { click, toast } = dashboard({ blocked: true });
  await click({ delFlight: '2' });
  assert.match(toast.textContent, /删除失败.*403/);
});

test('取消确认后不发出删除请求', async () => {
  const { click, requests } = dashboard({ confirm: false });
  await click({ delFlight: '2' });
  assert.equal(requests.length, 0);
});
