import { queueCtrip } from './ctrip.js';
import { checkAccess, currentAccount, openPage, timeout } from './ctrip-session.js';
import { validateStay } from './hotel-input.js';

const origin = 'https://hotels.ctrip.com';
const login = '携程酒店需要登录，请在设置中检查携程账号或重新扫码';
const unavailable = '携程酒店页面未返回可核对的报价，请稍后重试';

export function hotelUrl({ hotel_id, check_in, check_out }) {
  validateStay({ check_in, check_out });
  if (!/^[1-9]\d{0,14}$/.test(hotel_id)) throw Error('携程酒店编号无效');
  return origin + '/hotels/' + hotel_id + '.html?' + new URLSearchParams({
    checkin: check_in, checkout: check_out, adult: 2, children: 0, room: 1,
  });
}

export function hotelSuggestions(data) {
  const rows = data?.mainKeywordList?.keywords;
  if (!Array.isArray(rows)) throw Error('携程酒店搜索暂不可用，请稍后重试');
  const hotels = new Map();
  for (const row of rows) {
    const item = row.keyword?.keywordContentInfo;
    if (item?.typeName !== '酒店' || !item.keyword || !/^[1-9]\d{0,14}$/.test(item.keywordId)) continue;
    const text = key => item.displayTexts?.find(v => v.key === key)?.value;
    const hotel_id = String(item.keywordId);
    hotels.set(hotel_id, { hotel_id, name: item.keyword, address: [text('EXPLAINABILITY'), text('CONTENT')].filter(Boolean).join(' · ') });
  }
  return [...hotels.values()].slice(0, 8);
}

function withHotelPage(key, action) {
  const { version } = currentAccount();
  return queueCtrip(JSON.stringify(['hotel', version, key]), async () => {
    const account = currentAccount();
    if (account.version !== version) throw Error('携程登录状态已变化，请重新搜索');
    if (account.expired) throw Error(login);
    const page = await openPage(account.storage);
    const close = () => page.context().close().catch(() => {});
    const timer = setTimeout(close, 90000);
    try {
      const result = await action(page);
      if (currentAccount().version !== version) throw Error('携程登录状态已变化，请重新搜索');
      return result;
    } catch (err) {
      if (new URL(page.url()).hostname === 'passport.ctrip.com') throw Error(login);
      if (/^携程/.test(err.message)) throw err;
      if (!page.isClosed()) checkAccess(await page.locator('body').innerText({timeout:1500}).catch(() => ''));
      throw Error(err.name === 'TimeoutError' || page.isClosed() ? timeout : unavailable);
    } finally {
      clearTimeout(timer);
      await close();
    }
  });
}

async function visit(page, url) {
  const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 55000 });
  checkAccess('', res?.status());
  if (new URL(page.url()).hostname === 'passport.ctrip.com') throw Error(login);
}

function responseFor(page, endpoint, matches) {
  return page.waitForResponse(res => {
    const url = new URL(res.url());
    if (!/(^|\.)ctrip\.com$/.test(url.hostname) || !url.pathname.endsWith('/' + endpoint)
      || res.request().method() !== 'POST') return false;
    try { return matches(res.request().postDataJSON()); } catch { return false; }
  }, { timeout: 80000 }).then(async res => {
    checkAccess('', res.status());
    return (await res.json()).data;
  });
}

export function searchCtripHotels(keywords) {
  if (!keywords || keywords.length > 150) throw Error('携程搜索需要酒店名称');
  return withHotelPage(['search', keywords], async page => {
    await visit(page, origin + '/');
    const input = page.locator('input[placeholder*="目的地"]').first();
    await input.click();
    const [data] = await Promise.all([
      responseFor(page, 'getHotelKeywords', q => JSON.stringify(q.queryInfo || {}).includes(JSON.stringify(keywords).slice(1, -1))),
      input.fill(keywords),
    ]);
    return hotelSuggestions(data);
  });
}

export function matchesStay(search, stay) {
  return String(search?.hotelId) === stay.hotel_id && String(search.checkIn) === stay.check_in.replaceAll('-', '')
    && String(search.checkOut) === stay.check_out.replaceAll('-', '') && Number(search.roomQuantity) === 1
    && Number(search.adult) === 2 && !search.childInfoItems?.length;
}

// 仅认可当前有效、零扣费的免费取消阶段。前端标题或“下单后 30 分钟”不能单独作依据。
function freeDeadline(info, now) {
  if (!Array.isArray(info?.ladderDetailInfo) || info.thirtyFreeCancel ||
      typeof info.title !== 'string' || !/前可?免费取消$/.test(info.title) || /不可|不支持|收费|扣款/.test(info.title)) return null;
  const active = info.ladderDetailInfo.filter(step => step?.currentPolicy === true);
  const step = active[0];
  if (active.length !== 1 || step.ladderType !== 'Free' || step.policyTitle !== '免费取消' ||
      step.customCurrencyPrice?.amount !== 0 ||
      (step.originCurrencyPrice && step.originCurrencyPrice.amount !== 0)) return null;

  const iso = step.hotelLocalDeadline;
  if (typeof iso !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:00[+-]\d\d:\d\d$/.test(iso)) return null;
  const ms = Date.parse(iso);
  const local = Date.parse(iso.slice(0, 19) + 'Z');
  if (!(ms > now) || new Date(local).toISOString().slice(0, 19) !== iso.slice(0, 19)) return null;
  if (step.deadline && Number(/^\/Date\((\d+)(?:[+-]\d{4})?\)\/$/.exec(step.deadline)?.[1]) !== ms) return null;
  if (step.hotelLocalStartTime && !(Date.parse(step.hotelLocalStartTime) <= now)) return null;

  // 携程有时将次日零点显示为前一天 23:59，沿用页面上较早的时间，不能多承诺一分钟。
  const display = wall => wall.slice(5, 7) + '月' + wall.slice(8, 10) + '日 ' + wall.slice(11, 16) + '前';
  let until = iso;
  if (typeof step.localTimeDesc !== 'string') return null;
  if (iso.slice(11, 16) === '00:00' && step.localTimeDesc.includes('23:59')) {
    until = new Date(local - 60000).toISOString().slice(0, 19) + iso.slice(19);
  }
  if (step.localTimeDesc !== display(until) || !info.title.includes(display(until)) || Date.parse(until) <= now) return null;
  return until;
}

// 只读本店房型区的可预订人民币均价。划线价、整单金额及附近推荐均不参与。
export function roomQuote(data, now = Date.now()) {
  if (data?.needUserLogin || data?.isLogin === false) throw Error(login);
  if (data?.isRoomListSoldOut === true) return { status: 'empty', error_msg: '携程该日期已售罄' };
  // 儿童计价标记也会出现在可订的双人房中，按请求人数和房型可入住状态判断。
  const rooms = Object.values(data?.saleRoomMap || {}).filter(room => {
    const state = room.bookingStatusInfo;
    const price = room.priceInfo;
    return state?.isBooking === true && !state.isFullRoom && !state.isHidePrice
      && room.reserveInfo?.personFilterMatch !== false && !room.reserveInfo?.isFullRoom
      && (room.ruleInfo?.minQuantity ?? 1) <= 1
      && price?.currency === 'CNY' && Number.isFinite(price.price) && price.price > 0;
  });
  if (!rooms.length) throw Error(unavailable);
  const details = room => ({
    room: data.physicRoomMap?.[room.physicalRoomId]?.name || room.name || '',
    meal: room.mealInfo?.title || '', cancellation: room.cancelInfo?.title || '',
    price_type: room.priceInfo.displayPricePrefix || '',
  });
  const best = rooms.reduce((a,b) => a.priceInfo.price <= b.priceInfo.price ? a : b);
  let free = null;
  for (const room of rooms) {
    const until = freeDeadline(room.cancelInfo, now);
    const price = room.priceInfo.price;
    if (!until || (free && price > free.price)) continue;
    if (price === free?.price && Date.parse(until) <= Date.parse(free.until)) continue;
    free = { ...details(room), price, until };
  }
  return {
    status: 'ok', price: best.priceInfo.price,
    extra_info: { ...details(best), free_cancel: free },
  };
}

export function queryCtripHotel(stay) {
  const url = hotelUrl(stay);
  return withHotelPage(['room', url], async page => {
    const [data] = await Promise.all([
      responseFor(page, 'getHotelRoomListInland', q => matchesStay(q.search, stay)),
      visit(page, url),
    ]);
    const quote = roomQuote(data);
    const actual = new URL(page.url());
    if (actual.origin !== origin || actual.pathname !== new URL(url).pathname) throw Error(unavailable);
    const name = (await page.title()).split('预订价格')[0].trim();
    if (!name) throw Error(unavailable);
    return { ...quote, matched_name: name, booking_url: url,
      extra_info: { ...quote.extra_info, hotel_id: stay.hotel_id } };
  });
}
