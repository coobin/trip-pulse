import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { openPage } from './ctrip-session.js';
import { validateStay } from './hotel-input.js';

const origin = 'https://hotel.fliggy.com';
const detail = '/hotel_detail2.htm';
const loginOrigin = 'https://login.taobao.com';
const file = () => path.resolve(process.env.DATA_DIR || 'data', 'fliggy', 'session.json');
let account, login;

export function fliggyUrl(stay) {
  validateStay(stay);
  if (!/^[1-9]\d{0,15}$/.test(stay.hotel_id)) throw Error('飞猪酒店编号无效');
  return origin + detail + '?' + new URLSearchParams({
    shid: stay.hotel_id, checkIn: stay.check_in, checkOut: stay.check_out,
  });
}

export function fliggyAccount() {
  if (!account) account = fs.existsSync(file()) ? JSON.parse(fs.readFileSync(file(), 'utf8')) : { version: randomUUID() };
  return account;
}

export function fliggyStatus() {
  const a = fliggyAccount();
  return { state: a.storage ? 'active' : a.expired ? 'expired' : 'anonymous', checkedAt: a.checkedAt ?? null };
}

function save(data) {
  const dest = file();
  fs.mkdirSync(path.dirname(dest), {recursive:true,mode:0o700});
  const tmp = dest + '.' + randomUUID();
  fs.writeFileSync(tmp, JSON.stringify(data), {mode:0o600,flag:'wx'});
  fs.renameSync(tmp, dest);
  account = data;
}

export function expireFliggy(version) {
  if (fliggyAccount().version === version && account.storage) {
    save({version:randomUUID(), expired:true, checkedAt:Date.now()});
  }
}

function officialHotelSite(url) {
  return url.protocol === 'https:' && ['hotel.fliggy.com','www.fliggy.com'].includes(url.hostname);
}

export async function saveFliggySession(page, version, verified = false, active = () => true) {
  const { cookies } = await page.context().storageState();
  if (!active() || fliggyAccount().version !== version || !officialHotelSite(new URL(page.url()))) return false;
  const keep = cookies.filter(c => /(^|\.)(fliggy|taobao)\.com$/i.test(c.domain));
  if (!keep.length || (!verified && !account.storage)) return false;
  save({
    version: verified ? randomUUID() : version,
    storage: { cookies: keep, origins: [] },
    checkedAt: verified ? Date.now() : account.checkedAt,
  });
  return true;
}

function finish(job, phase, message = '') {
  console.info('[fliggy-login]', job.phase, '->', phase, message);
  clearTimeout(job.timer);
  job.phase = phase;
  job.message = message;
  delete job.qr;
  job.page?.context().close().catch(() => {});
  job.page = null;
}

function matchesDetail(url, stay) {
  return url.origin === origin && url.pathname === detail && url.searchParams.get('shid') === stay.hotel_id;
}

function checkVerification(text) {
  if (/请完成安全验证|请拖动滑块|访问过于频繁|请完成下方验证/.test(text)) {
    throw Error('飞猪要求安全验证，请在淘宝 App 中核对');
  }
}

// 扫码确认后可能停在跨站跳转页。不要把中间页当成登录结果，也不依赖其加载全部资源。
async function verifyRedirect(page, stay) {
  await page.waitForURL(u => matchesDetail(u,stay), {waitUntil:'commit',timeout:12000})
    .catch(err => { if (err.name !== 'TimeoutError') throw err; });
  if (matchesDetail(new URL(page.url()),stay)) return;
  const text = await page.locator('body').innerText({timeout:3000}).catch(() => '');
  checkVerification(text);
  const url = new URL(page.url());
  if (url.origin === 'https://passport.taobao.com' && !/身份校验流程已经结束/.test(text)) {
    throw Error('淘宝要求额外身份验证。扫码窗口无法完成短信验证，请勿在此输入验证码');
  }
  if (officialHotelSite(url) && /退出登录|安全退出|退出账号/.test(text)) return;
  const response = await page.goto(fliggyUrl(stay),{waitUntil:'commit',timeout:45000});
  if (!response?.ok()) throw Error('飞猪未能重新打开酒店详情页');
  if (new URL(page.url()).origin === loginOrigin) throw Error('淘宝已扫码，但飞猪仍要求登录，请在手机上核对授权');
}

async function run(job, stay) {
  const check = job.action === 'check';
  const target = fliggyUrl(stay);
  const active = () => job === login && !['done','error'].includes(job.phase);
  try {
    const current = fliggyAccount();
    const page = await openPage(check ? current.storage : undefined);
    if (!active()) return await page.context().close();
    job.page = page;
    page.on?.('framenavigated', frame => {
      if (frame !== page.mainFrame()) return;
      const url = new URL(frame.url());
      const site = /^(?:[\w-]+\.)*(?:taobao|fliggy|alitrip)\.com$/.test(url.hostname) ? url.hostname : 'other';
      console.info('[fliggy-login]', job.phase, site, matchesDetail(url,stay) ? 'hotel' : 'redirect');
    });
    const response = await page.goto(target, {waitUntil:'domcontentloaded',timeout:48000});
    if (!response?.ok()) throw Error('飞猪详情页加载失败，请稍后重试');
    if (!check) {
      if (new URL(page.url()).origin !== loginOrigin) throw Error('飞猪未打开淘宝官方登录页，请稍后再试');
      job.progress = '正在获取淘宝官方二维码';
      const qr = page.locator('.qrcode-login .qrcode-img canvas');
      await qr.waitFor({state:'visible',timeout:15000});
      const png = await qr.screenshot({animations:'disabled',timeout:8000});
      if (!active() || new URL(page.url()).origin !== loginOrigin) return;
      job.qr = png.toString('base64');
      job.phase = 'scan';
      job.expires = Date.now() + 110000;
      clearTimeout(job.timer);
      job.timer = setTimeout(() => finish(job,'error','飞猪登录超时，请重新扫码'),205000);
      while (active() && new URL(page.url()).origin === loginOrigin) {
        if (Date.now() >= job.expires) throw Error('淘宝二维码已过期，请重新获取');
        const text = await page.locator('body').innerText({timeout:2000}).catch(() => '');
        if (/二维码.{0,6}(失效|过期)|扫码超时/.test(text)) throw Error('淘宝二维码已过期，请重新获取');
        if (/扫码成功|扫描成功|请在手机上确认/.test(text)) {
          delete job.qr;
          job.phase = 'confirm';
        }
        await page.waitForTimeout(1000);
      }
      if (!active()) return;
      delete job.qr;
      job.phase = 'checking';
      await verifyRedirect(page,stay);
    }
    if (!active()) return;
    const url = new URL(page.url());
    if (check && url.origin === loginOrigin) {
      expireFliggy(current.version);
      return finish(job,'error','飞猪登录已失效，请重新扫码');
    }
    const text = await page.locator('body').innerText({timeout:15000});
    checkVerification(text);
    if (!matchesDetail(url,stay) && !(officialHotelSite(url) && /退出登录|安全退出|退出账号/.test(text))) {
      throw Error('飞猪未返回指定酒店，请在淘宝 App 核对登录状态');
    }
    if (!active() || !(await saveFliggySession(page,current.version,true,active))) throw Error('飞猪登录状态未能保存，请重试');
    finish(job,'done');
  } catch (e) {
    if (active()) finish(job,'error',/^(飞猪|淘宝)/.test(e.message) ? e.message :
      job.phase === 'checking' ? '飞猪登录后的酒店页未能完成验证，请稍后重试' : '淘宝登录页加载失败或需要额外验证，请稍后再试');
  }
}

export function fliggyAction(action, token, stay) {
  if (action === 'logout') {
    if (login) finish(login,'error');
    login = null;
    save({version:randomUUID()});
    return fliggyStatus();
  }
  if (typeof token !== 'string' || !/^[a-f0-9]{48}$/.test(token)) throw Error('飞猪登录请求无效');
  if (action === 'start' || action === 'check') {
    if (login?.token === token && login.action === action) return fliggyAction('poll',token);
    if (login && !['done','error'].includes(login.phase)) throw Error('已有飞猪登录请求，请先完成或取消');
    if (!stay) throw Error('请先在酒店监控中选定一家飞猪酒店并保存');
    fliggyUrl(stay);
    if (action === 'check' && !fliggyAccount().storage) return {...fliggyStatus(),phase:'done'};
    const job = login = {token,action,phase:'loading',progress:action === 'check' ? '正在验证飞猪登录' : '正在打开淘宝官方登录页'};
    job.timer = setTimeout(() => finish(job,'error','淘宝登录页加载超时，请重试'),75000);
    run(job,stay);
    return {phase:job.phase,progress:job.progress};
  }
  if (!login || login.token !== token) throw Error('飞猪登录请求已结束');
  if (action === 'cancel') {
    finish(login,'error');
    login = null;
    return fliggyStatus();
  }
  if (action !== 'poll') throw Error('无效操作');
  const {phase,progress,message,qr,expires} = login;
  return {...fliggyStatus(),phase,progress,message,qr,expires};
}
