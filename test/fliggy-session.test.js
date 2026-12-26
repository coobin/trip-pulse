import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { fliggyAction, fliggyStatus, fliggyUrl, fliggyAccount, expireFliggy, saveFliggySession } from '../src/fliggy-session.js';

const stay = {hotel_id:'50418885',check_in:'2027-04-12',check_out:'2027-04-14'};
test('飞猪酒店只允许固定详情页和有效的日期、编号', () => {
  assert.equal(fliggyUrl(stay),'https://hotel.fliggy.com/hotel_detail2.htm?shid=50418885&checkIn=2027-04-12&checkOut=2027-04-14');
  assert.throws(()=>fliggyUrl({...stay,hotel_id:'1&shid=2'}));
  assert.throws(()=>fliggyUrl({...stay,check_out:'2027-04-11'}));
});

test('淘宝二维码限发起页面，取消、超时和登出不泄漏或恢复会话', async t => {
  const dir = process.env.DATA_DIR = mkdtempSync(join(tmpdir(),'trip-fliggy-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const token='a'.repeat(48);
  const foreign='b'.repeat(48);
  let url = 'https://login.taobao.com/havanaone/login/login.htm';
  let expired = false;
  let redirected = false;
  const ctx = {
    once(){},close:async()=>{},newPage:async()=>page,
    storageState:async()=>({cookies:[{domain:'.taobao.com',value:'private'},{domain:'.fliggy.com',value:'private'},
      {domain:'.ctrip.com',value:'wrong-domain'},{domain:'.nottaobao.com',value:'wrong-domain'}]}),
  };
  const page = {
    setDefaultTimeout(){},context:()=>ctx,url:()=>url,goto:async target=>{
      if (redirected) url=target;
      return {ok:()=>true};
    },
    locator:()=>({waitFor:async()=>{},screenshot:async()=>Buffer.from('QR'),
      innerText:async()=>expired?'二维码已过期':'手机扫码登录'}),
    waitForTimeout:()=>new Promise(r=>setImmediate(r)),waitForURL:async()=>{
      if(redirected) throw Object.assign(Error('redirect'),{name:'TimeoutError'});
    },
  };
  t.mock.method(chromium,'launch',async()=>({once(){},newContext:async()=>ctx}));
  const tick=()=>new Promise(r=>setImmediate(r));
  const poll=()=>fliggyAction('poll',token);
  assert.throws(()=>fliggyAction('start',token),/选定/);
  assert.throws(()=>fliggyAction('start','bad',stay),/无效/);
  fliggyAction('start',token,stay);
  await tick();
  assert.equal(poll().phase,'scan');
  assert.ok(poll().qr);
  assert.throws(()=>fliggyAction('start',foreign,stay),/已有/);
  assert.throws(()=>fliggyAction('poll',foreign),/结束/);
  assert.throws(()=>fliggyAction('cancel',foreign),/结束/);
  fliggyAction('cancel',token);
  assert.throws(poll,/结束/);
  expired=true;
  fliggyAction('start',token,stay);
  await tick();
  assert.equal(poll().phase,'error');
  assert.equal(poll().qr,undefined);
  expired=false;
  fliggyAction('cancel',token);
  fliggyAction('start',token,stay);
  await tick();
  url=fliggyUrl(stay);
  await tick();
  assert.equal(poll().phase,'done');
  assert.equal(poll().qr,undefined);
  assert.equal(fliggyStatus().state,'active');
  const file=join(dir,'fliggy','session.json');
  assert.equal(statSync(file).mode & 0o777,0o600);
  assert.doesNotMatch(readFileSync(file,'utf8'),/wrong-domain/);
  assert.doesNotMatch(JSON.stringify(poll()),/private|cookies|storage/);
  expireFliggy('stale');
  assert.equal(fliggyStatus().state,'active');
  const stale=fliggyAccount().version;
  fliggyAction('logout');
  assert.equal(await saveFliggySession(page,stale,true),false);
  assert.equal(fliggyStatus().state,'anonymous');
  assert.doesNotMatch(readFileSync(file,'utf8'),/private/);
  url='https://login.taobao.com/havanaone/login/login.htm';
  fliggyAction('start',token,stay);
  await tick();
  url='https://passport.taobao.com/verify';
  await tick();
  assert.equal(poll().phase,'error');
  assert.match(poll().message,/额外身份验证/);
  assert.equal(fliggyStatus().state,'anonymous');
  fliggyAction('cancel',token);
  url='https://login.taobao.com/havanaone/login/login.htm';
  fliggyAction('start',token,stay);
  await tick();
  redirected=true;
  url='https://pass.fliggy.com/add';
  await tick();
  assert.equal(poll().phase,'done');
  assert.equal(url,fliggyUrl(stay));
  assert.equal(fliggyStatus().state,'active');
  fliggyAction('logout');
});
