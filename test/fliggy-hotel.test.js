import test from 'node:test';
import assert from 'node:assert/strict';
import { fliggyDeadline, fliggyResponse, matchesFliggyRequest, summarizeFliggyRoom } from '../src/fliggy-hotel.js';

const stay = {hotel_id:'7',check_in:'2027-04-12',check_out:'2027-04-14'};
const now = Date.parse('2027-01-01T00:00:00Z');
const rate = {
  enable:true, quota:1, maxReserveAmount:1, adultNum:2, childerNum:0, ages:[],
  checkIn:stay.check_in,checkOut:stay.check_out, dailyPrices:[{},{}], breakfirstCalList:['双早','双早'],
  price:'519', avgPriceWithTax:{amountCNY:519}, isHotelPackage:0, refundDesc:'限时取消',
  refundPolicy:['当地时间4月4日23点(北京时间4月4日23点)前可免费取消。\n当地时间4月4日23点(北京时间4月4日23点)及以后不可取消，未入住将收取全额费用。'],
};
const room = (...rates) => summarizeFliggyRoom({items:[{sellerName:'专营店',sellerRoomPrices:rates}]},'标准双床房',stay,now);

test('飞猪只读指定酒店、日期、房型及一间双人房的报价响应', () => {
  const u = new URL('https://hotel.fliggy.com/ajax/hotelDetailRT.htm?shid=7&checkIn=2027-04-12&checkOut=2027-04-14&srtid=55&aNum_1=2&start=0');
  const matches = url => matchesFliggyRequest(url,stay,'55');
  assert.ok(matches(u));
  for (const k of ['shid','checkIn','checkOut','srtid','aNum_1','aNum_2','start']) {
    const changed = new URL(u);
    changed.searchParams.set(k,'9');
    assert.equal(matches(changed),false);
  }
  assert.equal(matches(u.href.replace('hotel.fliggy.com','example.org')),false);
  assert.deepEqual(fliggyResponse(Buffer.from('jsonp950({"code":200});')), {code:200});
  assert.throws(()=>fliggyResponse(Buffer.from('jsonp950({});alert(1)')));
});

test('飞猪按酒店当地时间核对跨年、跨时区、分钟与到期瞬间', () => {
  const deadline = (s, time = now) => fliggyDeadline({...rate,refundPolicy:[s]},stay.check_in,time);
  assert.equal(fliggyDeadline(rate,stay.check_in,now),'2027-04-04T23:00:00+08:00');
  assert.equal(fliggyDeadline(rate,stay.check_in,Date.parse('2027-04-04T15:00Z')),null);
  assert.equal(deadline('当地时间12月31日23点30分（北京时间1月1日3点30分）前免费取消',Date.parse('2026-10-01')),'2026-12-31T23:30:00+04:00');
  for (const s of ['当地时间2月30日1点(北京时间2月30日1点)前免费取消','当地时间4月4日1点(北京时间4月5日23点)前可免费取消',
    '取消需要支付539元，建议选择免费取消套餐','4月5日前可免费取消','当地时间4月4日1点(北京时间4月4日1点)前扣取部分房费']) {
    assert.equal(deadline(s),null);
  }
});

test('飞猪同一卖家多个报价分开核对，收费、无房、错日期和错人数均排除', () => {
  const low = {...rate,price:'440',avgPriceWithTax:{amountCNY:440},refundDesc:'不可取消'};
  const fee = {...low,price:'449',avgPriceWithTax:{amountCNY:449},refundDesc:'有条件取消',refundPolicy:['取消扣除539元']};
  const later = {...rate,refundPolicy:['当地时间4月5日1点(北京时间4月5日1点)前可免费取消。']};
  assert.equal(room(low,fee).free_cancel,null);
  assert.equal(room({...rate,refundPolicy:[...rate.refundPolicy,'取消扣手续费']}).free_cancel,null);
  const result = room(low,fee,rate,later);
  assert.equal(result.price,440);
  assert.deepEqual(result.free_cancel,{price:519,room:'标准双床房',seller:'专营店',price_type:'含税均价',meal:'双早',cancellation:'限时取消',until:'2027-04-05T01:00:00+08:00'});
  for (const patch of [{enable:false},{quota:0},{maxReserveAmount:0},{checkIn:'2027-04-10'},{checkOut:'2027-04-15'},
    {adultNum:1},{childerNum:1},{ages:[2]},{dailyPrices:[{}]},{isHotelPackage:1},{price:'299'},{avgPriceWithTax:null}]) {
    assert.equal(room({...rate,...patch}),null);
  }
});
