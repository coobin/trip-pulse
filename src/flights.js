import { ctripUrl, searchCtrip } from './ctrip.js';
import { queryFlightWatch as queryLegacy, searchFlightsRaw } from './flyai.js';

export const platform = (source) => (source === 'ctrip' ? '携程' : '飞猪');

export function isSeatsMonitoringEnabled(threshold) {
  return Number(threshold) > 0;
}

export function validateFlight(data) {
  const { source = 'flyai', selection, back_date, combo_mode, origin, destination, dep_date } = data;
  if (!['ctrip', 'flyai'].includes(source)) throw Error('不支持的监控平台');
  if (![origin, destination, dep_date].every((v) => typeof v === 'string' && v.trim()))
    throw Error('请填写城市及出发日期');
  if ((back_date && back_date < dep_date) || (combo_mode && !back_date)) throw Error('请检查返程日期');
  if (source === 'ctrip') ctripUrl(data);
  if (!selection && source === 'flyai') return;
  const valid = (key) =>
    typeof key === 'string' &&
    key.length < 128 &&
    /^[A-Z0-9]{2}\d{1,4}[A-Z]?(?:\+[A-Z0-9]{2}\d{1,4}[A-Z]?)*@\d\d:\d\d$/.test(key);
  if (
    !valid(selection?.out) ||
    !Array.isArray(selection.backs) ||
    selection.backs.length > 100 ||
    !selection.backs.every(valid) ||
    Boolean(back_date) !== Boolean(selection.backs.length)
  ) {
    throw Error('请先选定去程和需要监控的返程');
  }
}

function flyLeg(item, direction) {
  const segments = item.journeysDetail[direction]?.segments;
  if (!segments?.length || segments.some((s) => !s.number || !s.depTime)) return null;
  const numbers = segments.map((s) => s.number);
  return {
    key: numbers.join('+') + '@' + segments[0].depTime.slice(-5),
    numbers,
    segments,
    price: item.price,
    seats: item.seats,
    url: item.jumpUrl,
  };
}

const reverse = (q) => ({
  ...q,
  origin: q.destination,
  destination: q.origin,
  dep_date: q.back_date,
  back_date: '',
});
const lowestByKey = (legs) => {
  const map = new Map();
  for (const leg of legs) if (leg && !map.has(leg.key)) map.set(leg.key, leg);
  return [...map.values()];
};

// 输入同一去程，预览和定时巡检都只能选择该去程下可售的返程。
export async function searchLegs(q, outKey, backKeys, progress) {
  const round = Boolean(q.back_date);
  const split = round && q.combo_mode;
  const first = split ? { ...q, back_date: '' } : q;
  const ctrip = q.source === 'ctrip';
  if (ctrip && !split) return searchCtrip(q, outKey, backKeys, progress);

  const result = ctrip ? await searchCtrip(first, outKey, undefined, progress) : await searchFlightsRaw(first);
  const pairs = ctrip
    ? result.items.map((out) => ({ out }))
    : result.items
        .map((item) => ({ out: flyLeg(item, 0), back: flyLeg(item, 1) }))
        .filter((p) => p.out && (!round || split || p.back));
  if (!outKey) return { items: lowestByKey(pairs.map((p) => p.out)), message: result.message };
  const match = pairs.filter((p) => p.out.key === outKey);
  if (!match.length) return { items: [], message: result.message || '本轮未匹配已选去程' };
  const out = { ...match[0].out, url: result.url || match[0].out.url };
  if (!round) return { items: [out], out };
  if (!split) return { items: lowestByKey(match.map((p) => p.back)), out };

  const other = reverse(q);
  const ret = ctrip ? await searchCtrip(other, undefined, undefined, progress) : await searchFlightsRaw(other);
  const items = ctrip ? ret.items : lowestByKey(ret.items.map((i) => flyLeg(i, 0)));
  return { out, items, message: ret.message, backUrl: ret.url };
}

export function matchQuote(watch, result) {
  const { out, items, url, backUrl } = result;
  const { selection, combo_mode, back_date } = watch;
  const back =
    back_date && items.filter((x) => selection.backs.includes(x.key)).sort((a, b) => a.price - b.price)[0];
  if (!out || out.key !== selection.out || (back_date && !back)) {
    return { status: 'empty', error_msg: result.message || (out ? '未匹配已选返程' : '未匹配已选去程') };
  }
  const legs = back ? [out, back] : [out];
  const seats = (back && !combo_mode ? [back] : legs).map((x) => x.seats).filter((s) => s > 0);
  const price = back ? (combo_mode ? Number((out.price + back.price).toFixed(2)) : back.price) : out.price;
  if (!Number.isFinite(price) || price <= 0) throw Error('未取得有效报价');
  return {
    status: 'ok',
    price,
    seats_left: seats.length ? Math.min(...seats) : null,
    matched_name: legs.map((l) => l.key.replace('@', ' ')).join(' ｜ '),
    booking_url: url || (!combo_mode && back?.url) || out.url || '',
    extra_info: {
      source: watch.source,
      price_type: combo_mode ? '两张单程' : (back || out).priceType,
      matched_preferred: true,
      combo_mode: Boolean(combo_mode),
      ...(combo_mode && back
        ? { outbound_price: out.price, inbound_price: back.price, back_booking_url: backUrl || back.url }
        : {}),
      journeys: legs.map((l, i) => ({
        label: (i ? '返程' : '去程') + (combo_mode ? ' ¥' + l.price : ''),
        segments: l.segments,
      })),
    },
  };
}

export async function queryFlightWatch(watch) {
  if (!watch.selection && watch.source === 'flyai') return queryLegacy(watch);
  validateFlight(watch);
  return matchQuote(watch, await searchLegs(watch, watch.selection.out, watch.selection.backs));
}
