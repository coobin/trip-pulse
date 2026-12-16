const ctripAccount = (() => {
  const message = $('#ctripMessage');
  const scan = $('#ctripScan');
  const qr = $('#ctripQR');
  const start = $('#ctripStart'),
    check = $('#ctripCheck'),
    logout = $('#ctripLogout'),
    cancel = $('#ctripCancel');
  const post = (action, token) =>
    api('/api/ctrip/session', {
      method: 'POST',
      body: JSON.stringify({ action, token }),
      signal: AbortSignal.timeout(12000),
    });
  const getStatus = () => api('/api/ctrip/status', { signal: AbortSignal.timeout(12000) });
  let version = 0,
    token,
    timer,
    countdown,
    elapsed;
  function label({ state, checkedAt }) {
    const time = checkedAt ? new Date(checkedAt).toLocaleString('zh-CN', { hour12: false }) : '';
    if (state === 'active') return '已登录 · 最近验证 ' + time;
    if (state === 'expired') return '登录已失效 · ' + time;
    return '未登录 · 匿名查价';
  }
  async function summary() {
    try {
      $('#ctripSummary').textContent = label(await getStatus());
    } catch {
      $('#ctripSummary').textContent = '暂时无法读取状态';
    }
  }
  function render(data) {
    $('#ctripState').textContent = $('#ctripSummary').textContent = label(data);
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
    if (action === 'logout' && !confirm('清除服务器保存的携程登录状态？所有携程监控将改用匿名查价。')) return;
    close();
    const request = version;
    busy(true);
    message.className = 'chosen';
    let progress = {
      start: '正在连接查价服务器',
      check: '正在向携程确认登录状态',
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
          progress = data.progress || '正在打开携程官方登录页';
          tickProgress();
        } else clearInterval(elapsed);
        if (data.state) render(data);
        if (data.phase === 'error') throw Error(data.message);
        if (!data.phase || data.phase === 'done') {
          token = null;
          busy(false);
          message.textContent =
            data.state === 'active'
              ? '登录状态已保存，搜索和定时监控会共用此账号。'
              : data.state === 'expired'
                ? '请重新扫码，恢复携程查价。'
                : '使用携程 App 扫码登录后，可查询要求登录的航线。';
          return;
        }
        if (data.phase === 'scan') message.textContent = '请用携程 App 扫码，并在手机上确认登录。';
        if (data.phase === 'scan' && data.qr && !qr.hasAttribute('src')) {
          qr.src = 'data:image/png;base64,' + data.qr;
          scan.classList.remove('hidden');
          const tick = () => {
            const left = Math.max(0, Math.ceil((data.expires - Date.now()) / 1000));
            $('#ctripCountdown').textContent = left ? '剩余 ' + left + ' 秒' : '二维码已过期';
          };
          tick();
          countdown = setInterval(tick, 1000);
        }
        if (['confirm', 'checking'].includes(data.phase)) {
          scan.classList.add('hidden');
          qr.removeAttribute('src');
          message.textContent =
            data.phase === 'confirm' ? '已扫码，请在手机上确认。' : '正在验证携程登录状态…';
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
  document.addEventListener('click', (e) => {
    if (!e.target.closest('[data-ctrip]')) return;
    openModal('ctripModal');
    $('#ctripState').textContent = '';
    operate('status');
  });
  start.onclick = () => operate('start');
  check.onclick = () => operate('check');
  logout.onclick = () => operate('logout');
  cancel.onclick = () => operate('status');
  return { summary, close };
})();
