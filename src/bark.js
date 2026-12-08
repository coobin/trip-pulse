export async function sendBark({ barkUrl, title, body, group, sound, url, level = 'active' }) {
  const cleanBase = (barkUrl || '').trim().replace(/\/+$/, '');
  if (!cleanBase) {
    return { status: 'skipped_no_bark', responseText: '未配置 BARK_URL' };
  }

  // 支持用户填 https://api.day.app/<KEY> 或直接填 https://api.day.app/<KEY>/
  // Bark 兼容 POST 到 https://<host>/push（需要 device_key）或 POST 到 https://<host>/<KEY>
  const payload = {
    title,
    body,
    group: group || 'TripPulse',
    sound: sound || 'bell',
    level,
    isArchive: 1,
  };
  if (url) payload.url = url;

  try {
    const res = await fetch(cleanBase, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(12000),
    });
    const text = await res.text();
    if (!res.ok) {
      return { status: 'error', responseText: `HTTP ${res.status}: ${text.slice(0, 200)}` };
    }
    return { status: 'ok', responseText: text.slice(0, 200) };
  } catch (err) {
    return { status: 'error', responseText: err.message };
  }
}
