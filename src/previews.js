import { randomUUID } from 'node:crypto';

const previews = new Map();

export function getPreview(req, res) {
  res.set('Cache-Control', 'no-store');
  const id = req.params.id;
  const job = previews.get(id);
  const now = Date.now();
  if (!job || now >= job.expiresAt) {
    return res.status(404).json({ code: 'PREVIEW_EXPIRED', error: '预览已过期，请重新搜索' });
  }
  if (!job.result) return res.status(202).json({ pending: id, progress: job.progress });
  if (job.result.error) return res.status(502).json(job.result);
  if (!job.flight) return res.json(job.result);
  // 用剩余时长判断过期，不要求浏览器时钟和服务器同步。
  return res.json({ ...job.result, quotedAt: job.completedAt, remainingMs: job.expiresAt - now });
}

export function startPreview(res, run, { flight = false } = {}) {
  if (previews.size >= 64) return res.status(429).json({ error: '正在处理其他预览，请稍后再试' });
  const id = randomUUID();
  const job = { flight, expiresAt: Infinity };
  previews.set(id, job);
  // 只延长携程机票的结果缓存。排队和查价不占用保留时间，也不延长浏览器会话。
  const ttl = flight ? 15 * 60_000 : 90_000;
  Promise.resolve()
    .then(() => run(progress => { job.progress = progress; }))
    .catch(err => ({ error: err.message }))
    .then(result => {
      job.result = result;
      job.completedAt = Date.now();
      job.expiresAt = job.completedAt + ttl;
      setTimeout(() => previews.delete(id), ttl).unref();
    });
  return res.status(202).json({ pending: id });
}
