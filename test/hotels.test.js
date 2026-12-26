import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { hotelSuggestions, hotelUrl, matchesStay, roomQuote } from '../src/ctrip-hotel.js';
import { normalizeHotel } from '../src/hotel-input.js';
import { matchFlyaiHotel } from '../src/flyai.js';

const hotel = { name: '蓝点度假村及水疗中心', dest_name: '巴厘岛', check_in: '2027-04-10', check_out: '2027-04-12' };
const fly = { source: 'flyai', hotel_id: '7' };
const trip = { source: 'ctrip', hotel_id: '981758' };
const both = { ...hotel, channels: [fly, trip], target_price: 500 };

test('携程候选只保留酒店，按酒店、入住日期和人数核对房型请求', () => {
  const item = (typeName, keywordId) => ({ keyword: { keywordContentInfo:
    { typeName, keywordId, keyword: hotel.name, displayTexts: [{key:'CONTENT',value:'乌鲁瓦图'}] } } });
  const rows = hotelSuggestions({ mainKeywordList: { keywords: [item('景点',1),item('酒店',981758)] } });
  assert.deepEqual(rows, [{ name: hotel.name, hotel_id: '981758', address: '乌鲁瓦图' }]);
  const stay = { ...hotel, ...trip };
  assert.match(hotelUrl(stay), /981758\.html\?checkin=2027-04-10&checkout=2027-04-12/);
  const q = { hotelId:981758, checkIn:'20270410', checkOut:'20270412', adult:2, roomQuantity:1 };
  assert.ok(matchesStay(q, stay));
  for (const patch of [{hotelId:2},{checkIn:'20270411'},{checkOut:'20270413'},{adult:1},{roomQuantity:2},{childInfoItems:[5]}]) {
    assert.equal(matchesStay({...q,...patch}, stay), false);
  }
});

test('取可订含税均价，不把儿童计价标记误判为不可订，不混入整单、售罄或非人民币价格', () => {
  const room = (price, patch) => ({ bookingStatusInfo: {isBooking:true},
    priceInfo: { price, currency:'CNY', displayPricePrefix:'含税/费 均' }, ...patch });
  const quote = roomQuote({ saleRoomMap: {
    a: room(754), b: room(488,{isChildPriceRoom:true,physicalRoomId:2,totalPriceInfo:{total:{content:'¥976'}}}),
    c: room(12,{bookingStatusInfo:{isBooking:false}}), d: room(76,{priceInfo:{price:76,currency:'USD'}}),
    e: room(100,{reserveInfo:{personFilterMatch:false}}), f: room(23,{ruleInfo:{minQuantity:2}}),
    g: room(0), h: room(1,{bookingStatusInfo:{isBooking:true,isHidePrice:true}}),
  }, physicRoomMap:{2:{name:'标准双床房'}} });
  assert.equal(quote.price,488);
  assert.equal(quote.extra_info.room,'标准双床房');
  assert.equal(roomQuote({isRoomListSoldOut:true}).status,'empty');
  assert.throws(()=>roomQuote({isLogin:false,isRoomListSoldOut:true}),/登录/);
  assert.throws(()=>roomQuote({saleRoomMap:{}}),/报价/);
});

function refundableRoom(price, patch = {}, desc = '04月05日 13:00前') {
  const step = {
    ladderType: 'Free', currentPolicy: true, policyTitle: '免费取消',
    customCurrencyPrice: {amount: 0}, originCurrencyPrice: {amount: 0},
    hotelLocalDeadline: '2027-04-05T13:00:00+08:00', deadline: '/Date(1806901200000+0800)/',
    localTimeDesc: desc, ...patch,
  };
  return { name:'标准双床房', bookingStatusInfo:{isBooking:true}, mealInfo:{title:'2份早餐'},
    priceInfo:{price, currency:'CNY'}, cancelInfo:{ title:'当地时间' + desc + '可免费取消',
      ladderDetailInfo:[step, {currentPolicy:false,ladderType:'Full'}] } };
}

test('携程最低价与免费取消套餐分开，收费、失效、信息矛盾和仅有标题的套餐不入选', () => {
  const now = Date.parse('2027-04-01T00:00:00Z');
  const standard = {...refundableRoom(446),name:'标准双人间',cancelInfo:{title:'不可取消'}};
  const bad = [
    {currentPolicy:false}, {ladderType:'Partial'}, {customCurrencyPrice:{amount:1}},
    {originCurrencyPrice:{amount:0.01}}, {customCurrencyPrice:null}, {hotelLocalDeadline:''},
    {hotelLocalDeadline:'2027-04-05T13:00:00'}, {deadline:'/Date(1806901201000+0800)/'},
    {localTimeDesc:'04月06日 13:00前'}, {hotelLocalStartTime:'2027-04-03T00:00:00+08:00'},
  ].map(patch => refundableRoom(450,patch));
  const titleOnly = refundableRoom(450);
  delete titleOnly.cancelInfo.ladderDetailInfo;
  const rooms = [standard,...bad,titleOnly,{...refundableRoom(450),bookingStatusInfo:{isBooking:false}}];
  assert.equal(roomQuote({saleRoomMap:rooms},now).extra_info.free_cancel,null);
  const valid = refundableRoom(502);
  const quote = roomQuote({saleRoomMap:[...rooms,refundableRoom(702),valid]},now);
  assert.equal(quote.price,446);
  assert.equal(quote.extra_info.room,'标准双人间');
  assert.equal(quote.extra_info.free_cancel.price,502);
  assert.equal(quote.extra_info.free_cancel.room,'标准双床房');
  assert.equal(quote.extra_info.free_cancel.meal,'2份早餐');
  assert.equal(quote.extra_info.free_cancel.until,'2027-04-05T13:00:00+08:00');
  assert.equal(roomQuote({saleRoomMap:[valid]},Date.parse('2027-04-05T05:00:00Z')).extra_info.free_cancel,null);
});

test('同价优先选期限较晚的套餐，跨年零点以酒店页面 23:59 为准', () => {
  const midnight = refundableRoom(502,{hotelLocalDeadline:'2028-01-01T00:00:00-05:00',
    deadline:'/Date(' + Date.parse('2028-01-01T05:00:00Z') + '-0500)/'},'12月31日 23:59前');
  const data = {saleRoomMap:[refundableRoom(502),midnight]};
  assert.equal(roomQuote(data,Date.parse('2027-01-01')).extra_info.free_cancel.until,'2027-12-31T23:59:00-05:00');
  assert.equal(roomQuote(data,Date.parse('2028-01-01T04:59:00Z')).extra_info.free_cancel,null);
});

test('飞猪同名优先锁定编号，指定酒店缺失时不取第一家', () => {
  const other = {name:hotel.name,shId:'8',price:99};
  const wanted = {...other,shId:'7',price:439};
  assert.equal(matchFlyaiHotel([other,wanted],fly).price,439);
  assert.equal(matchFlyaiHotel([other],fly).status,'empty');
  assert.equal(matchFlyaiHotel([other,{...wanted,price:null}],fly).status,'empty');
  assert.equal(matchFlyaiHotel([other,wanted],{hotel_name:hotel.name}).status,'empty');
  assert.equal(matchFlyaiHotel([wanted],{hotel_name:hotel.name}).price,439);
});

test('拒绝错误日期、重复平台和无效携程编号', () => {
  for (const patch of [{check_out:hotel.check_in},{check_in:'2027-02-30'},{channels:[]},{channels:[fly,fly]},{channels:[trip,{source:'flyai'}]},
    {channels:[{source:'ctrip',hotel_id:'../x'}]}, {channels:[{source:'other'}]}]) {
    assert.throws(()=>normalizeHotel({...both,...patch}));
  }
});

test('旧库只补飞猪渠道，双平台独立统计，仅免费取消价报警和冷却，忽略删除和改期之前的请求', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'trip-hotels-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  process.env.DATA_DIR = dir;
  const old = new DatabaseSync(join(dir,'tracker.db'));
  old.exec(`CREATE TABLE hotel_watches(id INTEGER PRIMARY KEY, name TEXT, dest_name TEXT, keywords TEXT,
    area_tag TEXT, check_in TEXT, check_out TEXT, target_price REAL, enabled INTEGER,
    last_alert_price REAL, last_alert_at TEXT, created_at TEXT);
    INSERT INTO hotel_watches VALUES(1,'旧店','上海','旧店','','2027-04-10','2027-04-11',300,1,
      299,'2026-12-01 12:00:00','2026-12-01 11:00:00');`);
  old.close();
  const db = await import('../src/db.js');
  const { checkHotelChannel } = await import('../src/monitor.js');
  const legacy = db.getHotelWatch(1);
  assert.deepEqual(legacy.channels.map(c=>c.source),['flyai']);
  assert.equal(legacy.channels[0].last_alert_price,299);
  const w = db.createHotelWatch(both);
  const sent = [];
  const send = async payload => { sent.push(payload); return {status:'ok'}; };
  const settings = { notify_on_new_low:'true', notify_on_target:'true' };
  const run = (channel, lookup) => checkHotelChannel(w, channel, settings, { lookup, send });
  const price = price => async () => ({status:'ok',price,matched_name:hotel.name});
  const [a,b] = w.channels;
  const offer = (lowest, amount) => async () => ({...await price(lowest)(),extra_info:{
    free_cancel:{ price:amount, until:'2099-04-05T13:00:00+08:00', room:'标准双床房', meal:'2份早餐' },
  }});
  await Promise.all([run(a,price(439)),run(b,price(410))]);
  await run(a,price(399));
  await run(b,offer(400,502));
  assert.equal(sent.length,0);
  await run(b,offer(420,499));
  assert.equal(sent.length,1);
  assert.match(sent[0].title,/携程.*免费取消 ¥499/);
  assert.match(sent[0].body,/2099-04-05 13:00 前可免费取消（酒店当地时间 UTC\+08:00）/);
  assert.match(sent[0].body,/标准双床房 · 2份早餐/);
  assert.match(sent[0].body,/原最低 ¥502/);
  assert.doesNotMatch(sent[0].body,/420|410|400/);
  await run(b,price(390));
  await run(b,offer(380,499));
  assert.equal(sent.length,1);
  await run(b,offer(390,480));
  assert.equal(sent.length,2);
  assert.equal(db.getWatchHistoryStats('hotel',w.id,0,'ctrip').min_price,380);
  assert.equal(db.getWatchHistoryStats('hotel',w.id,0,'flyai').min_price,399);
  await run(b,async()=>{ throw Error('携程登录异常'); });
  const stats = db.getWatchHistoryStats('hotel',w.id,0,'ctrip');
  assert.equal(stats.latest.status,'error');
  assert.equal(stats.latest_ok.price,390);
  assert.equal(stats.free.min_price,480);
  assert.deepEqual(stats.free.series.map(r=>r.price),[502,499,499,480]);
  assert.equal(sent.length,2);
  assert.match(db.exportRecordsCsv(),/酒店,携程/);
  assert.match(db.exportRecordsCsv(),/480,2099-04-05T13:00:00[+]08:00,标准双床房,2份早餐/);
  const failed = await checkHotelChannel(w,b,settings,{lookup:offer(399,470),send:async()=>({status:'error'})});
  assert.equal(failed.alerted,false);
  assert.equal(db.listAlertLogs(1)[0].bark_status,'error');
  const edited = db.updateHotelWatch(w.id,{target_price:400});
  assert.equal(edited.channels[1].last_alert_price,480);
  db.updateHotelWatch(w.id,{channels:[trip]});
  assert.equal((await run(a,price(101))).status,'skipped');
  const reloaded = await import('../src/db.js?reopen');
  assert.deepEqual(reloaded.getHotelWatch(w.id).channels.map(c=>c.source),['ctrip']);
  const moved = db.updateHotelWatch(w.id,{check_out:'2027-04-15',channels:[fly,trip]});
  assert.ok(moved.channels.every(c => c.revision === 1 && c.last_alert_at === null));
  assert.equal((await run(b,price(99))).status,'skipped');
  assert.equal(db.getWatchHistoryStats('hotel',w.id,1,'ctrip').total_checks,0);
  const switched = db.updateHotelWatch(w.id,{channels:[fly,{...trip,hotel_id:'123'}],enabled:false});
  assert.deepEqual(switched.channels.map(c=>c.revision),[1,2]);
  await run(switched.channels[1],offer(99,111));
  assert.equal(sent.length,2);
  assert.equal(db.listRecords({watch_type:'hotel',watch_id:w.id}).length,11);
  assert.equal(db.getWatchHistoryStats('hotel',w.id,1,'ctrip').free.min_price,null);
  const result = await run(switched.channels[1],async()=>{db.deleteHotelWatch(w.id);return price(88)();});
  assert.equal(result.status,'skipped');
  assert.equal(db.listRecords({watch_type:'hotel',watch_id:w.id}).length,0);

  const newLow = db.createHotelWatch({...both,target_price:0});
  const check = lookup => checkHotelChannel(newLow,newLow.channels[1],settings,{lookup,send});
  assert.equal((await check(price(99))).alerted,false);
  assert.equal((await check(offer(120,502))).alerted,false);
  assert.equal((await check(offer(110,501))).alerted,true);
  const flyCheck = lookup => checkHotelChannel(newLow,newLow.channels[0],settings,{lookup,send});
  assert.equal((await flyCheck(price(50))).alerted,false);
  assert.equal((await flyCheck(offer(120,560))).alerted,false);
  assert.equal((await flyCheck(offer(118,555))).alerted,true);
  assert.match(sent.at(-1).title,/飞猪.*免费取消 ¥555/);
  assert.match(sent.at(-1).body,/原最低 ¥560/);
  assert.equal(db.getWatchHistoryStats('hotel',newLow.id,0,'flyai').free.min_price,555);
  assert.equal(db.getWatchHistoryStats('hotel',newLow.id,0,'ctrip').free.min_price,501);
  assert.match(db.exportRecordsCsv(),/555,2099-04-05T13:00:00[+]08:00,标准双床房/);
  assert.equal(db.listAlertLogs(1)[0].bark_status,'ok');
  const target = db.createHotelWatch(both);
  const hit = lookup => checkHotelChannel(target,target.channels[1],settings,{lookup,send});
  assert.equal((await hit(offer(100,500))).alerted,true);
  assert.equal((await hit(offer(80,500))).alerted,false);
});
