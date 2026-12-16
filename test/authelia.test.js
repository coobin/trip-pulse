import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import express from 'express';
import { authelia } from '../src/authelia.js';

const env = {
  AUTHELIA_AUTHZ_URL: 'http://auth.example/api/authz/auth-request',
  AUTHELIA_PORTAL_URL: 'https://auth.example',
  AUTHELIA_ORIGINS: 'https://trip.example,https://trip.example:8443',
  AUTHELIA_USERS: 'owner',
};
test('无配置允许本地使用，残缺配置或不安全入口拒绝启动', () => {
  assert.equal(authelia({}), null);
  for (const patch of [
    { AUTHELIA_AUTHZ_URL: '' },
    { AUTHELIA_ORIGINS: 'http://trip.example' },
    { AUTHELIA_USERS: ', ' },
    { AUTHELIA_PORTAL_URL: 'https://auth.example/user' },
  ]) {
    assert.throws(() => authelia({ ...env, ...patch }));
  }
});

test('Authelia 同时保护页面、静态文件、导出和写接口，拒绝未验证身份', async (t) => {
  const provider = express();
  let reply = 401,
    user;
  const requests = [];
  provider.use((req, res) => {
    requests.push(req.headers);
    if (user) res.set('Remote-User', user);
    res.sendStatus(reply);
  });
  const start = async (app) => {
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    return 'http://127.0.0.1:' + server.address().port;
  };
  const auth = await start(provider);
  const app = express();
  let hits = 0;
  const guard = authelia({ ...env, AUTHELIA_AUTHZ_URL: auth + '/api/authz/auth-request' });
  // 本地测试入口使用显式的模拟反代域名。
  app.use((req, res, next) => {
    req.headers.host = req.get('test-host');
    next();
  });
  app.use(guard);
  app.use((req, res) => {
    hits++;
    res.send('dashboard');
  });
  const url = await start(app);
  const get = (path, headers = {}, method = 'GET') =>
    fetch(url + path, {
      method,
      redirect: 'manual',
      headers: {
        'test-host': 'trip.example',
        'X-Forwarded-Proto': 'https',
        'Remote-User': 'owner',
        ...headers,
      },
    });
  const direct = await get('/', { 'test-host': '10.0.0.3:8787' });
  assert.equal(direct.headers.get('location'), 'https://trip.example/');
  const login = await get('/', { 'test-host': 'trip.example:8443' });
  assert.equal(login.status, 302);
  assert.equal(new URL(login.headers.get('location')).searchParams.get('rd'), 'https://trip.example:8443/');
  assert.match(login.headers.get('cache-control'), /no-store/);
  for (const path of [
    '/api/settings',
    '/api/overview',
    '/api/records.csv',
    '/api/ctrip/status',
    '/app.js',
    '/style.css',
  ]) {
    assert.equal((await get(path)).status, 401);
  }
  assert.equal(requests.length, 0);
  const session = {
    cookie: 'other=local; authelia_session=test',
    'X-Original-URL': 'https://other.example/',
    authorization: 'ignored',
  };
  assert.equal((await get('/api/settings', session)).status, 401);
  assert.equal((await get('/api/settings', { ...session, 'test-host': 'example.invalid' })).status, 401);
  assert.equal((await get('/api/settings', { ...session, 'X-Forwarded-Proto': 'http' })).status, 401);
  assert.equal(
    (await get('/api/settings', { cookie: 'authelia_session=1; authelia_session=2' })).status,
    401,
  );
  assert.equal(requests.length, 1);
  assert.equal(requests[0].cookie, 'authelia_session=test');
  assert.equal(requests[0]['x-original-url'], 'https://trip.example/api/settings');
  assert.equal(requests[0]['remote-user'], undefined);
  assert.equal(requests[0].authorization, undefined);
  for (const [code, who, expected] of [
    [403, 'owner', 403],
    [503, 'owner', 503],
    [302, 'owner', 503],
    [200, undefined, 403],
    [200, 'guest', 403],
  ]) {
    reply = code;
    user = who;
    assert.equal((await get('/', session)).status, expected);
  }
  user = 'owner';
  assert.equal(
    (await get('/api/ctrip/session', { ...session, origin: 'https://other.example' }, 'POST')).status,
    403,
  );
  assert.equal(hits, 0);
  assert.equal(await (await get('/', session)).text(), 'dashboard');
  const ok = await get(
    '/api/ctrip/session',
    { ...session, origin: 'https://trip.example:8443', 'test-host': 'trip.example:8443' },
    'POST',
  );
  assert.equal(ok.status, 200);
  assert.equal(requests.at(-1)['x-original-method'], 'POST');
  assert.equal(hits, 2);
  reply = 401;
  assert.equal((await get('/api/overview', session)).status, 401);
  assert.equal(hits, 2);
});
