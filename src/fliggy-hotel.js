import { queueCtrip } from './ctrip.js';
import { openPage } from './ctrip-session.js';
import { fliggyUrl, fliggyAccount, expireFliggy, saveFliggySession } from './fliggy-session.js';

const site = 'https://hotel.fliggy.com';
const login = '请在设置里用淘宝 App 登录飞猪后核对房型';
const unavailable = '飞猪详情页暂时无法核对，仅展示起价';
const day = 86400000;
const minute = 60000;

function clock(year, month, date, hour, min = '0') {
  const ms = Date.UTC(year, month - 1, +date, +hour, +min);
  const d = new Date(ms);
  return d.getUTCMonth() + 1 === +month && d.getUTCDate() === +date && +hour < 24 && +min < 60 ? ms : NaN;
}

// 飞猪海外酒店同时给出酒店当地时间和北京时间。由两个时钟核对年份和时差，不套用服务器时区。
export function fliggyDeadline(rate, checkIn, now = Date.now()) {
  if (!['限时取消','免费取消'].includes(rate.refundDesc) || !Array.isArray(rate.refundPolicy)) return null;
  const policy = rate.refundPolicy.join('\n').trim();
  const [first, ...rest] = policy.replace(/\s+/g,'').split('。').filter(Boolean);
  const match = /^当地时间(\d{1,2})月(\d{1,2})日(\d{1,2})点(?:(\d{1,2})分)?[（(]北京时间(\d{1,2})月(\d{1,2})日(\d{1,2})点(?:(\d{1,2})分)?[）)]前可?免费取消$/.exec(first);
  if (!match) return null;
  // 只接受明确的免费阶段。附带条款必须从同一截止时刻起生效，避免混用两套政策。
  const boundary = first.split('前')[0];
  if (rest.some(clause => !clause.startsWith(boundary + '及以后'))) return null;
  const arrival = Date.parse(checkIn);
  const year = new Date(arrival).getUTCFullYear();
  const local = [year, year-1].map(y => clock(y,...match.slice(1,5))).find(ms => ms < arrival + day && ms > arrival - 366*day);
  if (!local) return null;
  const y = new Date(local).getUTCFullYear();
  const beijing = [y,y-1,y+1].map(yr => clock(yr,...match.slice(5,9))).find(ms => Math.abs(local-ms) < day);
  const delta = (local - beijing) / minute + 480;
  if (!(beijing - 480*minute > now) || delta < -720 || delta > 840 || delta % 15 !== 0) return null;
  const two = v => String(v).padStart(2,'0');
  const offset = (delta >= 0 ? '+' : '-') + two(Math.floor(Math.abs(delta)/60)) + ':' + two(Math.abs(delta)%60);
  return new Date(local).toISOString().slice(0,19) + offset;
}

export function matchesFliggyRequest(url, stay, id) {
  const u = new URL(url);
  const q = u.searchParams;
  return u.origin === site && u.pathname === '/ajax/hotelDetailRT.htm' && q.get('shid') === stay.hotel_id &&
    q.get('checkIn') === stay.check_in && q.get('checkOut') === stay.check_out &&
    q.get('srtid') === id && q.get('aNum_1') === '2' && !q.has('aNum_2') && q.get('start') === '0';
}

// 解析页面展开房型后返回的 JSONP，仅取数据，不执行脚本。
export function fliggyResponse(buffer) {
  let raw = buffer.toString('utf8');
  if (raw.includes('\uFFFD')) raw = new TextDecoder('gb18030').decode(buffer);
  const json = /^\s*jsonp\d+\s*\(([\s\S]*)\)\s*;?\s*$/.exec(raw)?.[1] ?? raw;
  return JSON.parse(json);
}

function better(a,b) {
  if (!a || b.price < a.price || (b.price === a.price && Date.parse(b.until) > Date.parse(a.until))) return b;
  return a;
}

export function summarizeFliggyRoom(data, name, stay, now = Date.now()) {
  const nights = (Date.parse(stay.check_out) - Date.parse(stay.check_in)) / day;
  let best = null, free = null;
  for (const seller of data.items) {
    for (const rate of seller.sellerRoomPrices || []) {
      if (rate.enable !== true || !(rate.quota > 0) || !(rate.maxReserveAmount >= 1) ||
          rate.checkIn !== stay.check_in || rate.checkOut !== stay.check_out ||
          rate.adultNum !== 2 || rate.childerNum !== 0 || rate.ages?.length ||
          rate.dailyPrices?.length !== nights || rate.isHotelPackage) continue;
      const price = rate.avgPriceWithTax?.amountCNY;
      if (!Number.isFinite(price) || price <= 0 || Number(rate.price) !== price) continue;
      const meals = rate.breakfirstCalList;
      const item = { price, room:name, seller:seller.sellerName || '', price_type:'含税均价',
        meal: Array.isArray(meals) && meals.length === nights && meals.every(v => v === meals[0]) ? meals[0] : '',
        cancellation:rate.refundDesc || '' };
      best = better(best,item);
      const until = fliggyDeadline(rate, stay.check_in, now);
      if (until) free = better(free,{...item,until});
    }
  }
  return best && { ...best, free_cancel:free };
}

async function onStay(page, stay) {
  const u = new URL(page.url());
  return u.origin === site && u.pathname === '/hotel_detail2.htm' &&
    u.searchParams.get('shid') === stay.hotel_id && u.searchParams.get('checkIn') === stay.check_in &&
    u.searchParams.get('checkOut') === stay.check_out &&
    await page.locator('#J_CheckInDate').inputValue({timeout:3000}) === stay.check_in &&
    await page.locator('#J_CheckOutDate').inputValue({timeout:3000}) === stay.check_out;
}

async function readRoom(page, stay, id) {
  const row = page.locator(`.room-item-wrapper[data-srtid="${id}"]`);
  const title = row.locator('.room-info .item-title');
  const name = (await title.innerText({timeout:2500})).trim();
  if (!name) return;
  const button = row.locator('.J_ExpandQuotedPrice');
  if (await row.evaluate(el => el.classList.contains('expanded'))) await button.click({timeout:3000});
  const pending = page.waitForResponse(r => matchesFliggyRequest(r.url(), stay, id),{timeout:6500}).catch(() => null);
  await button.click({timeout:3000});
  const response = await pending;
  if (!response?.ok()) return;
  const {code, data} = fliggyResponse(await response.body());
  if (code !== 200 || !Array.isArray(data?.items) || (await title.innerText({timeout:2500})).trim() !== name) return;
  return { room: summarizeFliggyRoom(data, name, stay), more: data.totalPage > 1 };
}

async function readDetails(stay, target, version) {
  const current = fliggyAccount();
  if (current.version !== version || !current.storage) return {detail_note:login};
  const page = await openPage(current.storage);
  const stop = Date.now() + 90000;
  const close = () => page.context().close().catch(() => {});
  const timer = setTimeout(close, 105000);
  try {
    const response = await page.goto(target,{waitUntil:'commit',timeout:45000});
    const origin = new URL(page.url()).origin;
    if (origin === 'https://passport.taobao.com') return {detail_note:'淘宝要求额外身份验证，仅展示起价'};
    if (origin === 'https://login.taobao.com' && response?.ok()) {
      expireFliggy(version);
      return {detail_note:login};
    }
    if (!response?.ok() || origin !== site) return {detail_note:unavailable};
    const rows = page.locator('.room-item-wrapper');
    await rows.first().waitFor({timeout:50000});
    if (!await onStay(page,stay)) return {detail_note:unavailable};
    const ids = await rows.evaluateAll(elements => elements.map(e => e.dataset.srtid));
    const rooms = [];
    let more = false;
    for (const id of new Set(ids)) {
      if (Date.now() >= stop || fliggyAccount().version !== version || new URL(page.url()).origin !== site) break;
      if (!/^\d+$/.test(id)) continue;
      const result = await readRoom(page,stay,id).catch(() => null);
      if (result?.room) rooms.push(result.room);
      if (result?.more) more = true;
      await page.waitForTimeout(850);
    }
    if (!rooms.length || !await onStay(page,stay) || fliggyAccount().version !== version) return {detail_note:unavailable};
    await saveFliggySession(page,version);
    if (fliggyAccount().version !== version) return {detail_note:unavailable};
    const free = rooms.map(r => r.free_cancel).filter(r => Date.parse(r?.until) > Date.now()).reduce(better,null);
    const note = `已读取 ${rooms.length}/${ids.length} 个房型的报价` +
      (more ? '，多页房型只比较首页套餐' : '，仅比较已核实的套餐');
    return {rooms, free_cancel:free, detail_note:note};
  } finally {
    clearTimeout(timer);
    await close();
  }
}

export async function queryFliggyDetails(stay) {
  try {
    const target = fliggyUrl(stay);
    const {storage, version} = fliggyAccount();
    if (!storage) return {detail_note:login};
    return await queueCtrip(JSON.stringify(['fliggy-hotel',version,target]), () => readDetails(stay,target,version));
  } catch {
    return {detail_note:unavailable};
  }
}
