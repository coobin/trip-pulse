const CITY_TO_IATA = {
  长沙: 'CSX',
  巴厘岛: 'DPS',
  登巴萨: 'DPS',
  北京: 'PEK',
  上海: 'PVG',
  广州: 'CAN',
  深圳: 'SZX',
  成都: 'TFU',
  杭州: 'HGH',
  厦门: 'XMN',
  重庆: 'CKG',
  武汉: 'WUH',
  西安: 'XIY',
  昆明: 'KMG',
  南京: 'NKG',
  海口: 'HAK',
  三亚: 'SYX',
  青岛: 'TAO',
  天津: 'TSN',
  郑州: 'CGO',
  贵阳: 'KWE',
  福州: 'FOC',
  南宁: 'NNG',
  珠海: 'ZUH',
  沈阳: 'SHE',
  哈尔滨: 'HRB',
  大连: 'DLC',
  乌鲁木齐: 'URC',
  香港: 'HKG',
  澳门: 'MFM',
  台北: 'TPE',
  新加坡: 'SIN',
  吉隆坡: 'KUL',
  曼谷: 'BKK',
  普吉岛: 'HKT',
  清迈: 'CNX',
  东京: 'NRT',
  大阪: 'KIX',
  首尔: 'ICN',
  雅加达: 'CGK',
  马尼拉: 'MNL',
  胡志明市: 'SGN',
  河内: 'HAN',
  悉尼: 'SYD',
  墨尔本: 'MEL',
  伦敦: 'LHR',
  巴黎: 'CDG',
  法兰克福: 'FRA',
  纽约: 'JFK',
  洛杉矶: 'LAX',
  旧金山: 'SFO',
};

export function resolveIata(cityOrCode) {
  const raw = String(cityOrCode || '').trim();
  if (!raw) return '';
  if (/^[A-Za-z]{3}$/.test(raw)) return raw.toUpperCase();
  if (CITY_TO_IATA[raw]) return CITY_TO_IATA[raw];
  for (const [k, v] of Object.entries(CITY_TO_IATA)) {
    if (raw.includes(k)) return v;
  }
  return '';
}

function fmtTime(dt) {
  if (!dt) return '';
  return String(dt).slice(5, 16);
}

export async function searchGoogleFlights({ apiKey, departureToken, origin, destination, dep_date, back_date }) {
  const key = (apiKey || process.env.SERPAPI_API_KEY || '').trim();
  if (!key) {
    throw new Error('未配置 SerpApi Key，请在右上角「设置」中填写（serpapi.com 可免费申请）');
  }

  const depId = resolveIata(origin);
  const arrId = resolveIata(destination);
  if (!depId || !arrId) {
    throw new Error(
      `无法识别机场三字码（出发：${origin} -> ${depId || '未知'}，目的：${destination} -> ${arrId || '未知'}），可直接输入三字码如 CSX / DPS`
    );
  }

  const params = new URLSearchParams({
    engine: 'google_flights',
    departure_id: depId,
    arrival_id: arrId,
    outbound_date: dep_date,
    currency: 'CNY',
    hl: 'zh-cn',
    type: back_date ? '1' : '2',
    api_key: key,
  });
  if (back_date) {
    params.set('return_date', back_date);
    if (departureToken) params.set('departure_token', departureToken);
  }

  const res = await fetch(`https://serpapi.com/search.json?${params.toString()}`, {
    signal: AbortSignal.timeout(25000),
  });
  const data = await res.json();
  if (!res.ok || data.error) {
    throw new Error(data.error || `SerpApi HTTP ${res.status}`);
  }

  const rawList = [...(data.best_flights || []), ...(data.other_flights || [])];
  const searchUrl = data.search_metadata?.google_flights_url || '';

  const items = rawList
    .filter(it => typeof it.price === 'number')
    .map(it => {
      const flights = it.flights || [];
      const flightNos = flights
        .map(f => String(f.flight_number || '').replace(/\s+/g, '').toUpperCase())
        .filter(Boolean);
      const segments = flights.map(f => ({
        flightNo: `${f.airline || ''}${String(f.flight_number || '').replace(/\s+/g, '')}`,
        depTime: fmtTime(f.departure_airport?.time),
        arrTime: fmtTime(f.arrival_airport?.time),
        depCity: f.departure_airport?.id || f.departure_airport?.name || '',
        arrCity: f.arrival_airport?.id || f.arrival_airport?.name || '',
      }));
      const td = Number(it.total_duration || 0);
      const durStr = td ? `${Math.floor(td / 60)}h${td % 60}m` : '';
      return {
        price: it.price,
        flightNos,
        departureToken:it.departure_token || '',
        duration: durStr,
        type: it.type || (back_date ? '往返' : '单程'),
        journeysDetail: [
          {
            label: departureToken ? '返程（往返总价）' : back_date ? `去程（Google Flights 往返总价 ¥${it.price}）` : '去程（Google Flights）',
            segments,
          },
        ],
        jumpUrl: searchUrl,
      };
    });

  items.sort((a, b) => a.price - b.price);
  return {
    items: items.slice(0, 15),
    depId,
    arrId,
    searchUrl,
  };
}
