import {
  getSettings,
  listFlightWatches,
  listHotelWatches,
  getFlightWatch,
  getHotelWatch,
  getWatchHistoryStats,
  insertPriceRecord,
  insertAlertLog,
  markFlightAlerted,
  markHotelAlerted,
  nowShanghaiISO,
} from './db.js';
import { queryFlightWatch, platform, isSeatsMonitoringEnabled } from './flights.js';
import { queryHotelWatch } from './flyai.js';
import { queryCtripHotel } from './ctrip-hotel.js';
import { notifyExpired } from './ctrip-session.js';
import { sendBark } from './bark.js';

let running = false;
let lastRunAt = null;
let lastRunSummary = null;

export function getMonitorState() {
  return { running, lastRunAt, lastRunSummary };
}

function isCooldownExpired(lastAlertAt, cooldownHours) {
  if (!lastAlertAt) return true;
  // lastAlertAt 格式 "YYYY-MM-DD HH:mm:ss" (Asia/Shanghai)
  const ts = Date.parse(lastAlertAt.replace(' ', 'T') + '+08:00');
  if (Number.isNaN(ts)) return true;
  return Date.now() - ts >= cooldownHours * 3600 * 1000;
}


async function checkSingleFlight(watch, settings) {
  const statsBefore = getWatchHistoryStats('flight', watch.id, watch.revision);
  const checkedAt = nowShanghaiISO();
  let result;
  try {
    result = await queryFlightWatch(watch);
  } catch (err) {
    result = {status:'error', error_msg:err.message};
  }
  const current = getFlightWatch(watch.id);
  if (!current || current.revision !== watch.revision) {
    return {type:'flight', id:watch.id, status:'skipped', error:'监控条件已变更'};
  }
  insertPriceRecord({
    ...result, watch_type:'flight', watch_id:watch.id, watch_name:watch.name,
    source:watch.source, revision:watch.revision, checked_at:checkedAt,
  });

  if (watch.source === 'ctrip' && current.enabled && settings.bark_url) {
    await notifyExpired(async () => {
      const title = '携程登录已失效';
      const body = '携程机票监控暂时无法获取报价，请在 TripPulse 设置中重新扫码登录。';
      const sent = await sendBark({barkUrl:settings.bark_url, title, body, group:settings.bark_group, sound:settings.bark_sound});
      insertAlertLog({watch_type:'ctrip',watch_id:0,title,body,bark_status:sent.status,response_text:sent.responseText});
      return sent.status === 'ok';
    });
  }
  if (result.status !== 'ok' || result.price == null) {
    return { type: 'flight', id: watch.id, name: watch.name, status: result.status, error: result.error_msg };
  }

  if (!current.enabled) return {type:'flight',id:watch.id,status:'ok',price:result.price,alerted:false};
  watch = current;
  // 评估是否需要触发 Bark 低价/余票提醒
  const reasons = [];
  const cooldownH = Number(settings.alert_cooldown_hours) || 6;
  const cooled = isCooldownExpired(watch.last_alert_at, cooldownH);

  const isNewLow = statsBefore.min_price !== null && result.price < statsBefore.min_price;
  if (settings.notify_on_new_low === 'true' && isNewLow) {
    reasons.push(`创历史新低（原最低 ¥${statsBefore.min_price}）`);
  }

  const belowTarget = watch.target_price > 0 && result.price <= watch.target_price;
  if (settings.notify_on_target === 'true' && belowTarget) {
    const furtherDrop = watch.last_alert_price !== null && result.price < watch.last_alert_price;
    if (watch.last_alert_price === null || furtherDrop || cooled) {
      reasons.push(`低于目标价 ¥${watch.target_price}`);
    }
  }

  const lowSeats =
    isSeatsMonitoringEnabled(watch.low_seats_threshold) &&
    result.seats_left !== null &&
    result.seats_left <= watch.low_seats_threshold;
  if (settings.notify_on_low_seats === 'true' && lowSeats) {
    const seatsDropped = watch.last_alert_seats !== null && result.seats_left < watch.last_alert_seats;
    if (watch.last_alert_seats === null || seatsDropped || cooled) {
      reasons.push(`余票告急（仅剩 ${result.seats_left} 张）`);
    }
  }

  let alerted = false;
  if (reasons.length > 0) {
    const prev = statsBefore.latest_ok?.price;
    const diffStr = prev !== undefined ? `（较上次 ${result.price - prev >= 0 ? '+' : ''}¥${result.price - prev}）` : '';
    const title = `✈️ ${platform(watch.source)} · ${watch.name} ¥${result.price}`;
    const body = [
      `触发原因：${reasons.join('、')}`,
      `${result.extra_info?.price_type || '当前报价'}：¥${result.price}${diffStr}${result.seats_left !== null ? ` ｜ 余 ${result.seats_left} 张` : ''}`,
      `航班：${result.matched_name}`,
    ].join('\n');

    const barkRes = await sendBark({
      barkUrl: settings.bark_url,
      title,
      body,
      group: settings.bark_group,
      sound: settings.bark_sound,
      url: result.booking_url,
      level: 'timeSensitive',
    });

    insertAlertLog({
      watch_type: 'flight',
      watch_id: watch.id,
      title,
      body,
      booking_url: result.booking_url,
      sent_at: nowShanghaiISO(),
      bark_status: barkRes.status,
      response_text: barkRes.responseText,
    });

    if (barkRes.status === 'ok' && getFlightWatch(watch.id)?.revision === watch.revision) {
      markFlightAlerted(watch.id, result.price, result.seats_left);
      alerted = true;
    }
  }

  return {
    type: 'flight',
    id: watch.id,
    name: watch.name,
    status: 'ok',
    price: result.price,
    seats_left: result.seats_left,
    alerted,
  };
}

async function lookupHotel(watch, channel) {
  if (channel.source === 'ctrip') return queryCtripHotel({ ...watch, hotel_id: channel.hotel_id });
  return queryHotelWatch(watch, channel);
}

export async function checkHotelChannel(watch, channel, settings, {
  lookup = lookupHotel, send = sendBark, checkedAt = nowShanghaiISO(),
} = {}) {
  const { source, revision } = channel;
  const summary = { type: 'hotel', id: watch.id, source, name: watch.name };
  const statsBefore = getWatchHistoryStats('hotel', watch.id, revision, source);
  let result;
  try {
    result = await lookup(watch, channel);
  } catch (err) {
    result = { status: 'error', error_msg: source === 'ctrip' && /^携程/.test(err.message)
      ? err.message : platform(source) + '酒店查询失败，请检查平台授权或稍后再试' };
  }

  // 删除、取消平台或改期后丢弃查询中的旧结果。
  const current = getHotelWatch(watch.id);
  const active = current?.channels.find(c => c.source === source && c.revision === revision);
  if (!active) return { ...summary, status: 'skipped', error: '监控条件已变更' };
  insertPriceRecord({ ...result, watch_type: 'hotel', watch_id: watch.id, watch_name: current.name,
    checked_at: checkedAt, source, revision });
  if (result.status !== 'ok' || result.price == null) {
    return { ...summary, status: result.status, error: result.error_msg };
  }
  const free = source === 'ctrip' ? result.extra_info?.free_cancel : null;
  const quote = { ...summary, status: 'ok', price: result.price, alerted: false };
  if (!Number.isFinite(free?.price) || free.price <= 0 || !(Date.parse(free.until) > Date.now())) return quote;
  quote.free_cancel = free;
  if (!current.enabled) return quote;
  watch = { ...current, ...active };
  const reasons = [];
  const { price, until } = free;
  const history = statsBefore.free;
  if (settings.notify_on_new_low === 'true' && history.min_price !== null && price < history.min_price) {
    reasons.push(`免费取消价创历史新低（原最低 ¥${history.min_price}/晚）`);
  }

  if (settings.notify_on_target === 'true' && watch.target_price > 0 && price <= watch.target_price) {
    const first = watch.last_alert_kind !== 'free_cancel' || watch.last_alert_price === null;
    const cooled = isCooldownExpired(watch.last_alert_at, Number(settings.alert_cooldown_hours) || 6);
    if (first || price < watch.last_alert_price || cooled) {
      reasons.push(`免费取消价达到目标 ¥${watch.target_price}/晚`);
    }
  }

  if (reasons.length > 0) {
    const delta = history.latest_price === null ? null : Number((price - history.latest_price).toFixed(2));
    const diffStr = delta === null ? '' : `（较上次可退价 ${delta >= 0 ? '+' : '-'}¥${Math.abs(delta)}）`;
    const title = `🏨 ${platform(source)} · ${watch.name} 免费取消 ¥${price}/晚`;
    const body = [
      `${until.slice(0, 16).replace('T', ' ')} 前可免费取消（酒店当地时间 UTC${until.slice(19)}）`,
      [free.room, free.meal, free.price_type].filter(Boolean).join(' · '),
      `入住：${watch.check_in} → ${watch.check_out}${watch.area_tag ? ` (${watch.area_tag})` : ''}`,
      `匹配房源：${result.matched_name} ¥${price}/晚${diffStr}`,
      `触发原因：${reasons.join('、')}`,
    ].filter(Boolean).join('\n');

    const barkRes = await send({
      barkUrl: settings.bark_url,
      title,
      body,
      group: settings.bark_group,
      sound: settings.bark_sound,
      url: result.booking_url,
      level: 'timeSensitive',
    });

    insertAlertLog({
      watch_type: 'hotel',
      watch_id: watch.id,
      title,
      body,
      booking_url: result.booking_url,
      sent_at: nowShanghaiISO(),
      bark_status: barkRes.status,
      response_text: barkRes.responseText,
    });

    if (barkRes.status === 'ok') {
      quote.alerted = markHotelAlerted(watch.id, source, revision, price);
    }
  }

  return quote;
}

async function checkSingleHotel(watch, settings) {
  const checkedAt = nowShanghaiISO();
  return Promise.all(watch.channels.map(channel => checkHotelChannel(watch, channel, settings, { checkedAt })));
}

export async function runCheckAll({ onlyType, onlyId } = {}) {
  if (running) {
    return { skipped: true, message: '已有查价任务正在运行中，请稍候' };
  }
  running = true;
  const startedAt = nowShanghaiISO();
  const settings = getSettings();
  const results = [];

  try {
    if (onlyType === 'flight' && onlyId) {
      const w = getFlightWatch(Number(onlyId));
      if (w) results.push(await checkSingleFlight(w, settings));
    } else if (onlyType === 'hotel' && onlyId) {
      const w = getHotelWatch(Number(onlyId));
      if (w) results.push(...await checkSingleHotel(w, settings));
    } else {
      const flights = listFlightWatches().filter(w => w.enabled);
      for (const w of flights) {
        results.push(await checkSingleFlight(w, settings));
      }
      const hotels = listHotelWatches().filter(w => w.enabled);
      for (const w of hotels) {
        results.push(...await checkSingleHotel(w, settings));
      }
    }

    lastRunAt = nowShanghaiISO();
    lastRunSummary = { startedAt, finishedAt: lastRunAt, count: results.length, results };
    console.log(`[monitor] ${lastRunAt} 完成 ${results.length} 项查价:`, JSON.stringify(results));
    return lastRunSummary;
  } finally {
    running = false;
  }
}
