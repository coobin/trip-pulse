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
import { queryFlightWatch, platform } from './flights.js';
import { queryHotelWatch } from './flyai.js';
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
    watch.low_seats_threshold > 0 &&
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

async function checkSingleHotel(watch, settings) {
  const statsBefore = getWatchHistoryStats('hotel', watch.id);
  const checkedAt = nowShanghaiISO();
  let result;

  try {
    result = await queryHotelWatch(watch);
  } catch (err) {
    insertPriceRecord({
      watch_type: 'hotel',
      watch_id: watch.id,
      watch_name: watch.name,
      checked_at: checkedAt,
      status: 'error',
      error_msg: err.message,
    });
    return { type: 'hotel', id: watch.id, name: watch.name, status: 'error', error: err.message };
  }

  insertPriceRecord({
    watch_type: 'hotel',
    watch_id: watch.id,
    watch_name: watch.name,
    checked_at: checkedAt,
    price: result.price ?? null,
    matched_name: result.matched_name || '',
    seats_left: null,
    extra_info: result.extra_info || {},
    booking_url: result.booking_url || '',
    status: result.status,
    error_msg: result.error_msg || '',
  });

  if (result.status !== 'ok' || result.price === null) {
    return { type: 'hotel', id: watch.id, name: watch.name, status: result.status, error: result.error_msg };
  }

  const reasons = [];
  const cooldownH = Number(settings.alert_cooldown_hours) || 6;
  const cooled = isCooldownExpired(watch.last_alert_at, cooldownH);

  const isNewLow = statsBefore.min_price !== null && result.price < statsBefore.min_price;
  if (settings.notify_on_new_low === 'true' && isNewLow) {
    reasons.push(`创历史新低（原最低 ¥${statsBefore.min_price}/晚）`);
  }

  const belowTarget = watch.target_price > 0 && result.price <= watch.target_price;
  if (settings.notify_on_target === 'true' && belowTarget) {
    const furtherDrop = watch.last_alert_price !== null && result.price < watch.last_alert_price;
    if (watch.last_alert_price === null || furtherDrop || cooled) {
      reasons.push(`低于目标价 ¥${watch.target_price}/晚`);
    }
  }

  let alerted = false;
  if (reasons.length > 0) {
    const prev = statsBefore.latest_ok?.price;
    const diffStr = prev !== undefined ? `（较上次 ${result.price - prev >= 0 ? '+' : ''}¥${result.price - prev}）` : '';
    const title = `🏨 ${watch.name} ¥${result.price}/晚`;
    const body = [
      `触发原因：${reasons.join('、')}`,
      `日期：${watch.check_in} → ${watch.check_out}${watch.area_tag ? ` (${watch.area_tag})` : ''}`,
      `匹配房源：${result.matched_name} ¥${result.price}/晚${diffStr}`,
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
      markHotelAlerted(watch.id, result.price);
      alerted = true;
    }
  }

  return {
    type: 'hotel',
    id: watch.id,
    name: watch.name,
    status: 'ok',
    price: result.price,
    alerted,
  };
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
      if (w) results.push(await checkSingleHotel(w, settings));
    } else {
      const flights = listFlightWatches().filter(w => w.enabled);
      for (const w of flights) {
        results.push(await checkSingleFlight(w, settings));
      }
      const hotels = listHotelWatches().filter(w => w.enabled);
      for (const w of hotels) {
        results.push(await checkSingleHotel(w, settings));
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
