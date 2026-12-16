import { chromium } from 'playwright-core';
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

async function readList(page, date, round, stage, wanted = []) {
  const cards = page.locator(CARD);
  try {
    await page.waitForFunction(
      ({ selector, stage }) => {
        const text = document.body.innerText;
        const returning = text.includes('已选去程');
        if (/未找到符合条件的航班|该日期暂无航班/.test(text)) return true;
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
  } catch {
    const text = await page.locator('body').innerText();
    if (/暂无符合条件的航班|未找到符合条件的航班|该日期暂无航班/.test(text)) return [];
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
            return nums.join('+') + '@' + row.querySelector('.depart-box .time')?.textContent.trim().slice(0, 5);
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
  if (!(await cards.count())) return [];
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

export async function browseCtrip(page, query, outKey, backKeys, previous) {
  const url = ctripUrl(query);
  const round = Boolean(query.back_date);
  let outs = previous;
  if (!outs) {
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 50000 });
    if (!response?.ok()) throw Error('携程访问受限（HTTP ' + response?.status() + '），本次未取得报价');
    outs = await readList(page, query.dep_date, round, round ? 'out' : 'single', outKey ? [outKey] : []);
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
  const items = await readList(page, query.back_date, true, 'back', backKeys);
  const chosen = items.find((i) => backKeys?.includes(i.key));
  if (chosen) await expandLeg(page, chosen);
  return { items, out, url };
}

// 预览与巡检串行，短期内相同的请求共用一次浏览器访问。
// 仅为交互式往返选票短暂保留一个匿名页面。定时查价必须重新搜索。
let lastPreview;
let queue = Promise.resolve();
const pending = new Map();
export function searchCtrip(query, outKey, backKeys) {
  const key = JSON.stringify([ctripUrl(query), outKey, backKeys]);
  if (pending.has(key)) return pending.get(key);
  if (pending.size >= 8) throw Error('携程查询繁忙，请稍后再试');
  const job = queue
    .then(async () => {
      const idle = lastPreview;
      lastPreview = null;
      const reuse = idle && outKey && !backKeys && idle.url === ctripUrl(query) && !idle.page.isClosed();
      if (idle) {
        clearTimeout(idle.timer);
        if (!reuse) await idle.browser.close().catch(() => {});
      }
      const executablePath = process.env.CTRIP_BROWSER_PATH;
      const browser = reuse
        ? idle.browser
        : await chromium
            .launch({
              ...(executablePath ? { executablePath } : { channel: 'chrome' }),
              args: process.platform === 'linux' ? ['--disable-gpu', '--blink-settings=imagesEnabled=false'] : [],
              headless: process.env.CTRIP_HEADLESS === 'true',
            })
            .catch(() => {
              throw Error('携程浏览器启动失败，请检查 Chrome 安装和显示环境');
            });
      const timer = setTimeout(() => browser.close().catch(() => {}), 180000);
      try {
        const page = reuse ? idle.page : await browser.newPage({ locale: 'zh-CN', reducedMotion: 'reduce' });
        page.setDefaultTimeout(25000);
        const result = await browseCtrip(page, query, outKey, backKeys, reuse ? idle.items : null);
        if (!outKey && query.back_date && result.items.length && process.platform === 'linux') {
          const timer = setTimeout(() => {
            if (lastPreview?.browser === browser) lastPreview = null;
            browser.close().catch(() => {});
          }, 90000);
          lastPreview = { browser, page, items: result.items, url: result.url, timer };
        }
        return result;
      } catch (err) {
        if (/^携程/.test(err.message)) throw err;
        if (err.name === 'TimeoutError') throw Error('携程页面加载超时，请稍后重试');
        throw Error(unavailable);
      } finally {
        clearTimeout(timer);
        if (lastPreview?.browser !== browser) await browser.close();
      }
    })
    .finally(() => pending.delete(key));
  pending.set(key, job);
  queue = job.catch(() => {});
  return job;
}
