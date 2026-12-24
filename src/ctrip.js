import {
  currentAccount,
  openPage,
  expireLogin,
  refreshSession,
  checkAccess,
  verification,
  timeout,
} from './ctrip-session.js';
import { resolveIata } from './serpapi.js';

// 携程按城市搜索。精确机场代码仍允许用户直接填写。
const cityCodes = {
  北京: 'BJS',
  上海: 'SHA',
  成都: 'CTU',
  东京: 'TYO',
  大阪: 'OSA',
  首尔: 'SEL',
  伦敦: 'LON',
  巴黎: 'PAR',
  纽约: 'NYC',
};
function city(input) {
  const raw = String(input || '').trim();
  const code = Object.hasOwn(cityCodes, raw) ? cityCodes[raw] : resolveIata(raw);
  if (!/^[A-Z]{3}$/.test(code)) throw Error('携程无法识别城市，请输入机场三字码，如 CSX、DPS');
  return code.toLowerCase();
}

export function ctripUrl({ origin, destination, dep_date, back_date }) {
  const route = [city(origin), city(destination)];
  if (route[0] === route[1]) throw Error('出发城市与目的城市不能相同');
  const dates = back_date ? [dep_date, back_date] : [dep_date];
  if (dates.some((d) => !/^\d{4}-\d{2}-\d{2}$/.test(d)) || (back_date && back_date < dep_date)) {
    throw Error('请检查出发和返程日期');
  }
  return (
    'https://flights.ctrip.com/online/list/' +
    (back_date ? 'round-' : 'oneway-') +
    route.join('-') +
    '?depdate=' +
    dates.join('_') +
    '&cabin=y_s&adult=1&child=0&infant=0'
  );
}

const CARD = '.flight-item:has(> .flight-box)';
const unavailable = '携程未返回可核实的报价，请打开携程核对登录、验证或页面状态';

// 仅读取航班列表中的航班号与票价，不采集日历价格或“加 ¥…”差额。
export function parseCard(row, date, round) {
  const nums = row.numbers.map((n) =>
    n
      .trim()
      .toUpperCase()
      .match(/^([A-Z0-9]{2})\s*(\d{1,4}[A-Z]?)\b/)
      ?.slice(1)
      .join(''),
  );
  if (!/^[¥￥]\s*\d[\d,]*(?:\.\d+)?$/.test(row.price)) return null;
  const price = Number(row.price.replace(/[¥￥,\s]/g, ''));
  if (
    !nums.length ||
    nums.some((n) => !n) ||
    !Number.isFinite(price) ||
    price <= 0 ||
    (round && !/往返含税|往返总价/.test(row.tip)) ||
    !row.start ||
    !row.end
  )
    return null;
  const dep = date.slice(5) + ' ' + row.start;
  const arr = new Date(date);
  arr.setUTCDate(arr.getUTCDate() + Number(row.days.match(/\d+/)?.[0] || 0));
  const arrTime = arr.toISOString().slice(5, 10) + ' ' + row.end;
  return {
    key: nums.join('+') + '@' + row.start,
    numbers: nums,
    price,
    seats: Number(row.seats.match(/剩\s*(\d+)\s*张/)?.[1]) || null,
    priceType: row.tip || '列表价',
    airline: row.airline,
    duration: row.duration,
    via: row.via,
    index: row.index,
    segments: [{ flightNo: nums.join('+'), depTime: dep, arrTime, depCity: row.from, arrCity: row.to }],
  };
}

// 此函数在浏览器中执行。列表、展开详情和点击都按同一套规则重新定位，不能依赖上一次的行号。
export function readCards(nodes, { stage, outbound = [], key, action, scroll }) {
  const result = [];
  for (const [index, node] of nodes.entries()) {
    const text = (s) => node.querySelector(s)?.textContent.trim() || '';
    const button = [...node.querySelectorAll('.btn-book, .flight-action .btn, button, [role="button"]')].find(
      (el) => /^选为去程(?:\s*剩\s*\d+\s*张)?$/.test(el.innerText?.trim()),
    );
    if (stage === 'out' && !button && !node.innerText.includes('选为去程')) continue;
    if (stage !== 'out' && (button || node.innerText.includes('选为去程'))) continue;
    const start = text('.depart-box .time').slice(0, 5);
    const printed = [...node.querySelectorAll('.flight-airline .plane-No')].map((el) =>
      el.textContent
        .trim()
        .toUpperCase()
        .match(/^([A-Z0-9]{2})\s*(\d{1,4}[A-Z]?)\b/)
        ?.slice(1)
        .join(''),
    );
    // 例 airlineNameTR125_1807286700000TR280_1807313100000-1200。
    // 返程标识包含已选去程前缀，严格核对后再移除，避免把去程航班号存入返程。
    const id = node.querySelector('.airline-name [id^="airlineName"]')?.id || '';
    let numbers = printed;
    if (/^airlineName(?:[A-Z0-9]{2}\d{1,4}[A-Z]?_\d{13})+(?:-\d+)?$/.test(id)) {
      const codes = [...id.matchAll(/([A-Z0-9]{2}\d{1,4}[A-Z]?)_\d{13}/g)].map((m) => m[1]);
      if (outbound.length) {
        if (codes.length > outbound.length && outbound.every((n, i) => codes[i] === n)) {
          codes.splice(0, outbound.length);
        } else if (!printed.length || codes.join('+') !== printed.join('+')) continue;
      }
      if (printed.length && printed.join('+') !== codes.join('+')) continue;
      numbers = codes;
    }
    if (!numbers.length || numbers.some((n) => !n)) continue;
    if (action) {
      if (numbers.join('+') + '@' + start !== key) continue;
      const target = action === 'choose' ? button : node.querySelector('.flight-detail-toggle');
      if (!target) return action === 'choose' ? 'missing' : 'summary';
      target.click();
      return 'clicked';
    }
    result.push({
      index,
      numbers,
      start,
      airline: text('.airline-name'),
      end: text('.arrive-box .time').slice(0, 5),
      days: text('.arrive-box .day'),
      from: text('.depart-box .airport'),
      to: text('.arrive-box .airport'),
      via: text('.transfer-info-group'),
      duration: text('.flight-consume'),
      price: text('.flight-price span.price'),
      tip: text('.flight-price .tip, .flight-price .sub-price-item'),
      seats: text('.flight-action') || button?.innerText || '',
    });
  }
  if (action) return 'stale';
  if (scroll && nodes.length) {
    // 页面可能在异步刷新后才绑定滚动事件，交替移动到最后一卡和页底。
    if (scroll === 'up') window.scrollBy(0, -Math.max(window.innerHeight, 600));
    else if (scroll === 'bottom') window.scrollTo(0, document.documentElement.scrollHeight);
    else {
      nodes.at(-1).scrollIntoView({ block: 'center' });
      window.scrollBy(0, 450);
    }
  }
  return { rows: result, count: nodes.length };
}

async function readList(page, date, round, stage, wanted = [], version, outbound = [], batch = null) {
  const cards = page.locator(CARD);
  try {
    await page.waitForFunction(
      ({ selector, stage }) => {
        const text = document.body.innerText;
        if (
          /暂无符合条件的航班|未找到符合条件的航班|该日期暂无航班|请完成安全验证|请拖动滑块|请登录后查询/.test(
            text,
          )
        )
          return true;
        return (
          (stage === 'back') === text.includes('已选去程') &&
          [...document.querySelectorAll(selector)].some(
            (el) =>
              el.querySelector('.flight-price') && (stage === 'out') === el.innerText.includes('选为去程'),
          )
        );
      },
      { selector: CARD, stage },
      { timeout: 90000, polling: 600 },
    );
  } catch (err) {
    const text = await page.locator('body').innerText();
    checkAccess(text);
    if (err.name === 'TimeoutError') throw Error(timeout);
    throw Error(unavailable);
  }
  if (!(await cards.count())) {
    const text = await page.locator('body').innerText();
    checkAccess(text);
    if (/请登录后查询/.test(text)) throw expireLogin(version);
    if (/暂无符合条件的航班|未找到符合条件的航班|该日期暂无航班/.test(text)) return [];
    throw Error(unavailable);
  }
  // 同一批卡片可能先占位、稍后才显示航班号和票价。连续多次没有变化才结束。
  const started = Date.now();
  let lastChange = started,
    previous = '',
    items = [];
  for (let pass = 0; pass < 52; pass++) {
    // 底部已经可见时，重复滚到同一位置不会触发后续懒加载。先回滚再下拉。
    const stalled = wanted.length && Date.now() - lastChange >= 6000;
    const { rows, count } = await cards.evaluateAll(readCards, {
      stage,
      outbound,
      scroll: stalled && pass % 3 === 0 ? 'up' : pass % 2 ? 'bottom' : 'last',
    });
    const parsed = rows
      .map((r) => parseCard(r, date, round))
      .filter(Boolean)
      .sort((a, b) => a.price - b.price);
    items = parsed.filter((leg, i) => parsed.findIndex((other) => other.key === leg.key) === i);
    if (batch) {
      batch.rendered = count;
      batch.parsed = parsed.length;
    }
    if (wanted.length && wanted.every((key) => items.some((item) => item.key === key))) break;
    const signature = [batch?.expected, count, ...items.map((i) => i.key)].join(':');
    if (signature !== previous) {
      previous = signature;
      lastChange = Date.now();
    }
    // 接口批次与卡片不是严格一一对应。数量只用于调节等待，不用作匹配或定价依据。
    const moreLikely = batch && (batch.expected > count || parsed.length < count);
    const quietLimit = !wanted.length ? 12000 : moreLikely ? 40000 : 20000;
    if (Date.now() - lastChange >= quietLimit || Date.now() - started >= 70000) break;
    await page.waitForTimeout(1200);
  }
  if (!items.length) throw Error(unavailable);
  return items;
}

async function expandLeg(page, leg, stage, outbound = []) {
  const state = await page
    .locator(CARD)
    .evaluateAll(readCards, { stage, outbound, key: leg.key, action: 'expand' });
  if (state === 'stale') return false;
  if (state === 'clicked') {
    const detail = page.locator('.flight-item-contents:visible').last();
    const text = await detail.innerText({ timeout: 6500 }).catch(() => '');

    const stops = [...text.matchAll(/(\d{2}-\d{2})\s*(\d\d:\d\d)\s*\n\s*([A-Z]{3})\s+([^\s\n]+)/g)];
    if (stops.length === leg.numbers.length * 2) {
      leg.segments = leg.numbers.map((num, i) => {
        const a = stops[i * 2],
          b = stops[i * 2 + 1];
        return {
          flightNo: num,
          depTime: a[1] + ' ' + a[2],
          arrTime: b[1] + ' ' + b[2],
          depCity: a[3] + ' ' + a[4],
          arrCity: b[3] + ' ' + b[4],
        };
      });
    }
    const shade = page.locator('.background-translucent:visible').last();
    if (await shade.count()) await shade.evaluate((el) => el.click());
    await detail.waitFor({ state: 'hidden', timeout: 8000 });
  }
  return true;
}

// 携程会在要求登录时渲染“未找到航班”。接口只用于判定访问状态和跟踪去程批次大小，报价仍来自可见卡片。
export async function browseCtrip(
  page,
  query,
  outKey,
  backKeys,
  previous,
  version = currentAccount().version,
  progress = () => {},
) {
  const responses = [];
  const batch = { expected: 0, rendered: 0, parsed: 0, readingOutbound: true };
  let denied = false,
    restricted = false;
  const inspect = (response) => {
    const url = new URL(response.url());
    if (url.origin !== 'https://flights.ctrip.com' || !url.pathname.endsWith('/search/batchSearch')) return;
    if ([403, 429, 432].includes(response.status())) restricted = true;
    const outboundResponse = batch.readingOutbound;
    responses.push(
      response
        .json()
        .then((body) => {
          const itineraries = body?.data?.flightItineraryList;
          if (outboundResponse && Array.isArray(itineraries)) {
            batch.expected = Math.max(batch.expected, itineraries.length);
          }
          if (body?.data?.needUserLogin === true) denied = true;
          if (body?.data?.needVerify === true || /安全验证|操作频繁/.test(body?.msg)) restricted = true;
        })
        .catch(() => {}),
    );
  };
  page.on('response', inspect);
  try {
    const result = await readJourney(page, query, outKey, backKeys, previous, version, batch, progress);
    if (result.missingOutbound) {
      await Promise.all(responses);
      const { expected, rendered, parsed } = batch;
      console.warn('[ctrip] 去程未匹配', { expected, rendered, parsed, reason: result.reason });
      if (expected > rendered || parsed < rendered || result.reason === 'stale') {
        result.incomplete = true;
        result.message = '携程去程列表未能完整核实，本次未取得报价，可稍后重查';
      }
    }
    if (!result.items.length && !result.message)
      result.message = '携程当前未找到符合条件的航班，请更改日期或购票方式';
    return result;
  } finally {
    page.off('response', inspect);
    await Promise.all(responses);
    if (denied || new URL(page.url()).hostname === 'passport.ctrip.com') throw expireLogin(version);
    if (restricted) throw Error(verification);
  }
}

async function readJourney(page, query, outKey, backKeys, previous, version, batch, progress) {
  const url = ctripUrl(query);
  const round = Boolean(query.back_date);
  if (!previous) {
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 50000 });
    checkAccess('', response?.status());
    if (!response?.ok() || new URL(page.url()).hostname === 'passport.ctrip.com') throw Error(unavailable);
  }
  progress(outKey ? '正在核对所选去程' : '正在读取携程航班和报价');
  const outs = await readList(
    page,
    query.dep_date,
    round,
    round ? 'out' : 'single',
    outKey ? [outKey] : [],
    version,
    [],
    batch,
  );
  batch.readingOutbound = false;
  if (!outKey) return { items: outs, url };
  const out = structuredClone(outs.find((o) => o.key === outKey));
  const missing = {
    items: [],
    url,
    missingOutbound: true,
    reason: out ? 'stale' : 'not-found',
    message: '携程本轮未匹配所选去程，可稍后重查',
  };
  if (!out || !(await expandLeg(page, out, round ? 'out' : 'single'))) return missing;
  if (!round) return { items: [out], out, url };
  const state = await page
    .locator(CARD)
    .evaluateAll(readCards, { stage: 'out', key: outKey, action: 'choose' });
  if (state === 'stale') return missing;
  if (state !== 'clicked') throw Error('携程未能识别选为去程按钮，请重试');
  progress('正在获取可搭配的返程和往返报价');
  const items = await readList(page, query.back_date, true, 'back', backKeys, version, out.numbers);
  const chosen = items.find((i) => backKeys?.includes(i.key));
  if (chosen && !(await expandLeg(page, chosen, 'back', out.numbers)))
    throw Error('携程返程列表已刷新，请重试');
  return { items, out, url };
}

// 预览与巡检串行，短期内相同的请求共用一次浏览器访问。
// 仅为交互式往返选票短暂保留同一会话的页面。定时查价必须重新搜索。
let lastPreview;
let queue = Promise.resolve();
const pending = new Map();
export function clearPreview() {
  if (!lastPreview) return;
  clearTimeout(lastPreview.timer);
  lastPreview.page
    .context()
    .close()
    .catch(() => {});
  lastPreview = null;
}
export function queueCtrip(key, run, progress = () => {}) {
  if (pending.has(key)) return pending.get(key);
  if (pending.size >= 8) throw Error('携程查询繁忙，请稍后再试');
  progress('正在等待携程查询');
  const job = queue.then(run).finally(() => pending.delete(key));
  pending.set(key, job);
  queue = job.catch(() => {});
  return job;
}

export function searchCtrip(query, outKey, backKeys, progress = () => {}) {
  const key = JSON.stringify([currentAccount().version, ctripUrl(query), outKey, backKeys]);
  return queueCtrip(key, async () => {
    const { storage, version, expired } = currentAccount();
    if (expired) throw expireLogin(version);
    const idle = lastPreview;
    const reuse =
      idle &&
      idle.version === version &&
      outKey &&
      !backKeys &&
      idle.url === ctripUrl(query) &&
      !idle.page.isClosed();
    if (reuse) {
      clearTimeout(idle.timer);
      lastPreview = null;
    } else clearPreview();
    progress('正在打开携程页面');
    const page = reuse ? idle.page : await openPage(storage);
    const close = () =>
      page
        .context()
        .close()
        .catch(() => {});
    const timer = setTimeout(close, outKey && query.back_date ? 330000 : 180000);
    try {
      let result = await browseCtrip(page, query, outKey, backKeys, reuse, version, progress);
      if (result.missingOutbound && currentAccount().version === version) {
        progress('携程列表已更新，正在重新匹配所选去程');
        await page.waitForTimeout(2500);
        result = await browseCtrip(page, query, outKey, backKeys, false, version, progress);
      }
      if (result.incomplete) throw Error(result.message);
      if (storage) await refreshSession(page, version);
      if (currentAccount().version !== version) throw Error('携程登录状态已变化，请重新搜索');
      if (!outKey && query.back_date && result.items.length && process.platform === 'linux') {
        lastPreview = {
          page,
          version,
          url: result.url,
          timer: setTimeout(clearPreview, 300000),
        };
      }
      return result;
    } catch (err) {
      if (/^携程/.test(err.message)) throw err;
      if (err.name === 'TimeoutError' || page.isClosed()) throw Error(timeout);
      throw Error(unavailable);
    } finally {
      clearTimeout(timer);
      if (lastPreview?.page !== page) await close();
    }
  }, progress);
}
