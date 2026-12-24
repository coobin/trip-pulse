import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';

const executablePath = [process.env.CHROME_PATH, chromium.executablePath(),
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium'].find(p => p && existsSync(p));
const out = leg('MF8334+MF891@14:00', 2700);
const back = leg('MF892+MF8831@00:30', 2800);
const other = leg('MF892+MF8247@00:30', 3000);
function leg(key, price) {
  const [flightNo, time] = key.split('@');
  const returning = time === '00:30';
  const date = returning ? '04-18 ' : '04-10 ';
  return { key, price, numbers: flightNo.split('+'), airline: '厦门航空',
    segments: [{ depTime: date + time, arrTime: date + (returning ? '09:55' : '23:05'), flightNo,
      depCity: returning ? '巴厘岛' : '长沙', arrCity: returning ? '长沙' : '巴厘岛' }] };
}

// 只提供静态文件和模拟 API，不访问账号、查价或发送通知。
test('携程选票切回、过期重查和取消', { skip: !executablePath && '需要 Chromium 或 CHROME_PATH' }, async t => {
  const browser = await chromium.launch({ executablePath });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(8000);
  const posts = [], polls = [], errors = [];
  page.on('pageerror', e => errors.push(e.message));
  let response = 'pending';
  await page.route('**/*', async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (!path.startsWith('/api/')) {
      const file = path === '/' ? '/index.html' : path;
      return route.fulfill({ path: new URL('../public' + file, import.meta.url).pathname });
    }
    if (path === '/api/flights/legs') {
      posts.push(req.postDataJSON());
      return route.fulfill({ status: 202, json: { pending: String(posts.length) } });
    }
    if (path.startsWith('/api/flights/legs/')) {
      const id = path.split('/').at(-1);
      const returning = posts[Number(id) - 1].out;
      polls.push(id);
      if (returning && response === 'pending') return route.fulfill({ status: 202, json: { pending: id } });
      if (returning && response === 'denied') return route.fulfill({ status: 502, json: { error: '携程需要登录' } });
      if (returning && (response === 'expired' || id === '2'))
        return route.fulfill({ status: 404, json: { code: 'PREVIEW_EXPIRED', error: '预览已过期，请重新搜索' } });
      const returns = response === 'changed' ? [other] : [back, other];
      return route.fulfill({ json: { items: returning ? returns : [out], out: returning ? out : undefined,
        quotedAt: Date.now(), remainingMs: 900000 } });
    }
    return route.fulfill({ json: { flights: [], hotels: [], monitor: {}, records: [], alerts: [] } });
  });
  // 加速预览轮询，保留原有页面事件和定时器顺序。
  await page.clock.install();
  await page.addInitScript(() => {
    const schedule = window.setTimeout;
    window.setTimeout = (fn, ms, ...args) => schedule(fn, ms === 1500 ? 100 : ms, ...args);
  });
  await page.goto('http://localhost/');
  const visibility = hidden => page.evaluate(hidden => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
    document.dispatchEvent(new Event('visibilitychange'));
    if (!hidden) window.dispatchEvent(new Event('pageshow'));
  }, hidden);
  await page.click('#btnAddFlight');
  await page.click('#btnPreviewFlight');
  const pending = page.waitForResponse(r => r.url().endsWith('/legs/2') && r.status() === 202);
  await page.click('[data-leg]');
  await pending;
  await visibility(true);
  const paused = polls.length;
  await page.clock.fastForward(468000);
  assert.equal(polls.length, paused);
  assert.equal(posts.length, 2);
  response = 'available';
  await visibility(false);
  await page.waitForSelector('#pickTotal');
  assert.equal(posts.length, 3);
  assert.equal(posts[1].out, out.key);
  assert.deepEqual(posts[2], posts[1]);
  await page.fill('#filterLeg', 'MF892');
  await page.selectOption('#legSort', 'time');
  await page.click('[data-leg]');
  await visibility(true);
  await visibility(false);
  assert.equal(posts.length, 3);
  await visibility(true);
  await page.clock.fastForward(901000);
  await visibility(false);
  await page.waitForSelector('[data-leg][aria-pressed=true]');
  assert.equal(posts.length, 4);
  assert.deepEqual(await page.evaluate(() => flightPicker.payload().selection), { out: out.key, backs: [back.key] });
  assert.match(await page.innerText('#flightPicker'), /报价时间/);
  assert.equal(await page.inputValue('#filterLeg'), 'MF892');
  assert.equal(await page.inputValue('#legSort'), 'time');
  assert.ok(await page.locator('#flightPicker').evaluate(el => el.scrollWidth <= el.clientWidth));
  await page.click('[data-leg="1"]');
  response = 'changed';
  await visibility(true);
  await page.clock.fastForward(901000);
  await visibility(false);
  await page.waitForSelector('#flightPicker .quote-error');
  assert.match(await page.innerText('#flightPicker .quote-error'), /MF892\+MF8831/);
  assert.deepEqual(await page.evaluate(() => flightPicker.payload().selection), { out: out.key, backs: [other.key] });
  response = 'expired';
  await page.click('[data-change]');
  await page.waitForSelector('[data-leg]');
  const before = posts.length;
  await page.click('[data-leg]');
  await page.waitForSelector('[data-retry]');
  assert.equal(posts.length, before + 2);
  response = 'denied';
  await page.click('[data-retry]');
  await page.waitForSelector('#flightPicker [data-ctrip]');
  assert.equal(posts.length, before + 3);
  response = 'pending';
  const next = page.waitForResponse(r => r.url().endsWith('/legs') && r.status() === 202);
  await page.click('[data-retry]');
  await next;
  await page.waitForSelector('[data-progress]');
  await visibility(true);
  await page.fill('#flightForm [name=origin]', '上海');
  const count = polls.length;
  await visibility(false);
  await page.clock.fastForward(3000);
  assert.equal(polls.length, count);
  assert.equal(await page.innerText('#flightPicker'), '');
  assert.deepEqual(errors, []);
});
