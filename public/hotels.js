const hotelPlatforms = { flyai: '飞猪', ctrip: '携程' };

function hotelLink(url, text) {
  return /^https?:\/\//i.test(url) ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${text} ↗</a>` : '';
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
    const detail = [s.extra.room, s.extra.meal, s.extra.price_type].filter(Boolean).join(' · ');
    const error = s.latest_error || (s.latest_status ? '暂无报价' : '等待首次查价');
    const link = c.ctrip_url || s.latest_booking_url;
    return `<div class="hotel-rate${lead ? ' lower' : ''}">
      <div class="rate-line">
        <strong>${hotelPlatforms[c.source]}</strong>
        ${lead ? `<span class="tag good">低 ${fmtPrice(spread)}</span>` : ''}
        ${fresh && h.target_price > 0 && s.latest_price <= h.target_price ? '<span class="tag good">已达标</span>' : ''}
        <span class="rate-price num">${fresh ? fmtPrice(s.latest_price) : '—'}<small> / 晚</small></span>
      </div>
      <div class="muted">${esc(fresh ? s.latest_matched_name : c.hotel_name)} ${hotelLink(link, '查看房型')}</div>
      ${!fresh ? `<div class="rate-error">${esc(error)}${s.latest_price != null ? ' · 上次 ' + fmtPrice(s.latest_price) : ''}</div>` :
        detail ? `<div class="muted">${esc(detail)}</div>` : ''}
      <div class="rate-line muted"><span>历史最低 ${fmtPrice(s.min_price)} · ${s.total_checks} 次</span>
        <span>${esc(s.latest_checked_at?.slice(5,16) || '')}</span></div>
      ${s.series.length ? `<details><summary>${hotelPlatforms[c.source]}价格走势</summary>${renderSvgChart(s.series, h.target_price)}</details>` : ''}
    </div>`;
  }).join('');
  return `<article class="card hotel-card ${h.enabled ? '' : 'paused'}">
    <div class="card-top">
      <div><h3 class="card-title">${esc(h.name)}</h3>
        <div class="card-meta">${esc([h.dest_name, h.area_tag].filter(Boolean).join(' · '))} · ${esc(h.check_in)} → ${esc(h.check_out)}</div></div>
      ${h.enabled ? '' : '<span class="tag warn">已暂停</span>'}
    </div>
    <div>${rows}</div>
    ${h.channels.length > 1 ? '<span class="muted">各平台展示起价，房型、早餐和税费可能不同。</span>' : ''}
    <div class="card-foot">
      <span class="muted">${h.target_price > 0 ? '目标 ' + fmtPrice(h.target_price) + ' / 晚' : '仅新低'}</span>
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
          <span class="num">${it.price ? fmtPrice(it.price) + '/晚' : row.quoting ? '查价中…' :
            !current && source === 'ctrip' ? '选后查价' : '暂无报价'}</span>
          ${current ? '' : `<button type="button" class="btn btn-sm btn-outline" data-source="${source}" data-pick="${i}">选这家</button>`}
        </div>`).join('')}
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
        row.picked.price = data.quote.price;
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
    row.picked = row.items[Number(pick)];
    if (!form().name.value.trim()) form().name.value = row.picked.name;
    if (source === 'ctrip') {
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
