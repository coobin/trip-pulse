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

async function readList(page, date, round, stage, wanted = [], version) {
  const cards = page.locator(CARD);
  try {
    await page.waitForFunction(
      ({ selector, stage }) => {
        const text = document.body.innerText;
        const returning = text.includes('已选去程');
        if (
          /暂无符合条件的航班|未找到符合条件的航班|该日期暂无航班|请完成安全验证|请拖动滑块|请登录后查询/.test(
            text,
          )
        )
          return true;
        return (
          (stage === 'back' ? returning : !returning) &&
          [...document.querySelectorAll(selector)].some(
            (el) =>
              el.querySelector('.flight-price') &&
              (stage === 'out' ? el.innerText.includes('选为去程') : !el.innerText.includes('选为去程')),
          )
        );
      },
      { selector: CARD, stage },
      { timeout: 45000, polling: 350 },
    );
  } catch (err) {
    const text = await page.locator('body').innerText();
    checkAccess(text);
    if (err.name === 'TimeoutError') throw Error(timeout);
    throw Error(unavailable);
  }
  // 携程滚动分批渲染。直接在页面内等列表增长，避免每次轮询都跨进程读取所有卡片。
  await page.evaluate(
    async ({ selector, wanted }) => {
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const list = () => [...document.querySelectorAll(selector)];
      const start = Date.now();
      await sleep(950);
      for (let i = 0; i < 24 && Date.now() - start < 34000; i++) {
        const rows = list();
        if (!rows.length) return;
        if (wanted.length) {
          const visible = rows.map((row) => {
            const nums = [...row.querySelectorAll('.flight-airline .plane-No')].map(
              (n) => n.textContent.trim().split(/\s/)[0],
            );
            return (
              nums.join('+') + '@' + row.querySelector('.depart-box .time')?.textContent.trim().slice(0, 5)
            );
          });
          if (wanted.every((key) => visible.includes(key))) return;
        }
        rows.at(-1).scrollIntoView({ block: 'center' });
        for (let n = 0; n < 10; n++) {
          await sleep(200);
          if (list().length > rows.length) break;
          if (n === 4) window.scrollBy(0, 300);
        }
        if (list().length === rows.length) break;
      }
      await sleep(400);
    },
    { selector: CARD, wanted },
  );
  if (!(await cards.count())) {
    const text = await page.locator('body').innerText();
    checkAccess(text);
    if (/请登录后查询/.test(text)) throw expireLogin(version);
    if (/暂无符合条件的航班|未找到符合条件的航班|该日期暂无航班/.test(text)) return [];
    throw Error(unavailable);
  }
  const rows = await cards.evaluateAll((nodes) =>
    nodes.map((node, index) => {
      const text = (s) => node.querySelector(s)?.textContent.trim() || '';
      return {
        index,
        numbers: [...node.querySelectorAll('.flight-airline .plane-No')].map((el) => el.textContent),
        airline: text('.airline-name'),
        start: text('.depart-box .time').slice(0, 5),
        end: text('.arrive-box .time').slice(0, 5),
        days: text('.arrive-box .day'),
        from: text('.depart-box .airport'),
        to: text('.arrive-box .airport'),
        via: text('.transfer-info-group'),
        duration: text('.flight-consume'),
        price: text('.flight-price span.price'),
        tip: text('.flight-price .tip, .flight-price .sub-price-item'),
        seats: text('.flight-action'),
      };
    }),
  );
  const items = rows
    .map((r) => parseCard(r, date, round))
    .filter(Boolean)
    .sort((a, b) => a.price - b.price);
  if (!items.length) throw Error(unavailable);
  return items.filter((leg, i) => items.findIndex((other) => other.key === leg.key) === i);
}

async function expandLeg(page, leg) {
  const card = page.locator(CARD).nth(leg.index);
  const names = await card.locator('.flight-airline .plane-No').allTextContents();
  if (
    names.map((n) => n.trim().split(/\s/)[0]).join('+') !== leg.numbers.join('+') ||
    (await card.locator('.depart-box .time').first().innerText()).trim() !== leg.key.split('@')[1]
  ) {
    throw Error('携程列表已刷新，请重新搜索');
  }
  const toggle = card.locator('.flight-detail-toggle').first();
  if (await toggle.count()) {
    await toggle.evaluate((el) => el.click());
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
  return card;
}

// 携程会在要求登录时渲染“未找到航班”。接口只用于判定访问状态，报价仍来自可见卡片。
export async function browseCtrip(
  page,
  query,
  outKey,
  backKeys,
  previous,
  version = currentAccount().version,
) {
  const responses = [];
  let denied = false,
    restricted = false;
  const inspect = (response) => {
    const url = new URL(response.url());
    if (url.origin !== 'https://flights.ctrip.com' || !url.pathname.endsWith('/search/batchSearch')) return;
    if ([403, 429, 432].includes(response.status())) restricted = true;
    responses.push(
      response
        .json()
        .then((body) => {
          if (body?.data?.needUserLogin === true) denied = true;
          if (body?.data?.needVerify === true || /安全验证|操作频繁/.test(body?.msg)) restricted = true;
        })
        .catch(() => {}),
    );
  };
  page.on('response', inspect);
  try {
    const result = await readJourney(page, query, outKey, backKeys, previous, version);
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

async function readJourney(page, query, outKey, backKeys, previous, version) {
  const url = ctripUrl(query);
  const round = Boolean(query.back_date);
  let outs = previous;
  if (!outs) {
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 50000 });
    checkAccess('', response?.status());
    if (!response?.ok() || new URL(page.url()).hostname === 'passport.ctrip.com') throw Error(unavailable);
    outs = await readList(
      page,
      query.dep_date,
      round,
      round ? 'out' : 'single',
      outKey ? [outKey] : [],
      version,
    );
  }
  if (!outKey) return { items: outs, url };
  const out = structuredClone(outs.find((o) => o.key === outKey));
  if (!out) return { items: [], url, message: '携程本轮未匹配已选去程' };
  const card = await expandLeg(page, out);
  if (!round) return { items: [out], out, url };
  await card
    .getByText('选为去程', { exact: true })
    .first()
    .evaluate((el) => el.click());
  const items = await readList(page, query.back_date, true, 'back', backKeys, version);
  const chosen = items.find((i) => backKeys?.includes(i.key));
  if (chosen) await expandLeg(page, chosen);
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
export function searchCtrip(query, outKey, backKeys, progress = () => {}) {
  const key = JSON.stringify([currentAccount().version, ctripUrl(query), outKey, backKeys]);
  if (pending.has(key)) return pending.get(key);
  if (pending.size >= 8) throw Error('携程查询繁忙，请稍后再试');
  progress('正在等待携程查询');
  const job = queue
    .then(async () => {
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
      const timer = setTimeout(close, 180000);
      try {
        progress(outKey && query.back_date ? '正在查询可搭配的返程' : '正在读取携程航班和报价');
        const result = await browseCtrip(page, query, outKey, backKeys, reuse ? idle.items : null, version);
        if (storage) await refreshSession(page, version);
        if (currentAccount().version !== version) throw Error('携程登录状态已变化，请重新搜索');
        if (!outKey && query.back_date && result.items.length && process.platform === 'linux') {
          lastPreview = {
            page,
            version,
            items: result.items,
            url: result.url,
            timer: setTimeout(clearPreview, 90000),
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
    })
    .finally(() => pending.delete(key));
  pending.set(key, job);
  queue = job.catch(() => {});
  return job;
}
