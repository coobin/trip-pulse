const hotelPlatforms = { flyai: '飞猪', ctrip: '携程' };

function hotelLink(url, text) {
  return /^https?:\/\//i.test(url) ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${text} ↗</a>` : '';
}

function hotelDeadline(until) {
  return `${until.slice(0, 16).replace('T', ' ')} 前可免费取消（酒店当地时间 UTC${until.slice(19)}）`;
}

function hotelRateDetail(rate) {
  return [rate.room, rate.meal, rate.price_type, rate.seller].filter(Boolean).join(' · ');
}

function freeRate(source, free, target = 0) {
  if (!free || !(Date.parse(free.until) > Date.now())) {
    return '<div class="muted">暂无可确认免费取消期限的报价，不推送</div>';
  }
  return `<div class="free-rate">
    <div class="rate-line"><strong>${source === 'flyai' ? '已核实免费取消价' : '免费取消最低价'}</strong>
      ${target > 0 && free.price <= target ? '<span class="tag good">已达标</span>' : ''}
      <span class="rate-price num">${fmtPrice(free.price)}<small> / 晚</small></span>
    </div>
    <div>${esc(hotelRateDetail(free))}</div>
    <div class="deadline">${esc(free.until.slice(0, 16).replace('T', ' '))} 前可免费取消
      <span>酒店当地时间 UTC${esc(free.until.slice(19))}</span>
    </div>
  </div>`;
}

function roomDetails({ rooms, detail_note }) {
  const note = detail_note ? `<div class="muted">${esc(detail_note)}</div>` : '';
  if (!rooms?.length) return note;
  return note + `<details><summary>查看 ${rooms.length} 个房型的含税均价</summary>
    ${rooms.map(room => {
      const free = room.free_cancel;
      return `<div class="room-quote"><strong>${esc(room.room)}</strong>
        <div>起价 ${fmtPrice(room.price)}/晚 · ${esc(room.cancellation || '退改待核实')}</div>
        ${Date.parse(free?.until) > Date.now() ?
          `<div>免费取消 ${fmtPrice(free.price)}/晚 · ${esc([free.meal,free.seller].filter(Boolean).join(' · '))}</div>
          <div>${esc(hotelDeadline(free.until))}</div>` : '<div class="muted">暂无已核实的免费取消价</div>'}
      </div>`;
    }).join('')}
  </details>`;
}

function renderHotelCard(h) {
  const prices = h.channels.filter(c => c.stats.latest_status === 'ok' && c.stats.latest_price != null).map(c => c.stats.latest_price);
  const min = Math.min(...prices);
  const sameRun = h.channels.every(c => c.stats.latest_checked_at === h.channels[0].stats.latest_checked_at);
  const spread = sameRun && prices.length > 1 ? Math.max(...prices) - min : 0;
  const rows = h.channels.map(c => {
    const s = c.stats;
    const fresh = s.latest_status === 'ok' && s.latest_price != null;
    const lead = fresh && s.latest_price === min && spread > 0;
    const policy = s.extra.cancellation?.includes('免费取消') ? '' : s.extra.cancellation;
    const detail = [hotelRateDetail(s.extra), policy].filter(Boolean).join(' · ');
    const error = s.latest_error || (s.latest_status ? '暂无报价' : '等待首次查价');
    const link = c.ctrip_url || s.latest_booking_url;
    return `<div class="hotel-rate">
      <div class="rate-line">
        <strong>${hotelPlatforms[c.source]}</strong>
        ${lead ? `<span class="tag">起价低 ${fmtPrice(spread)}</span>` : ''}
        <span class="rate-price num"><small>${c.source === 'flyai' ? 'FlyAI 起价' : '最低价'} </small>${fresh ? fmtPrice(s.latest_price) : '—'}<small> / 晚</small></span>
      </div>
      <div class="muted">${esc(fresh ? s.latest_matched_name : c.hotel_name)} ${hotelLink(link, '查看房型')}</div>
      ${!fresh ? `<div class="rate-error">${esc(error)}${s.latest_price != null ? ' · 上次 ' + fmtPrice(s.latest_price) : ''}</div>` :
        detail ? `<div class="muted">${esc(detail)}</div>` : ''}
      ${fresh ? freeRate(c.source, s.extra.free_cancel, h.target_price) + roomDetails(s.extra) : ''}
      <div class="rate-line muted"><span>历史最低 ${fmtPrice(s.min_price)} · ${s.total_checks} 次</span>
        <span>${esc(s.latest_checked_at?.slice(5,16) || '')}</span></div>
      ${s.free?.series.length ? `<details><summary>免费取消价走势 · 历史最低 ${fmtPrice(s.free.min_price)}</summary>${renderSvgChart(s.free.series, h.target_price)}</details>` : ''}
      ${s.series.length ? `<details><summary>${hotelPlatforms[c.source]}最低价走势</summary>${renderSvgChart(s.series, 0)}</details>` : ''}
    </div>`;
  }).join('');
  return `<article class="card hotel-card ${h.enabled ? '' : 'paused'}">
    <div class="card-top">
      <div><h3 class="card-title">${esc(h.name)}</h3>
        <div class="card-meta">${esc([h.dest_name, h.area_tag].filter(Boolean).join(' · '))} · ${esc(h.check_in)} → ${esc(h.check_out)}</div></div>
      ${h.enabled ? '' : '<span class="tag warn">已暂停</span>'}
    </div>
    <div>${rows}</div>
    ${h.channels.length > 1 ? '<span class="muted">各平台起价的房型、早餐和税费可能不同。</span>' : ''}
    <div class="card-foot">
      <span class="muted">免费取消 · ${h.target_price > 0 ? '目标 ' + fmtPrice(h.target_price) + ' / 晚' : '仅新低'}</span>
      <div class="card-actions">
        <button class="btn btn-sm btn-ghost" data-run-type="hotel" data-run-id="${h.id}">查一次</button>
        <button class="btn btn-sm btn-ghost" data-edit-hotel="${h.id}">编辑</button>
        <button class="btn btn-sm btn-danger" data-del-hotel="${h.id}">删</button>
      </div>
    </div>
  </article>`;
}

const hotelPicker = (() => {
  const sources = Object.keys(hotelPlatforms);
  const form = () => $('#hotelForm');
  const selected = () => sources.filter(s => form().elements[s].checked);
  let generation = 0;
  let rows = {};

  function draw() {
    const active = selected();
    $('#hotelPreviewBox').innerHTML = active.map(source => {
      const row = rows[source] || {};
      const current = row.picked;
      const items = current ? [current] : row.items || [];
      return `<section class="hotel-options">
        <div class="rate-line"><strong>${hotelPlatforms[source]}</strong>
          <span class="muted">${current ? '已选' : row.busy ? '正在搜索…' : row.items ? '请选择酒店' : '待试搜'}</span>
          ${current ? `<button type="button" class="text-btn" data-repick="${source}">重选</button>` : ''}
        </div>
        ${row.error ? `<div class="rate-error">${esc(row.error)}</div>` : ''}
        ${items.map((it, i) => `<div class="hotel-option${current ? ' selected' : ''}">
          <div><strong>${esc(it.name)}</strong> ${hotelLink(it.detailUrl, '核对')}
            <div class="muted">${esc(it.address || '')}</div></div>
          <span class="num">${it.price ? '最低 ' + fmtPrice(it.price) + '/晚' : row.quoting ? '查价中…' :
            !current && source === 'ctrip' ? '选后查价' : '暂无报价'}</span>
          ${current ? '' : `<button type="button" class="btn btn-sm btn-outline" data-source="${source}" data-pick="${i}">选这家</button>`}
        </div>`).join('')}
        ${row.quoting ? '<div class="muted">正在核对房型和免费取消时间…</div>' : ''}
        ${current?.price && !row.quoting ? freeRate(source, current.free_cancel) + roomDetails(current) : ''}
      </section>`;
    }).join('') || '<div class="rate-error">请至少选择一个平台</div>';
  }

  function reset(item) {
    generation++;
    rows = {};
    for (const s of sources) {
      const c = item?.channels.find(it => it.source === s);
      form().elements[s].checked = !item || Boolean(c);
      if (c) rows[s] = { picked: { hotel_id: c.hotel_id, name: c.hotel_name,
        price: c.stats.latest_status === 'ok' ? c.stats.latest_price : null,
        free_cancel: c.stats.extra.free_cancel, rooms: c.stats.extra.rooms, detail_note: c.stats.extra.detail_note,
        detailUrl: c.ctrip_url || c.stats.latest_booking_url } };
    }
    draw();
  }

  function invalidate() {
    generation++;
    rows = {};
    draw();
  }

  async function preview(source, row, hotel_id) {
    const f = form();
    const version = generation;
    const live = () => generation === version && rows[source] === row;
    const body = {
      source, hotel_id, async: true, dest_name: f.dest_name.value.trim(),
      keywords: f.keywords.value.trim() || f.name.value.trim() || f.area_tag.value.trim(),
      check_in: f.check_in.value, check_out: f.check_out.value,
    };
    try {
      let data = await api('/api/hotels/preview', { method: 'POST', body: JSON.stringify(body) });
      while (data.pending && live()) {
        await new Promise(resolve => setTimeout(resolve, 1300));
        if (!live()) return;
        data = await api('/api/hotels/preview/' + data.pending);
      }
      if (!live()) return;
      if (hotel_id) {
        if (source === 'ctrip') row.picked.price = data.quote.price;
        if (data.quote.booking_url) row.picked.detailUrl = data.quote.booking_url;
        row.picked.rooms = data.quote.extra_info?.rooms;
        row.picked.detail_note = data.quote.extra_info?.detail_note;
        row.picked.free_cancel = data.quote.extra_info?.free_cancel;
        if (data.quote.matched_name) row.picked.name = data.quote.matched_name;
        row.error = data.quote.error_msg;
      } else {
        row.items = data.items;
        if (!row.items.length) row.error = '没有匹配的酒店，请换中文或英文名试搜。';
      }
    } catch (err) {
      row.error = err.message;
    } finally {
      if (live()) {
        row.quoting = row.busy = false;
        draw();
      }
    }
  }

  function search(source) {
    const row = rows[source] = { busy: true };
    draw();
    preview(source, row);
  }

  function click(e) {
    const { repick, source, pick } = e.target.dataset;
    if (repick) {
      const row = rows[repick];
      if (!row.items) return search(repick);
      rows[repick] = { items: row.items };
      return draw();
    }
    if (pick == null) return;
    const row = rows[source];
    row.picked = { ...row.items[Number(pick)] };
    if (!form().name.value.trim()) form().name.value = row.picked.name;
    if (source === 'ctrip' || /^[1-9]\d{0,15}$/.test(row.picked.hotel_id)) {
      row.quoting = true;
      preview(source, row, row.picked.hotel_id);
    }
    draw();
  }

  function payload() {
    const active = selected();
    if (!active.length) throw Error('请至少选择一个监控平台');
    return active.map(source => {
      const picked = rows[source]?.picked;
      if ((!picked || !picked.hotel_id) && (source === 'ctrip' || active.length > 1)) {
        throw Error('请先试搜并选定有酒店编号的' + hotelPlatforms[source] + '房源');
      }
      return { source, hotel_id: picked?.hotel_id || '', hotel_name: picked?.name || form().name.value };
    });
  }

  return {
    reset, invalidate, click, payload, draw,
    cancel() { generation++; },
    searchAll() {
      const f = form();
      if (!f.dest_name.reportValidity() || !f.check_in.reportValidity() || !f.check_out.reportValidity()) return;
      if (f.check_in.value >= f.check_out.value) return showToast('离店日期须晚于入住日期');
      const targets = selected().filter(s => !rows[s]?.picked && !rows[s]?.busy);
      if (!targets.length) return showToast(selected().length ? '如需重新搜索，请点对应平台的「重选」' : '请选择平台');
      targets.forEach(search);
    },
  };
})();
