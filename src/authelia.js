// 由应用直接向 Authelia 验证会话。不能信任直连客户端传来的 Remote-User 等身份头。
function origin(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.href !== url.origin + '/') throw Error('请配置正确的 HTTPS 入口');
  return url.origin;
}

export function authelia(env = process.env) {
  const fields = ['AUTHELIA_AUTHZ_URL', 'AUTHELIA_PORTAL_URL', 'AUTHELIA_ORIGINS', 'AUTHELIA_USERS'];
  if (fields.every((key) => !env[key])) return null;
  if (fields.some((key) => !env[key]?.trim())) throw Error('Authelia 配置不完整，拒绝启动');

  const endpoint = new URL(env.AUTHELIA_AUTHZ_URL);
  if (
    !['http:', 'https:'].includes(endpoint.protocol) ||
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash ||
    endpoint.pathname !== '/api/authz/auth-request'
  ) {
    throw Error('Authelia 授权地址无效');
  }
  const portal = origin(env.AUTHELIA_PORTAL_URL);
  const origins = env.AUTHELIA_ORIGINS.split(',').map(origin);
  const users = new Set(
    env.AUTHELIA_USERS.split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );
  if (!users.size || origins.includes(portal)) throw Error('Authelia 入口或允许名单无效');
  const cookieName = env.AUTHELIA_COOKIE_NAME || 'authelia_session';
  if (!/^[\w.-]+$/.test(cookieName)) throw Error('Authelia Cookie 名称无效');

  return async (req, res, next) => {
    res.set({
      'Cache-Control': 'private, no-store',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff',
    });
    const home = (req.method === 'GET' || req.method === 'HEAD') && ['/', '/index.html'].includes(req.path);
    const host = req.get('host')?.toLowerCase();
    const site = origins.find((o) => new URL(o).host === host);
    if (!site || req.get('X-Forwarded-Proto') !== 'https') {
      if (home) return res.redirect(302, origins[0] + '/');
      return res.status(401).json({ error: '请通过 HTTPS 看板访问', login: origins[0] + '/' });
    }
    if (!['GET', 'HEAD'].includes(req.method) && req.get('origin') !== site) {
      return res.status(403).json({ error: '请在同一看板内操作' });
    }

    const signIn = () => {
      const login = new URL(portal);
      login.searchParams.set('rd', site + '/');
      login.searchParams.set('rm', 'GET');
      if (home) return res.redirect(302, login.href);
      return res.status(401).json({ error: '请通过 Authelia 登录', login: login.href });
    };
    const cookies = (req.get('cookie') || '')
      .split(';')
      .map((c) => c.trim())
      .filter((c) => c.startsWith(cookieName + '=') && c.length > cookieName.length + 1);
    if (cookies.length !== 1) return signIn();

    let response;
    try {
      // 固定目标地址和域名，仅传认证 Cookie。真实请求的方法和路径用于执行 Authelia 策略。
      response = await fetch(endpoint, {
        redirect: 'manual',
        signal: AbortSignal.timeout(5000),
        headers: {
          Cookie: cookies[0],
          'X-Original-Method': req.method,
          'X-Original-URL': site + req.originalUrl,
          'X-Forwarded-Method': req.method,
          'X-Forwarded-Host': host,
          'X-Forwarded-Proto': 'https',
          'X-Forwarded-Uri': req.originalUrl,
          'X-Forwarded-For': req.socket.remoteAddress,
        },
      });
      await response.body?.cancel();
    } catch {
      return res.status(503).json({ error: '认证服务暂不可用，请稍后重试' });
    }
    if (response.status === 401) return signIn();
    if (
      response.status === 403 ||
      (response.status === 200 && !users.has(response.headers.get('remote-user')))
    ) {
      return res.status(403).json({ error: '当前账号无权访问 TripPulse' });
    }
    if (response.status !== 200) return res.status(503).json({ error: '认证服务响应异常，请稍后重试' });
    next();
  };
}
