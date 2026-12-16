import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';

const home = 'https://my.ctrip.com/Home/Index';
const passport = 'https://passport.ctrip.com/user/login?BackUrl=' + encodeURIComponent(home);
const isHome = (url) => new URL(url).origin === 'https://my.ctrip.com';
const isPassport = (url) => new URL(url).origin === 'https://passport.ctrip.com';
const challenge = /请完成安全验证|请进行安全验证|请拖动滑块|请完成验证|访问过于频繁|whaleguard/i;
export const verification = '携程需要安全验证或限制了访问，请在携程核对后重试';
export const timeout = '携程页面加载超时，请稍后重试';
export function checkAccess(text, status) {
  if (challenge.test(text) || [403, 429, 432].includes(status)) throw Error(verification);
  if (status >= 400) throw Error('携程访问失败（HTTP ' + status + '），本次未取得报价');
}

// 登录状态只存在服务端。版本号隔离退出、换号或登录过期前已在运行的查询。
function file() {
  return path.resolve(process.env.DATA_DIR || 'data', 'ctrip', 'session.json');
}
let account;
export function currentAccount() {
  if (!account) {
    account = fs.existsSync(file()) ? JSON.parse(fs.readFileSync(file(), 'utf8')) : { version: randomUUID() };
  }
  return account;
}
function save(value) {
  const dest = file();
  fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
  const tmp = dest + '.' + randomUUID();
  fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
  fs.renameSync(tmp, dest);
  account = value;
}
export function status() {
  const a = currentAccount();
  return {
    state: a.storage ? 'active' : a.expired ? 'expired' : 'anonymous',
    checkedAt: a.checkedAt || null,
  };
}
export function expireLogin(version) {
  const a = currentAccount();
  if (a.version === version && a.storage) {
    save({ version: randomUUID(), expired: true, checkedAt: Date.now() });
  }
  return Error(
    status().state === 'expired'
      ? '携程登录已失效，请在设置中重新扫码登录'
      : '携程需要登录，请在设置中扫码登录',
  );
}
export async function notifyExpired(send) {
  const a = currentAccount();
  if (a.expired && !a.notified && (await send()) && a === account) save({ ...a, notified: true });
}
async function persist(page, version, checked = false) {
  const state = await page.context().storageState();
  const domain = (host) => /(^|\.)ctrip\.com$/i.test(host);
  const storage = {
    cookies: state.cookies.filter((c) => domain(c.domain)),
    origins: state.origins.filter((o) => domain(new URL(o.origin).hostname)),
  };
  if (currentAccount().version !== version || !storage.cookies.length) return false;
  save({
    version: checked ? randomUUID() : version,
    storage,
    checkedAt: checked ? Date.now() : account.checkedAt,
  });
  return true;
}
export async function refreshSession(page, version) {
  if (currentAccount().storage) await persist(page, version);
}

// 复用进程，独立上下文隔离扫码、检查和查价，最后一个页面关闭后延迟回收。
let launching, idleTimer;
let users = 0;
export async function openPage(storageState) {
  clearTimeout(idleTimer);
  users++;
  let context;
  const release = () => {
    if (--users === 0) {
      idleTimer = setTimeout(() => {
        const old = launching;
        launching = null;
        old?.then((b) => b.close()).catch(() => {});
      }, 90000);
      idleTimer.unref();
    }
  };
  try {
    if (!launching) {
      const executablePath = process.env.CTRIP_BROWSER_PATH;
      const task = chromium.launch({
        ...(executablePath ? { executablePath } : { channel: 'chrome' }),
        args: process.platform === 'linux' ? ['--disable-gpu'] : [],
        headless: process.env.CTRIP_HEADLESS === 'true',
      });
      launching = task;
      const clear = () => {
        if (launching === task) launching = null;
      };
      task.then((b) => b.once('disconnected', clear), clear);
    }
    const browser = await launching;
    context = await browser.newContext({ locale: 'zh-CN', reducedMotion: 'reduce', storageState });
    context.once('close', release);
    const page = await context.newPage();
    page.setDefaultTimeout(25000);
    return page;
  } catch {
    if (context) await context.close().catch(() => {});
    else release();
    throw Error('携程浏览器启动失败，请检查 Chrome 安装和显示环境');
  }
}

let login;
function finish(job, phase, message = '') {
  clearTimeout(job.timer);
  job.phase = phase;
  job.message = message;
  delete job.qr;
  job.page
    ?.context()
    .close()
    .catch(() => {});
  job.page = null;
}
async function checkHome(page, version, signingIn) {
  const response = await page.goto(home, { waitUntil: 'domcontentloaded', timeout: 45000 });
  checkAccess('', response?.status());
  await page.waitForFunction(
    () =>
      /退出|个人中心|我的订单|账户安全|我的携程|账号密码登录|忘记密码|安全验证|拖动滑块/.test(
        document.body.innerText,
      ),
    null,
    { timeout: 15000, polling: 400 },
  );
  const text = await page.locator('body').innerText();
  checkAccess(text, response?.status());
  if (isPassport(page.url()) && /扫码登录|账号密码登录|忘记密码/.test(text)) {
    if (!signingIn) throw expireLogin(version);
    throw Error('携程尚未确认登录，请重新扫码');
  }
  if (
    !response?.ok() ||
    !isHome(page.url()) ||
    /账号密码登录|忘记密码/.test(text) ||
    !/退出登录|退出|个人中心|我的订单|账户安全|我的携程/.test(text)
  ) {
    throw Error('携程登录状态暂时无法确认，请稍后重试');
  }
  if (!(await persist(page, version, true))) throw Error('携程未能保存登录状态，请重试');
}
async function run(job, check) {
  try {
    const a = currentAccount();
    const page = await openPage(check ? a.storage : undefined);
    if (login !== job || job.phase !== 'loading') return await page.context().close();
    job.page = page;
    if (!check) {
      job.progress = '正在加载携程官方登录页';
      const res = await page.goto(passport, { waitUntil: 'domcontentloaded', timeout: 35000 });
      checkAccess('', res?.status());
      if (!isPassport(page.url())) throw Error('携程登录页异常，请稍后重试');
      job.progress = '正在切换到携程扫码登录';
      await page.locator('.login-code .icon-ercode').click({ timeout: 15000 });
      job.progress = '正在获取携程登录二维码';
      const qr = page.locator('.qrcode_login .qrcode-box');
      await qr.locator('svg,canvas,img').first().waitFor({ state: 'visible', timeout: 15000 });
      const png = await qr.screenshot({ animations: 'disabled' });
      if (job.phase !== 'loading') return;
      job.qr = png.toString('base64');
      clearTimeout(job.timer);
      job.timer = setTimeout(() => finish(job, 'error', timeout), 190000);
      job.phase = 'scan';
      job.expires = Date.now() + 120000;
      while (isPassport(page.url())) {
        if (Date.now() >= job.expires) throw Error('携程二维码已过期，请重新获取');
        await page.waitForTimeout(1200);
        const text = await page.evaluate(() => document.body.innerText).catch(() => '');
        checkAccess(text);
        if (/二维码.{0,6}(失效|过期)|扫码超时/.test(text)) throw Error('携程二维码已过期，请重新获取');
        if (/扫码成功|扫描成功|在手机上确认|已扫码/.test(text)) {
          job.phase = 'confirm';
          delete job.qr;
        }
      }
      if (!isHome(page.url())) throw Error('携程需要进一步确认，请在携程 App 中核对后重试');
      job.phase = 'checking';
      delete job.qr;
      await page.waitForLoadState('domcontentloaded');
    }
    await checkHome(page, a.version, !check);
    finish(job, 'done');
  } catch (error) {
    if (job.phase === 'error') return;
    if (job.page && error.name === 'TimeoutError') {
      const text = await job.page.evaluate(() => document.body.innerText).catch(() => '');
      if (job.phase === 'error') return;
      if (challenge.test(text)) return finish(job, 'error', verification);
    }
    finish(
      job,
      'error',
      /^携程/.test(error.message)
        ? error.message
        : error.name === 'TimeoutError'
          ? timeout
          : '携程登录页暂不可用，请稍后重试',
    );
  }
}

export function accountAction(action, token) {
  if (action === 'logout') {
    if (login) finish(login, 'error', '携程登录已取消');
    login = null;
    save({ version: randomUUID() });
    return status();
  }
  if (action === 'start' || action === 'check') {
    // 仅允许拥有原请求随机令牌的页面重试，不向其他页面暴露二维码。
    const requestToken = typeof token === 'string' && /^[a-f0-9]{48}$/.test(token) ? token : randomUUID();
    if (login?.token === requestToken && login.action === action) {
      return { token: login.token, ...accountAction('poll', requestToken) };
    }
    if (action === 'check' && !currentAccount().storage) return { ...status(), phase: 'done' };
    if (login && !['done', 'error'].includes(login.phase))
      throw Error('已有携程登录操作，请完成或取消后重试');
    const job = {
      token: requestToken,
      action,
      phase: 'loading',
      progress: action === 'check' ? '正在向携程确认登录状态' : '正在启动携程浏览器',
    };
    login = job;
    job.timer = setTimeout(() => finish(job, 'error', '携程登录页加载超时，请重新尝试'), 70000);
    run(job, action === 'check');
    return { token: job.token, phase: job.phase, progress: job.progress };
  }
  if (!login || login.token !== token) throw Error('携程登录请求已结束，请重新操作');
  if (action === 'cancel') {
    finish(login, 'error', '携程登录已取消');
    login = null;
    return status();
  }
  if (action !== 'poll') throw Error('无效操作');
  const { phase, message, qr, expires } = login;
  return {
    ...status(),
    phase,
    message,
    qr,
    expires,
    progress: phase === 'loading' ? login.progress : undefined,
  };
}
