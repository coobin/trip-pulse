export function validateStay({ check_in, check_out }) {
  const valid = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().startsWith(value);
  if (!valid(check_in) || !valid(check_out) || check_in >= check_out) {
    throw Error('请填写有效日期，离店日期须晚于入住日期');
  }
}

export function normalizeHotel(data) {
  validateStay(data);
  const name = String(data.name ?? '').trim();
  const target_price = Number(data.target_price ?? 0);
  if (!name || !Number.isFinite(target_price) || target_price < 0) throw Error('请填写酒店名称及有效目标价');
  const channels = data.channels ?? [{ source: 'flyai' }];
  if (!Array.isArray(channels) || !channels.length || channels.length > 2) throw Error('请选择监控平台');
  const seen = new Set();
  return {
    name, check_in: data.check_in, check_out: data.check_out, target_price,
    dest_name: String(data.dest_name || '巴厘岛').trim(),
    area_tag: String(data.area_tag ?? '').trim(),
    keywords: String(data.keywords ?? '').trim() || name,
    enabled: data.enabled === undefined || Boolean(data.enabled),
    channels: channels.map(c => {
      const source = c?.source;
      if (!['flyai', 'ctrip'].includes(source) || seen.has(source)) throw Error('监控平台无效或重复');
      seen.add(source);
      const hotel_id = String(c.hotel_id ?? '').trim();
      if (source === 'ctrip' && !/^[1-9]\d{0,14}$/.test(hotel_id)) throw Error('请先选定携程酒店');
      if (source === 'flyai' && !hotel_id && channels.length > 1) throw Error('双平台监控请先选定飞猪酒店');
      if (source === 'flyai' && !/^[\w-]{0,80}$/.test(hotel_id)) throw Error('飞猪酒店编号无效');
      return { source, hotel_id, hotel_name: hotel_id ? String(c.hotel_name || name).trim() : name };
    }),
  };
}
