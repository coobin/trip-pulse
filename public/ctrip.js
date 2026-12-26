function accountDialog(provider, name, app) {
  const fliggy = provider === 'fliggy';
  const element = suffix => $('#' + provider + suffix);
  const message = element('Message');
  const scan = element('Scan');
  const qr = element('QR');
  const start = element('Start'),
    check = element('Check'),
    logout = element('Logout'),
    cancel = element('Cancel');
  const post = (action, token) =>
    api('/api/' + provider + '/session', {
      method: 'POST',
      body: JSON.stringify({ action, token }),
      signal: AbortSignal.timeout(12000),
    });
  const getStatus = () => api('/api/' + provider + '/status', { signal: AbortSignal.timeout(12000) });
  let version = 0,
    token,
    timer,
    countdown,
    elapsed;
  function label({ state, checkedAt }) {
    const time = checkedAt ? new Date(checkedAt).toLocaleString('zh-CN', { hour12: false }) : '';
    if (state === 'active') return '已登录 · 最近验证 ' + time;
    if (state === 'expired') return '登录已失效 · ' + time;
    return fliggy ? '未登录 · 仅展示 FlyAI 起价' : '未登录 · 匿名查价';
  }
  async function summary() {
    try {
      element('Summary').textContent = label(await getStatus());
    } catch {
      element('Summary').textContent = '暂时无法读取状态';
    }
  }
  function render(data) {
    element('State').textContent = element('Summary').textContent = label(data);
    start.textContent = data.state === 'anonymous' ? '扫码登录' : '重新扫码';
    check.classList.toggle('hidden', data.state !== 'active');
    logout.classList.toggle('hidden', data.state === 'anonymous');
  }
  function busy(value) {
    start.disabled = check.disabled = logout.disabled = value;
    cancel.classList.toggle('hidden', !value);
    if (!value) {
      clearInterval(countdown);
      clearInterval(elapsed);
      qr.removeAttribute('src');
      scan.classList.add('hidden');
    }
  }
  function close() {
    version++;
    clearTimeout(timer);
    if (token) post('cancel', token).catch(() => {});
    token = null;
    busy(false);
  }
  async function operate(action) {
    if (action === 'logout' && !confirm(fliggy ? '清除服务器保存的淘宝登录状态？飞猪仍会查询酒店起价。' : '清除服务器保存的携程登录状态？所有携程监控将改用匿名查价。')) return;
    close();
    const request = version;
    busy(true);
    message.className = 'chosen';
    let progress = {
      start: '正在连接查价服务器',
      check: '正在向' + name + '确认登录状态',
      logout: '正在清除登录状态',
      status: '正在读取登录状态',
    }[action];
    // 即使首次响应丢失，重试和取消也能定位原来的扫码请求。
    const starting = action === 'start' || action === 'check';
    if (starting) {
      token = Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) =>
        b.toString(16).padStart(2, '0'),
      ).join('');
    }
    const started = Date.now();
    let retries = 0;
    const tickProgress = () => {
      const seconds = Math.floor((Date.now() - started) / 1000);
      message.textContent = progress + '… 已等待 ' + seconds + ' 秒';
    };
    tickProgress();
    elapsed = setInterval(tickProgress, 1000);
    const step = async (poll = false) => {
      try {
        const data = action === 'status' ? await getStatus() : await post(poll ? 'poll' : action, token);
        if (request !== version) {
          if (data.token) post('cancel', data.token).catch(() => {});
          return;
        }
        retries = 0;
        if (data.token) token = data.token;
        if (data.phase === 'loading') {
          progress = data.progress || '正在打开' + app + '官方登录页';
          tickProgress();
        } else clearInterval(elapsed);
        if (data.state) render(data);
        if (data.phase === 'error') throw Error(data.message);
        if (!data.phase || data.phase === 'done') {
          token = null;
          busy(false);
          message.textContent =
            data.state === 'active'
              ? (fliggy ? '登录状态已保存，可用于核对飞猪酒店详情。' : '登录状态已保存，搜索和定时监控会共用此账号。')
              : data.state === 'expired'
                ? '请重新扫码，恢复' + name + '查价。'
                : fliggy ? '使用淘宝 App 扫码，授权服务器读取飞猪酒店房型和取消政策。' : '使用携程 App 扫码登录后，可查询要求登录的航线。';
          return;
        }
        if (data.phase === 'scan') message.textContent = '请用' + app + ' App 扫码，并在手机上确认登录。';
        if (data.phase === 'scan' && data.qr && !qr.hasAttribute('src')) {
          qr.src = 'data:image/png;base64,' + data.qr;
          scan.classList.remove('hidden');
          const tick = () => {
            const left = Math.max(0, Math.ceil((data.expires - Date.now()) / 1000));
            element('Countdown').textContent = left ? '剩余 ' + left + ' 秒' : '二维码已过期';
          };
          tick();
          countdown = setInterval(tick, 1000);
        }
        if (['confirm', 'checking'].includes(data.phase)) {
          scan.classList.add('hidden');
          qr.removeAttribute('src');
          message.textContent =
            data.phase === 'confirm' ? '已扫码，请在手机上确认。' : (fliggy ? '手机已确认，正在核验飞猪酒店页。请保持窗口打开，直到显示「登录状态已保存」。' : '正在验证携程登录状态…');
        }
        timer = setTimeout(() => step(true), data.phase === 'loading' ? 800 : 1800);
      } catch (err) {
        if (request !== version) return;
        const disconnected =
          err.name === 'TimeoutError' || err.name === 'AbortError' || err.name === 'TypeError';
        if (disconnected && starting && retries < 2) {
          progress = '与服务器通信中断，正在重试（' + ++retries + '/2）';
          message.textContent = progress;
          timer = setTimeout(() => step(poll), 800);
          return;
        }
        close();
        message.className = 'quote-error';
        message.textContent = disconnected ? '无法连接查价服务器，请检查网络后重试。' : err.message;
      }
    };
    await step();
  }
  function open() {
    openModal(provider + 'Modal');
    element('State').textContent = '';
    operate('status');
  }
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-' + provider + ']')) open();
  });
  start.onclick = () => operate('start');
  check.onclick = () => operate('check');
  logout.onclick = () => operate('logout');
  cancel.onclick = () => operate('status');
  return { summary, close, open };
}

const ctripAccount = accountDialog('ctrip', '携程', '携程');
const fliggyModal = $('#ctripModal').cloneNode(true);
for (const el of [fliggyModal, ...fliggyModal.querySelectorAll('[id]')]) el.id = el.id.replace('ctrip', 'fliggy');
for (const el of fliggyModal.querySelectorAll('[data-close]')) el.dataset.close = 'fliggyModal';
fliggyModal.setAttribute('aria-labelledby', 'fliggyHeading');
fliggyModal.querySelector('h3').textContent = '飞猪酒店 · 淘宝扫码登录';
fliggyModal.querySelector('img').alt = '淘宝官方登录二维码';
fliggyModal.querySelector('.modal-card > :last-child').textContent =
  '用淘宝 App 扫码并确认登录。淘宝登录状态保存在服务器，供飞猪酒店监控共用。仅在可信设备上操作，请勿分享二维码。';
document.body.append(fliggyModal);
const fliggyAccount = accountDialog('fliggy', '飞猪', '淘宝');
if (new URLSearchParams(location.search).get('account') === 'fliggy') fliggyAccount.open();
