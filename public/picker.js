// 预览只保存去程和允许的返程标识。每次监控重新向对应平台询价。
const flightPicker = (() => {
  const form = document.querySelector('#flightForm');
  const box = document.querySelector('#flightPicker');
  const search = document.querySelector('#btnPreviewFlight');
  const compare = document.querySelector('#btnCompareGoogle');
  let version = 0,
    selection,
    outs,
    picked,
    backs,
    google,
    busy,
    mode,
    choosing;
  let targetTouched = false;
  let wakePoll, controller;
  const quotes = {};
  function cancel() {
    version++;
    controller?.abort();
    wakePoll?.();
    mode = '';
  }

  // 只有一个轮询循环。多个恢复事件只唤醒当前等待，不并发创建新任务。
  function resume() {
    if (document.hidden || !navigator.onLine) return;
    if (busy) wakePoll?.();
    else refreshExpired();
  }
  document.addEventListener('visibilitychange', resume);
  for (const event of ['pageshow', 'online', 'focus']) window.addEventListener(event, resume);

  function waitForPoll(delay) {
    return new Promise(resolve => {
      const wake = () => {
        clearTimeout(timer);
        wakePoll = null;
        resolve();
      };
      const timer = document.hidden || !navigator.onLine ? null : setTimeout(wake, delay);
      wakePoll = wake;
    });
  }

  function refreshExpired() {
    if (busy || !quotes[mode] || Date.now() < quotes[mode].expiresAt || !box.querySelector('.leg-list')) return false;
    load(mode, undefined, true);
    return true;
  }
  form.target_price.addEventListener('input', () => {
    targetTouched = true;
  });
  function suggest(price) {
    if (!targetTouched && price > 0) form.target_price.value = Math.max(10, Math.floor(price * 0.09) * 10);
  }
  const split = () => form.trip.value === 'split';
  const round = () => form.trip.value !== 'single';
  const query = () => ({
    source: form.source.value,
    origin: form.origin.value.trim(),
    destination: form.destination.value.trim(),
    dep_date: form.dep_date.value,
    back_date: round() ? form.back_date.value : '',
    combo_mode: split(),
  });

  function setBusy(value) {
    busy = value;
    search.disabled = compare.disabled = value;
    form.querySelector('[type=submit]').disabled = value;
  }

  function sync() {
    const ctrip = form.source.value === 'ctrip';
    document.querySelector('#sourceHint').textContent = ctrip
      ? '携程网页 · 1 位成人 · 列表起价'
      : '飞猪 · 实时机票报价';
    document.querySelector('#returnDate').classList.toggle('hidden', !round());
    form.back_date.required = round();
    form.back_date.disabled = !round();
    form.back_date.min = form.dep_date.value;
    document.querySelector('#manualFlights').classList.toggle('hidden', ctrip || !!selection || choosing);
    document.querySelector('#manualBack').classList.toggle('hidden', !split());
    search.textContent = round() ? '搜索去程' : '搜索航班';
  }

  function reset(initial = null) {
    cancel();
    delete quotes.out;
    delete quotes.back;
    selection = initial;
    outs = backs = google = [];
    picked = null;
    choosing = false;
    setBusy(false);
    sync();
    box.innerHTML = initial
      ? '<div class="chosen">已选去程　' +
        esc(initial.out.replace('@', ' ')) +
        (initial.backs.length
          ? '<br>可选返程　' + esc(initial.backs.map((k) => k.replace('@', ' ')).join(' / '))
          : '') +
        '</div>'
      : '';
  }

  function init(watch) {
    targetTouched = Boolean(watch);
    form.source.value = watch?.source || 'ctrip';
    form.source.disabled = Boolean(watch);
    form.trip.value = watch?.combo_mode ? 'split' : watch && !watch.back_date ? 'single' : 'round';
    reset(watch?.selection || null);
    form.closest('.modal-card').scrollTop = 0;
  }

  for (const field of ['origin', 'destination', 'source', 'trip', 'dep_date', 'back_date']) {
    form.elements[field].addEventListener('input', () => {
      form.preferred_flight.value = form.preferred_back_flight.value = '';
      reset();
    });
  }

  function legText(leg) {
    const first = leg.segments[0],
      last = leg.segments.at(-1);
    const via =
      leg.via ||
      leg.segments
        .slice(0, -1)
        .map((s) => s.arrCity)
        .join(' / ');
    return `<span class="leg-info">
      <strong>${esc(first.depTime.slice(-5))} <span class="leg-arrow">→</span> ${esc(last.arrTime.slice(-5))}
      ${last.arrTime.slice(0, 5) !== first.depTime.slice(0, 5) ? '<small>' + esc(last.arrTime.slice(0, 5)) + ' 到</small>' : ''}</strong>
      <span>${esc(leg.airline)} ${esc(leg.numbers.join(' + '))}</span>
      <small>${esc(first.depCity)} → ${esc(last.arrCity)} · ${esc(via || (leg.numbers.length === 1 ? '直飞' : '中转'))} ${esc(leg.duration)}</small>
    </span>`;
  }
  const total = (leg) => (split() ? picked.price : 0) + leg.price;

  function showList(removed = [], previous = {}) {
    const isBack = mode === 'back';
    const list = isBack ? backs : outs;
    box.innerHTML = `${
      isBack
        ? `<div class="chosen"><div class="pick-head"><b>已选去程 · ${esc(form.dep_date.value)}</b>
      <button type="button" class="btn btn-sm btn-outline" data-change>更换去程</button></div>
      ${renderFlightSegments([{ segments: picked.segments, label: picked.airline || '去程' }])}</div>`
        : ''
    }
      <div class="pick-head"><b>${isBack ? '选择返程 · 可多选' : '选择去程'}　${list.length} 个方案</b>
        <select class="select-sm" aria-label="航班排序" id="legSort"><option value="price">低价优先</option><option value="time">早班优先</option><option value="direct">直飞优先</option></select></div>
      ${quotes[mode] ? `<small class="muted">报价时间 ${new Date(quotes[mode].quotedAt).toLocaleString('zh-CN', { hour12: false })} · 预览保留 15 分钟</small>` : ''}
      ${removed.length ? `<div class="quote-error">本次未找到原选返程 ${esc(removed.join(' / '))}，请重新确认。</div>` : ''}
      <input id="filterLeg" aria-label="筛选航班" placeholder="筛选航司、航班号或中转地">
      <div id="pickTotal"></div><div class="leg-list"></div>`;
    const filter = box.querySelector('#filterLeg'),
      sort = box.querySelector('#legSort');
    filter.value = previous.filter || '';
    sort.value = previous.sort || 'price';
    function renderRows() {
      const sorted = list
        .map((l, i) => ({ l, i }))
        .filter(({ l }) =>
          [l.airline, l.via, ...l.numbers, ...l.segments.map((s) => s.arrCity)]
            .join(' ')
            .toUpperCase()
            .includes(filter.value.trim().toUpperCase()),
        );
      if (sort.value === 'time') sorted.sort((a, b) => a.l.key.split('@')[1].localeCompare(b.l.key.split('@')[1]));
      if (sort.value === 'direct') sorted.sort((a, b) => a.l.numbers.length - b.l.numbers.length);
      box.querySelector('.leg-list').innerHTML =
        sorted
          .map(({ l, i }) => {
            const isChosen = isBack && selection.backs.includes(l.key);
            const diff = l.price - list[0].price;
            const info = isBack
              ? (split() ? '合计' : l.priceType || '往返') + (diff > 0 ? ' +¥' + Math.round(diff) : ' 最低')
              : round() && !split()
                ? '往返起价'
                : '单程';
            return `<button type="button" class="leg-row" data-leg="${i}" aria-pressed="${isChosen}">
          ${legText(l)}<span class="leg-price">${fmtPrice(isBack ? total(l) : l.price)}<small>${info}</small>
          ${isBack && split() ? '<small>返程 ' + fmtPrice(l.price) + '</small>' : ''}</span>
          <span class="pick-mark">${isBack ? (isChosen ? '✓' : '○') : '›'}</span></button>`;
          })
          .join('') || '<p class="muted">没有符合筛选条件的航班</p>';
    }
    filter.oninput = sort.onchange = renderRows;
    renderRows();
    summary();
  }

  function summary() {
    const el = box.querySelector('#pickTotal');
    if (!el || mode !== 'back') return;
    const allowed = backs.filter((b) => selection.backs.includes(b.key));
    if (allowed.length) suggest(Math.min(...allowed.map(total)));
    el.innerHTML = allowed.length
      ? `<div class="pick-head"><b>已选 ${allowed.length} 个返程 · 监控最低组合</b>
      <strong>${fmtPrice(Math.min(...allowed.map(total)))}</strong></div>
      <div class="muted pick-names">${esc(allowed.map((b) => b.key.replace('@', ' ')).join(' / '))}</div>`
      : '<p class="muted">勾选能接受的返程，系统只监控选中组合的最低价。</p>';
  }

  async function load(stage, token, refreshing = false) {
    const q = query();
    if (!q.origin || !q.destination || !q.dep_date || (round() && (!q.back_date || q.back_date < q.dep_date))) {
      showToast('请填写城市和有效的出发、返程日期');
      return;
    }
    const previous = refreshing ? {
      filter: box.querySelector('#filterLeg')?.value,
      sort: box.querySelector('#legSort')?.value,
    } : undefined;
    cancel();
    const request = version;
    controller = new AbortController();
    const { signal } = controller;
    setBusy(true);
    mode = stage;
    const compareOnly = stage === 'google';
    if (!compareOnly) {
      choosing = true;
      if (stage === 'out') {
        selection = picked = null;
        outs = backs = [];
        delete quotes.back;
      }
      delete quotes[stage];
      sync();
    }
    const label = compareOnly ? 'Google Flights' : q.source === 'ctrip' ? '携程' : '飞猪';
    const selectedOut = stage === 'back' && picked
      ? `<div class="chosen"><b>已选去程 · ${esc(form.dep_date.value)}</b>${legText(picked)}</div>`
      : '';
    box.innerHTML = selectedOut + '<p class="chosen" data-progress></p>';
    const start = Date.now();
    let progress, retried = refreshing;
    function updateProgress() {
      const line = box.querySelector('[data-progress]');
      if (request !== version || !line) return;
      line.textContent =
        (retried ? '预览已过期，已自动重查 · ' : '') +
        (progress || '正在查询' +
        label +
        (stage === 'back' ? '可搭配的返程' : '航班')) +
        '… 已等待 ' +
        Math.floor((Date.now() - start) / 1000) +
        ' 秒';
    }
    updateProgress();
    const timer = setInterval(updateProgress, 1000);
    const body = JSON.stringify({
      ...q,
      async: true,
      out: stage === 'back' ? picked.key : undefined,
      departure_token: token,
    });
    const submit = () => api(compareOnly ? '/api/flights/compare' : '/api/flights/legs', {
      method: 'POST', body, signal,
    });
    try {
      let data = await submit();
      let sentAt;
      let pollFailed = false;
      while (data.pending) {
        if (signal.aborted) return;
        progress = data.progress;
        await waitForPoll(1500);
        if (signal.aborted) return;
        if (document.hidden || !navigator.onLine) continue;
        sentAt = Date.now();
        try {
          data = await api('/api/flights/legs/' + data.pending, { signal });
          pollFailed = false;
          // 恢复页面时浏览器可能刚交付一条休眠前的响应。
          if (data.remainingMs == null || Date.now() < sentAt + data.remainingMs) continue;
        } catch (err) {
          if (signal.aborted) return;
          // 恢复网络时仅重试读取同一任务，不重新发起查价。
          if (err instanceof TypeError && !pollFailed) {
            pollFailed = true;
            continue;
          }
          if (err.code !== 'PREVIEW_EXPIRED') throw err;
        }
        if (compareOnly || q.source !== 'ctrip' || retried) throw Error('预览已过期，请手动重试');
        if (document.hidden || !navigator.onLine) await waitForPoll(0);
        if (signal.aborted) return;
        retried = true;
        progress = '';
        updateProgress();
        data = await submit();
      }
      if (request !== version) return;
      if (!data.items?.length) throw Error(data.message || '暂无可用方案，请更改日期或购票方式');
      if (compareOnly) {
        google = data.items;
        box.innerHTML = `<div class="pick-head"><b>Google Flights · 仅供比价</b><button type="button" class="btn btn-sm btn-outline" data-exit>返回监控</button></div>
          <div class="leg-list">${google
            .map(
              (
                i,
                n,
              ) => `<div class="option-item"><div>${renderFlightSegments(i.journeysDetail)}</div><b>${fmtPrice(i.price)}</b>
            ${i.departureToken && !token ? `<button type="button" class="btn btn-sm btn-outline" data-google="${n}">选返程</button>` : ''}</div>`,
            )
            .join('')}</div>`;
      } else {
        if (data.quotedAt) quotes[stage] = { quotedAt: data.quotedAt, expiresAt: sentAt + data.remainingMs };
        let removed = [];
        if (stage === 'out') outs = data.items;
        else {
          if (data.out?.key !== picked.key) throw Error('所选去程已变化，请重新确认');
          backs = data.items;
          picked = data.out;
          const available = new Set(backs.map(b => b.key));
          removed = selection.backs.filter(key => !available.has(key));
          selection.backs = selection.backs.filter(key => available.has(key));
        }
        showList(removed, previous);
        box.scrollIntoView({ block: 'start' });
      }
    } catch (err) {
      if (request !== version) return;
      if (stage === 'back') backs = [];
      box.innerHTML = selectedOut + `<div class="quote-error">${esc(err.message)}
        ${!compareOnly && q.source === 'ctrip' && /登录/.test(err.message) ? '<button type="button" class="btn btn-sm btn-outline" data-ctrip>管理携程登录</button>' : ''}
        ${stage === 'back' ? '<button type="button" class="btn btn-sm btn-primary" data-retry>重试返程</button> <button type="button" class="btn btn-sm btn-outline" data-change>更换去程</button>' : ''}
        ${compareOnly ? '<button type="button" class="btn btn-sm btn-outline" data-exit>返回监控</button>' : ''}</div>`;
    } finally {
      clearInterval(timer);
      if (request === version) setBusy(false);
    }
  }

  box.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn || busy) return;
    const data = btn.dataset;
    if ('ctrip' in data) return;
    if ('google' in data) return load('google', google[data.google].departureToken);
    if ('exit' in data) {
      if (choosing && outs.length) {
        mode = picked && backs.length ? 'back' : 'out';
        showList();
        refreshExpired();
      } else reset(selection);
      return;
    }
    if ('retry' in data && picked) return load('back');
    if ('change' in data) {
      selection = null;
      picked = null;
      backs = [];
      mode = 'out';
      showList();
      refreshExpired();
      return;
    }
    if (refreshExpired()) return;
    if (mode === 'out') {
      picked = outs[data.leg];
      selection = { out: picked.key, backs: [] };
      if (round()) return load('back');
      suggest(picked.price);
      box.innerHTML = `<div class="chosen">${legText(picked)}<b>${fmtPrice(picked.price)}</b></div>`;
    } else {
      const key = backs[data.leg].key;
      const active = !selection.backs.includes(key);
      selection.backs = active ? [...selection.backs, key] : selection.backs.filter((k) => k !== key);
      btn.setAttribute('aria-pressed', String(active));
      btn.querySelector('.pick-mark').textContent = active ? '✓' : '○';
      summary();
    }
  });
  search.onclick = () => load('out');
  compare.onclick = () => load('google');

  function payload() {
    const q = query();
    if (busy || refreshExpired()) return null;
    if (choosing && round() && !backs.length) {
      showToast('请先查询并确认返程');
      return null;
    }
    if ((q.source === 'ctrip' || choosing || selection) && (!selection || (round() && !selection.backs.length))) {
      showToast('请先选定去程和可接受的返程');
      return null;
    }
    return {
      ...q,
      selection,
      preferred_flight: selection ? '' : form.preferred_flight.value,
      preferred_back_flight: selection ? '' : form.preferred_back_flight.value,
    };
  }
  return {
    init,
    payload,
    cancel,
  };
})();
