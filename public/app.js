const state = {
  overview: null,
  records: [],
  alerts: [],
  activeTab: 'records',
};

const $ = sel => document.querySelector(sel);
const $$ = sel => Array.from(document.querySelectorAll(sel));

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showToast(msg, duration = 3000) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.add('hidden'), duration);
}

async function api(url, opts = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && data.login) {
    // 会话到期时重新从首页进入认证，不重放保存或删除操作。
    window.location.replace('/');
  }
  if (!res.ok) throw new Error(data.error || data.responseText || `请求失败 (${res.status})`);
  return data;
}

function fmtPrice(v) {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return '--';
  return '¥' + Math.round(Number(v)).toLocaleString('zh-CN');
}

function renderSvgChart(series, targetPrice) {
  if (!series || series.length === 0) {
    return `<div class="chart-box"><div class="chart-head"><span>价格走势</span><span>暂无历史数据</span></div></div>`;
  }
  const W = 320;
  const H = 96;
  const padL = 8, padR = 8, padT = 12, padB = 18;
  const prices = series.map(p => Number(p.price));
  if (targetPrice > 0) prices.push(Number(targetPrice));
  let minP = Math.min(...prices);
  let maxP = Math.max(...prices);
  if (minP === maxP) {
    minP = Math.max(0, minP - 50);
    maxP = maxP + 50;
  } else {
    const pad = (maxP - minP) * 0.12;
    minP = Math.max(0, minP - pad);
    maxP = maxP + pad;
  }

  const xOf = i => series.length === 1 ? W / 2 : padL + (i / (series.length - 1)) * (W - padL - padR);
  const yOf = p => padT + ((maxP - p) / (maxP - minP)) * (H - padT - padB);

  const pts = series.map((p, i) => ({ x: xOf(i), y: yOf(Number(p.price)), ...p }));
  const linePath = pts.map((pt, i) => `${i === 0 ? 'M' : 'L'}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' ');
  const areaPath = pts.length > 1
    ? `${linePath} L${pts[pts.length - 1].x.toFixed(1)},${H - padB} L${pts[0].x.toFixed(1)},${H - padB} Z`
    : '';

  const targetLine = targetPrice > 0
    ? `<line x1="${padL}" y1="${yOf(targetPrice).toFixed(1)}" x2="${W - padR}" y2="${yOf(targetPrice).toFixed(1)}" stroke="#c7621b" stroke-dasharray="4 3" stroke-width="1.2" opacity="0.8"/>`
    : '';

  const dots = pts.map(pt =>
    `<circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="${pts.length > 25 ? 2.2 : 3.2}" fill="#0f6d6e">
      <title>${esc(pt.checked_at)}：¥${pt.price}${pt.seats_left != null ? `（余${pt.seats_left}张）` : ''}</title>
    </circle>`
  ).join('');

  const firstTime = series[0].checked_at.slice(5, 16);
  const lastTime = series[series.length - 1].checked_at.slice(5, 16);

  return `
    <div class="chart-box">
      <div class="chart-head">
        <span>最近 ${series.length} 次记录走势${targetPrice > 0 ? ` · 橙虚线=目标¥${targetPrice}` : ''}</span>
        <span>${esc(firstTime)} ~ ${esc(lastTime)}</span>
      </div>
      <svg class="chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
        ${areaPath ? `<path d="${areaPath}" fill="rgba(15,109,110,0.10)"/>` : ''}
        ${targetLine}
        ${pts.length > 1 ? `<path d="${linePath}" fill="none" stroke="#0f6d6e" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>` : ''}
        ${dots}
      </svg>
    </div>
  `;
}

function renderDelta(delta) {
  if (delta === null || delta === undefined) return `<span class="delta flat">首次记录</span>`;
  if (delta < 0) return `<span class="delta down">↓ 降 ¥${Math.abs(delta)}</span>`;
  if (delta > 0) return `<span class="delta up">↑ 涨 ¥${delta}</span>`;
  return `<span class="delta flat">持平</span>`;
}

function renderFlightSegments(journeys) {
  if (!Array.isArray(journeys) || !journeys.length) return '';
  return journeys.map(j => `
    <div class="seg-group">
      <div class="seg-label">${esc(j.label || '行程')}</div>
      ${(j.segments || []).map(seg => `
        <div class="seg-row">
          <span class="seg-time num">${esc(seg.depTime)} → ${esc(seg.arrTime)}</span>
          <span class="seg-route">${esc(seg.depCity)}${seg.depCity && seg.arrCity ? '→' : ''}${esc(seg.arrCity)}</span>
          <span class="seg-no">${esc(seg.flightNo)}</span>
        </div>
      `).join('')}
    </div>
  `).join('');
}

function renderOverview() {
  const ov = state.overview;
  if (!ov) return;

  $('#statusLine').textContent = `定时任务：${ov.cron_schedule}（北京时间）· 最近检查：${ov.monitor.lastRunAt || '尚未运行'}`;

  $('#statusStrip').innerHTML = `
    <span class="pill ${ov.flyai_key_configured ? 'ok' : 'warn'}">
      ${ov.flyai_key_configured ? '✓ 飞猪 API Key 已配置' : '⚠ 未配置飞猪 API Key'}
    </span>
    <span class="pill ${ov.bark_configured ? 'ok' : 'warn'}">
      ${ov.bark_configured ? '✓ Bark 推送已配置' : '⚠ 尚未填写 Bark 地址（点右上角设置）'}
    </span>
    <span class="pill">⏱ 频率：${esc(ov.cron_schedule)}</span>
    <span class="pill">${ov.monitor.running ? '🔄 正在查价中…' : '● 后台待命中'}</span>
  `;

  // Flights
  if (!ov.flights.length) {
    $('#flightList').innerHTML = `<div class="empty-card">暂无机票监控项，点右上角「+ 添加机票监控」开始。</div>`;
  } else {
    $('#flightList').innerHTML = ov.flights.map(f => {
      const s = f.stats;
      const fresh = s.latest_status === 'ok';
      const hitTarget = fresh && f.target_price > 0 && s.latest_price !== null && s.latest_price <= f.target_price;
      const lowSeats = fresh && f.low_seats_threshold > 0 && s.latest_seats_left !== null && s.latest_seats_left <= f.low_seats_threshold;
      const topOpts = (s.extra?.top_options || []).slice(0, 4);
      const topHtml = topOpts.length
        ? `<details class="options-details">
            <summary>查看本轮 Top ${topOpts.length} 航班报价</summary>
            ${topOpts.map(o => `
              <div class="option-item">
                <span>${esc(o.outbound)}${o.inbound ? `<br>${esc(o.inbound)}` : ''}</span>
                <span class="num">${fmtPrice(o.price)}${o.seats != null ? `<br><small class="muted">余${o.seats}</small>` : ''}</span>
              </div>`).join('')}
           </details>`
        : '';

      return `
        <article class="card ${f.enabled ? '' : 'paused'}">
          <div class="card-top">
            <div>
              <h3 class="card-title"><span class="tag channel">${f.source === 'ctrip' ? '携程' : '飞猪'}</span> ${esc(f.name)}</h3>
              <div class="card-meta">
                ${esc(f.origin)} → ${esc(f.destination)} · ${esc(f.dep_date)}${f.back_date ? ` ~ ${esc(f.back_date)}` : '（单程）'}
                ${f.selection ? ` · 去 ${esc(f.selection.out.replace('@',' '))}${f.selection.backs.length ? ' · 返 '+esc(f.selection.backs.map(k=>k.replace('@',' ')).join(' / ')) : ''}` : f.combo_mode
                  ? `${f.preferred_flight ? ` · 去 ${esc(f.preferred_flight)}` : ''}${f.preferred_back_flight ? ` / 返 ${esc(f.preferred_back_flight)}` : ''}`
                  : (f.preferred_flight ? ` · 盯 ${esc(f.preferred_flight)}` : '')}
              </div>
            </div>
            <div>
              ${f.combo_mode ? '<span class="tag">自由组合</span>' : ''}
              ${hitTarget ? '<span class="tag good">已达目标价</span>' : ''}
              ${lowSeats ? `<span class="tag danger">余票 ${s.latest_seats_left}</span>` : ''}
              ${!f.enabled ? '<span class="tag warn">已暂停</span>' : ''}
            </div>
          </div>

          <div class="price-row">
            <div>
              <span class="price-big">${fmtPrice(fresh ? s.latest_price : null)}</span>
              <span class="price-unit">${f.combo_mode ? '两张单程合计' : f.back_date ? esc(s.extra?.price_type || '往返') : '单程'}${f.source === 'ctrip' && fresh ? '起' : ''}</span>
            </div>
            ${fresh ? renderDelta(s.delta) : '<span class="tag warn">'+(s.latest_status==='empty'?'未匹配':s.latest_status?'查价异常':'待查价')+'</span>'}
          </div>

          <div class="kpi-strip">
            <div>
              <div class="kpi-label">历史最低</div>
              <div class="kpi-val">${fmtPrice(s.min_price)}</div>
            </div>
            <div>
              <div class="kpi-label">目标报警价</div>
              <div class="kpi-val">${f.target_price > 0 ? fmtPrice(f.target_price) : '仅新低'}</div>
            </div>
            <div>
              <div class="kpi-label">余票 / 已查</div>
              <div class="kpi-val">${fresh && s.latest_seats_left !== null ? `${s.latest_seats_left} 张` : '--'} · ${s.total_checks}次</div>
            </div>
          </div>

          ${!fresh && s.latest_error ? `<div class="quote-error">${esc(s.latest_error)}${s.latest_ok_at ? `<br>上次成功 · ${esc(s.latest_ok_at)}　${fmtPrice(s.latest_price)}` : ''}</div>` : ''}
          ${fresh && s.extra?.journeys?.length
            ? `<div class="matched-box seg-box">${renderFlightSegments(s.extra.journeys)}</div>`
            : (fresh && s.latest_matched_name
              ? `<div class="matched-box">${esc(s.latest_matched_name)}</div>`
              : '')}

          ${renderSvgChart(s.series, f.target_price)}
          ${fresh ? topHtml : ''}

          <div class="card-foot">
            <span class="muted">${s.latest_checked_at ? `更新：${s.latest_checked_at.slice(5, 16)}` : '等待首次查价'}</span>
            <div class="card-actions">
              ${f.ctrip_url && (!fresh || !f.combo_mode || f.source !== 'ctrip') ? `<a class="btn btn-sm btn-outline" href="${esc(f.ctrip_url)}" target="_blank" rel="noopener">携程核价</a>` : ''}
              ${fresh && (f.source !== 'ctrip' || f.combo_mode) && s.latest_booking_url ? `<a class="btn btn-sm btn-primary" href="${esc(s.latest_booking_url)}" target="_blank" rel="noopener">${s.extra?.back_booking_url ? '去程预订' : '去预订'}</a>` : ''}
              ${fresh && s.extra?.back_booking_url ? `<a class="btn btn-sm btn-outline" href="${esc(s.extra.back_booking_url)}" target="_blank" rel="noopener">返程预订</a>` : ''}
              ${f.source !== 'ctrip' ? `<button class="btn btn-sm btn-outline" data-copy-ctrip="${f.id}">添加携程监控</button>` : ''}
              <button class="btn btn-sm btn-ghost" data-run-type="flight" data-run-id="${f.id}">查一次</button>
              <button class="btn btn-sm btn-ghost" data-edit-flight="${f.id}">编辑</button>
              <button class="btn btn-sm btn-danger" data-del-flight="${f.id}">删</button>
            </div>
          </div>
        </article>
      `;
    }).join('');
  }

  // Hotels
  if (!ov.hotels.length) {
    $('#hotelList').innerHTML = `
      <div class="empty-card">
        <p style="margin:0 0 12px;">还没有添加心仪酒店。点下面按钮，可以直接选 <strong>Canggu / Uluwatu / Gili T</strong> 日期并「试搜预览」添加！</p>
        <button class="btn btn-primary" onclick="openHotelModal()">+ 添加第一家心仪酒店</button>
      </div>`;
  } else {
    $('#hotelList').innerHTML = ov.hotels.map(h => {
      const s = h.stats;
      const hitTarget = h.target_price > 0 && s.latest_price !== null && s.latest_price <= h.target_price;
      return `
        <article class="card ${h.enabled ? '' : 'paused'}">
          <div class="card-top">
            <div>
              <h3 class="card-title">${esc(h.name)}</h3>
              <div class="card-meta">
                ${h.area_tag ? `<span class="tag">${esc(h.area_tag)}</span>` : ''}
                ${esc(h.dest_name)} · ${esc(h.check_in)} → ${esc(h.check_out)}
              </div>
            </div>
            <div>
              ${hitTarget ? '<span class="tag good">已达目标价</span>' : ''}
              ${!h.enabled ? '<span class="tag warn">已暂停</span>' : ''}
            </div>
          </div>

          <div class="price-row">
            <div>
              <span class="price-big">${fmtPrice(s.latest_price)}</span>
              <span class="price-unit">/ 晚</span>
            </div>
            ${renderDelta(s.delta)}
          </div>

          <div class="kpi-strip">
            <div>
              <div class="kpi-label">历史最低</div>
              <div class="kpi-val">${fmtPrice(s.min_price)}</div>
            </div>
            <div>
              <div class="kpi-label">目标报警价</div>
              <div class="kpi-val">${h.target_price > 0 ? fmtPrice(h.target_price) : '仅新低'}</div>
            </div>
            <div>
              <div class="kpi-label">已记录次数</div>
              <div class="kpi-val">${s.total_checks} 次</div>
            </div>
          </div>

          ${s.latest_matched_name
            ? `<div class="matched-box">飞猪匹配：${esc(s.latest_matched_name)}${s.extra?.star ? ` · ${esc(s.extra.star)}` : ''}</div>`
            : (s.latest_error ? `<div class="matched-box" style="border-left-color:#c43d3d">${esc(s.latest_error)}</div>` : '')}

          ${renderSvgChart(s.series, h.target_price)}

          <div class="card-foot">
            <span class="muted">${s.latest_checked_at ? `更新：${s.latest_checked_at.slice(5, 16)}` : '等待首次查价'}</span>
            <div class="card-actions">
              ${s.latest_booking_url ? `<a class="btn btn-sm btn-primary" href="${esc(s.latest_booking_url)}" target="_blank" rel="noopener">看房态</a>` : ''}
              <button class="btn btn-sm btn-ghost" data-run-type="hotel" data-run-id="${h.id}">查一次</button>
              <button class="btn btn-sm btn-ghost" data-edit-hotel="${h.id}">编辑</button>
              <button class="btn btn-sm btn-danger" data-del-hotel="${h.id}">删</button>
            </div>
          </div>
        </article>
      `;
    }).join('');
  }

  // 更新筛选下拉框
  const sel = $('#filterWatch');
  const curVal = sel.value;
  const opts = ['<option value="">全部监控项</option>'];
  ov.flights.forEach(f => opts.push(`<option value="flight:${f.id}">✈️ ${f.source==='ctrip'?'携程':'飞猪'} · ${esc(f.name)}</option>`));
  ov.hotels.forEach(h => opts.push(`<option value="hotel:${h.id}">🏨 ${esc(h.name)}</option>`));
  sel.innerHTML = opts.join('');
  sel.value = curVal;
}

function renderRecords() {
  const rows = state.records;
  if (!rows.length) {
    $('#recordsBody').innerHTML = `<tr><td colspan="8" style="text-align:center;color:var(--muted);padding:24px;">暂无查询记录，点击右上角「立即查价」马上抓取第一条记录</td></tr>`;
    return;
  }
  const collapsed = [];
  const lastByWatch = new Map();
  for (const r of rows) {
    const watchKey = `${r.watch_type}:${r.watch_id}:${r.revision}`;
    const sig = `${r.price ?? ''}|${r.matched_name || ''}|${r.seats_left ?? ''}|${r.status || ''}|${r.error_msg || ''}`;
    const prev = lastByWatch.get(watchKey);
    if (prev && prev._sig === sig) {
      prev._count += 1;
    } else {
      const entry = { ...r, _sig: sig, _count: 1 };
      collapsed.push(entry);
      lastByWatch.set(watchKey, entry);
    }
  }
  $('#recordsBody').innerHTML = collapsed.map(r => `
    <tr>
      <td class="num">${esc(r.checked_at)}${r._count > 1 ? `<div class="muted" style="font-size:11px;">连续 ${r._count} 次无变化</div>` : ''}</td>
      <td>${r.watch_type === 'flight' ? '<span class="tag">机票</span>' : '<span class="tag good">酒店</span>'}</td>
      <td>${r.source==='ctrip'?'携程':'飞猪'} · ${esc(r.watch_name)}</td>
      <td class="num">${fmtPrice(r.price)}</td>
      <td class="wrap">${esc(r.matched_name || r.error_msg || '--')}</td>
      <td class="num">${r.seats_left !== null && r.seats_left !== undefined ? r.seats_left : '--'}</td>
      <td>${r.status === 'ok' ? '<span class="tag good">成功</span>' : `<span class="tag danger">${esc(r.status)}</span>`}</td>
      <td>${r.booking_url ? `<a href="${esc(r.booking_url)}" target="_blank" rel="noopener">预订</a>` : '--'}</td>
    </tr>
  `).join('');
}

function renderAlerts() {
  const rows = state.alerts;
  if (!rows.length) {
    $('#alertsBody').innerHTML = `<tr><td colspan="5" style="text-align:center;color:var(--muted);padding:24px;">尚未触发过低价 / 余票报警</td></tr>`;
    return;
  }
  $('#alertsBody').innerHTML = rows.map(a => `
    <tr>
      <td class="num">${esc(a.sent_at)}</td>
      <td><strong>${esc(a.title)}</strong></td>
      <td class="wrap">${esc(a.body).replace(/\n/g, '<br>')}</td>
      <td>${a.bark_status === 'ok' ? '<span class="tag good">已推送</span>' : `<span class="tag warn">${esc(a.bark_status)}</span>`}</td>
      <td>${a.booking_url ? `<a href="${esc(a.booking_url)}" target="_blank" rel="noopener">链接</a>` : '--'}</td>
    </tr>
  `).join('');
}

async function refreshAll() {
  try {
    const [ov, alerts] = await Promise.all([
      api('/api/overview'),
      api('/api/alerts'),
    ]);
    state.overview = ov;
    state.alerts = alerts.alerts || [];
    renderOverview();
    renderAlerts();
    await loadRecords();
  } catch (err) {
    showToast('刷新失败：' + err.message);
  }
}

async function loadRecords() {
  const typeVal = $('#filterType').value;
  const watchVal = $('#filterWatch').value;
  const qs = new URLSearchParams({ limit: '300' });
  if (watchVal) {
    const [t, id] = watchVal.split(':');
    qs.set('watch_type', t);
    qs.set('watch_id', id);
  } else if (typeVal) {
    qs.set('watch_type', typeVal);
  }
  const data = await api('/api/records?' + qs.toString());
  state.records = data.records || [];
  renderRecords();
}

// Modals
function openModal(id) { $('#' + id).classList.remove('hidden'); }
function closeModal(id) { if (id==='flightModal') flightPicker.cancel(); if (id==='ctripModal') ctripAccount.close(); $('#' + id).classList.add('hidden'); }

function openFlightModal(item = null) {
  const form = $('#flightForm');
  form.reset();
  $('#flightModalTitle').textContent = item ? '编辑机票监控' : '添加机票监控';
  form.id.value = item?.id || '';
  form.name.value = item?.name || '';
  form.origin.value = item?.origin || '长沙';
  form.destination.value = item?.destination || '巴厘岛';
  form.dep_date.value = item?.dep_date || '2027-04-10';
  form.back_date.value = item?.back_date ?? '2027-04-18';

  form.preferred_flight.value = item?.preferred_flight || '';
  form.preferred_back_flight.value = item?.preferred_back_flight || '';
  form.target_price.value = item?.target_price ?? 2200;
  form.low_seats_threshold.value = item?.low_seats_threshold ?? 3;
  form.enabled.checked = item ? Boolean(item.enabled) : true;
  flightPicker.init(item);
  openModal('flightModal');
}

window.openHotelModal = function openHotelModal(item = null) {
  const form = $('#hotelForm');
  form.reset();
  $('#hotelPreviewBox').classList.add('hidden');
  $('#hotelPreviewBox').innerHTML = '';
  $('#hotelModalTitle').textContent = item ? '编辑酒店监控' : '添加心仪酒店';
  form.id.value = item?.id || '';
  form.name.value = item?.name || '';
  form.dest_name.value = item?.dest_name || '巴厘岛';
  form.keywords.value = item?.keywords || '';
  form.area_tag.value = item?.area_tag || 'Canggu';
  form.check_in.value = item?.check_in || '2027-04-10';
  form.check_out.value = item?.check_out || '2027-04-12';
  form.target_price.value = item?.target_price ?? 600;
  form.enabled.checked = item ? Boolean(item.enabled) : true;
  openModal('hotelModal');
};

async function openSettingsModal() {
  const s = await api('/api/settings');
  const form = $('#settingsForm');
  form.bark_url.value = s.bark_url || '';
  form.bark_group.value = s.bark_group || 'TripPulse';
  form.bark_sound.value = s.bark_sound || 'bell';
  form.serpapi_api_key.value = s.serpapi_api_key || '';
  form.cron_schedule.value = s.cron_schedule || '*/30 * * * *';
  form.alert_cooldown_hours.value = s.alert_cooldown_hours || '6';
  form.notify_on_new_low.checked = s.notify_on_new_low === 'true';
  form.notify_on_target.checked = s.notify_on_target === 'true';
  form.notify_on_low_seats.checked = s.notify_on_low_seats === 'true';
  openModal('settingsModal');
  ctripAccount.summary();
}

// Event Listeners
document.addEventListener('click', async e => {
  const closeId = e.target.dataset?.close;
  if (closeId) return closeModal(closeId);

  if (e.target.dataset?.runType) {
    const btn = e.target;
    btn.disabled = true;
    btn.textContent = '查价中…';
    try {
      const run = await api('/api/run-now', {
        method: 'POST',
        body: JSON.stringify({ onlyType: btn.dataset.runType, onlyId: Number(btn.dataset.runId) }),
      });
      showToast(run.skipped ? run.message : run.results?.[0]?.error || '查价完成，已记录本次结果');
      await refreshAll();
    } catch (err) {
      showToast('查价失败：' + err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = '查一次';
    }
    return;
  }

  if (e.target.dataset?.copyCtrip) {
    const f = state.overview.flights.find(x => x.id === Number(e.target.dataset.copyCtrip));
    if (f) {
      openFlightModal();
      const form = $('#flightForm');
      for (const key of ['origin','destination','dep_date','back_date','target_price','low_seats_threshold']) {
        form.elements[key].value = f[key];
      }
      form.trip.value = f.combo_mode ? 'split' : f.back_date ? 'round' : 'single';
      form.trip.dispatchEvent(new Event('input'));
      form.target_price.dispatchEvent(new Event('input'));
      $('#btnPreviewFlight').click();
    }
    return;
  }
  if (e.target.dataset?.editFlight) {
    const f = state.overview.flights.find(x => x.id === Number(e.target.dataset.editFlight));
    if (f) openFlightModal(f);
    return;
  }

  const { delFlight, delHotel } = e.target.dataset || {};
  if (delFlight || delHotel) {
    const label = delFlight ? '机票' : '酒店';
    if (!confirm(`确定删除这个${label}监控项及其历史记录？`)) return;
    const resource = delFlight ? 'flights' : 'hotels';
    try {
      // HTTP/2 下空 DELETE 可能没有 Content-Length，导致 CrowdSec 拒绝请求。
      await api(`/api/${resource}/${delFlight || delHotel}`, { method: 'DELETE', body: '{}' });
      showToast('已删除');
      await refreshAll();
    } catch (err) {
      showToast('删除失败：' + err.message);
    }
    return;
  }

  if (e.target.dataset?.editHotel) {
    const h = state.overview.hotels.find(x => x.id === Number(e.target.dataset.editHotel));
    if (h) openHotelModal(h);
    return;
  }

  if (e.target.dataset?.preset) {
    const form = $('#hotelForm');
    const p = e.target.dataset.preset;
    if (p === 'canggu') {
      form.dest_name.value = '巴厘岛';
      form.area_tag.value = 'Canggu';
      form.check_in.value = '2027-04-10';
      form.check_out.value = '2027-04-12';
    } else if (p === 'uluwatu') {
      form.dest_name.value = '巴厘岛';
      form.area_tag.value = 'Uluwatu';
      form.check_in.value = '2027-04-12';
      form.check_out.value = '2027-04-14';
    } else if (p === 'gilit') {
      form.dest_name.value = '吉利群岛';
      form.area_tag.value = 'Gili T';
      form.check_in.value = '2027-04-14';
      form.check_out.value = '2027-04-17';
    }
    return;
  }

  if (e.target.dataset?.cron) {
    $('#settingsForm').cron_schedule.value = e.target.dataset.cron;
    return;
  }

  const tabBtn = e.target.closest('.tab');
  if (tabBtn) {
    $$('.tab').forEach(b => b.classList.remove('active'));
    tabBtn.classList.add('active');
    const tab = tabBtn.dataset.tab;
    $('#tabRecords').classList.toggle('hidden', tab !== 'records');
    $('#tabAlerts').classList.toggle('hidden', tab !== 'alerts');
    $('#recordFilters').classList.toggle('hidden', tab !== 'records');
  }
});

$('#btnRunAll').addEventListener('click', async () => {
  const btn = $('#btnRunAll');
  btn.disabled = true;
  btn.textContent = '查价中…';
  try {
    const res = await api('/api/run-now', { method: 'POST', body: '{}' });
    showToast(res.skipped ? res.message : `已完成 ${res.count} 项查价并记录`);
    await refreshAll();
  } catch (err) {
    showToast('查价失败：' + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = '⟳ 立即查价';
  }
});

$('#btnAddFlight').addEventListener('click', () => openFlightModal());
$('#btnAddHotel').addEventListener('click', () => openHotelModal());
$('#btnOpenSettings').addEventListener('click', () => openSettingsModal());
$('#filterType').addEventListener('change', () => { $('#filterWatch').value = ''; loadRecords(); });
$('#filterWatch').addEventListener('change', () => loadRecords());

$('#btnPreviewHotel').addEventListener('click', async () => {
  const form = $('#hotelForm');
  const box = $('#hotelPreviewBox');
  const btn = $('#btnPreviewHotel');
  btn.disabled = true;
  btn.textContent = '搜索中…';
  box.classList.remove('hidden');
  box.innerHTML = `<div class="muted" style="padding:8px;">正在实时查询飞猪房源…</div>`;
  try {
    const res = await api('/api/hotels/preview', {
      method: 'POST',
      body: JSON.stringify({
        dest_name: form.dest_name.value.trim(),
        keywords: form.name.value.trim() || form.area_tag.value.trim(),
        check_in: form.check_in.value,
        check_out: form.check_out.value,
      }),
    });
    if (!res.items?.length) {
      box.innerHTML = `<div class="muted" style="padding:8px;">没搜到匹配房源，试试换英文/中文关键词或调整目的地（巴厘岛 / 吉利群岛 / 龙目岛）。</div>`;
      return;
    }
    box.innerHTML = res.items.map((it, idx) => `
      <div class="preview-item" data-pick-idx="${idx}">
        <div>
          <strong>${esc(it.name)}</strong>
          <div class="muted">${esc(it.star || '')} ${esc(it.address || '')}</div>
        </div>
        <div class="num" style="color:var(--primary)">${it.price ? `¥${it.price}/晚` : esc(it.raw_price || '--')}</div>
      </div>
    `).join('');
    box.querySelectorAll('.preview-item').forEach(el => {
      el.addEventListener('click', () => {
        const picked = res.items[Number(el.dataset.pickIdx)];
        form.name.value = picked.name;
        form.keywords.value = picked.name;
        if (picked.price) {
          form.target_price.value = Math.max(100, Math.floor((picked.price * 0.9) / 10) * 10);
        }
        box.classList.add('hidden');
        showToast(`已填入「${picked.name}」，目标价默认设为当前价 9 折`);
      });
    });
  } catch (err) {
    box.innerHTML = `<div class="muted" style="padding:8px;color:var(--danger)">搜索失败：${esc(err.message)}</div>`;
  } finally {
    btn.disabled = false;
    btn.textContent = '🔍 试搜预览';
  }
});

$('#flightForm').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target;
  const fields = flightPicker.payload();
  if (!fields) return;
  const payload = {
    ...fields, name: f.name.value.trim() || fields.origin + (fields.back_date ? ' ↔ ' : ' → ') + fields.destination,
    target_price: Number(f.target_price.value) || 0,
    low_seats_threshold: Number(f.low_seats_threshold.value) || 0,
    enabled: f.enabled.checked,
  };
  try {
    f.querySelector('[type=submit]').disabled = true;
    if (f.id.value) {
      await api(`/api/flights/${f.id.value}`, { method: 'PUT', body: JSON.stringify(payload) });
    } else {
      await api('/api/flights', { method: 'POST', body: JSON.stringify(payload) });
    }
    closeModal('flightModal');
    showToast('机票监控已保存');
    if (!f.id.value && payload.enabled) pollFirstCheck();
    await refreshAll();
  } catch (err) {
    showToast('保存失败：' + err.message);
  } finally {
    f.querySelector('[type=submit]').disabled = false;
  }
});

async function pollFirstCheck() {
  for (let i=0; i<60; i++) {
    await new Promise(resolve => setTimeout(resolve,3000));
    await refreshAll();
    if (!state.overview?.monitor.running) break;
  }
}

$('#hotelForm').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target;
  const payload = {
    name: f.name.value,
    dest_name: f.dest_name.value,
    keywords: f.keywords.value || f.name.value,
    area_tag: f.area_tag.value,
    check_in: f.check_in.value,
    check_out: f.check_out.value,
    target_price: Number(f.target_price.value) || 0,
    enabled: f.enabled.checked,
  };
  try {
    let saved;
    if (f.id.value) {
      saved = await api(`/api/hotels/${f.id.value}`, { method: 'PUT', body: JSON.stringify(payload) });
    } else {
      saved = await api('/api/hotels', { method: 'POST', body: JSON.stringify(payload) });
    }
    closeModal('hotelModal');
    showToast('酒店已保存，正在抓取首次房价…');
    await refreshAll();
    // 新增酒店自动立即查一次
    if (!f.id.value && saved?.id) {
      await api('/api/run-now', { method: 'POST', body: JSON.stringify({ onlyType: 'hotel', onlyId: saved.id }) });
      showToast('首轮房价已抓取并入库');
      await refreshAll();
    }
  } catch (err) {
    showToast('保存失败：' + err.message);
  }
});

$('#settingsForm').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target;
  try {
    await api('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        bark_url: f.bark_url.value,
        bark_group: f.bark_group.value,
        bark_sound: f.bark_sound.value,
        serpapi_api_key: f.serpapi_api_key.value.trim(),
        cron_schedule: f.cron_schedule.value,
        alert_cooldown_hours: f.alert_cooldown_hours.value,
        notify_on_new_low: String(f.notify_on_new_low.checked),
        notify_on_target: String(f.notify_on_target.checked),
        notify_on_low_seats: String(f.notify_on_low_seats.checked),
      }),
    });
    closeModal('settingsModal');
    showToast('设置已保存并热生效');
    await refreshAll();
  } catch (err) {
    showToast('保存失败：' + err.message);
  }
});

$('#btnTestBark').addEventListener('click', async () => {
  const f = $('#settingsForm');
  const btn = $('#btnTestBark');
  btn.disabled = true;
  try {
    await api('/api/test-bark', {
      method: 'POST',
      body: JSON.stringify({
        bark_url: f.bark_url.value,
        bark_group: f.bark_group.value,
        bark_sound: f.bark_sound.value,
      }),
    });
    showToast('测试推送已发送，请检查手机 Bark 通知！');
  } catch (err) {
    showToast('测试失败：' + err.message, 4500);
  } finally {
    btn.disabled = false;
  }
});

refreshAll();
setInterval(refreshAll, 60_000);
