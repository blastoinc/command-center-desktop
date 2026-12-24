'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {createApiClient} = require('../src/api-client');
const {bridge} = require('../src/main');
const contract = require('../contracts/api-v1.json');

const origin = 'https://worker.example';
const session = randomUUID();

test('remote bridge sends v1 JSON from the main process with the selected locale', async () => {
  const calls = [];
  const {request} = createApiClient({origin, session, fetchImpl: async (url, options) => {
    calls.push({url: url.href, ...options});
    return Response.json({attention: []});
  }});
  const handle = bridge({request});
  const settings = await handle('settings', 'es');
  assert.deepEqual(settings.roles, []);
  assert.ok(!JSON.stringify(settings).includes(session));
  assert.deepEqual(await handle('GET', '/home'), {attention: []});
  await handle('POST', '/attention/rule-limit.store_4/resolve', {action: 'resolve'});
  await handle('PATCH', '/standards/limit', {name: 'Limit'});
  await handle('PUT', '/profile/theme', {theme_preference: 'dark'});
  assert.deepEqual(calls.map(({url, method, body}) => [url, method, body]), [
    [origin + '/api/home', 'GET', undefined],
    [origin + '/api/attention/rule-limit.store_4/resolve', 'POST', '{"action":"resolve"}'],
    [origin + '/api/standards/limit', 'PATCH', '{"name":"Limit"}'],
    [origin + '/api/profile/theme', 'PUT', '{"theme_preference":"dark"}']
  ]);
  for (const call of calls) {
    assert.equal(call.redirect, 'error');
    assert.deepEqual(call.headers, {
      Authorization: 'Bearer ' + session,
      'X-Surface': 'desktop',
      'Accept-Language': 'es',
      'Content-Type': 'application/json'
    });
  }
});

test('all declared JSON routes accept their method and concrete IDs', async () => {
  const {request} = createApiClient({origin, session, fetchImpl: async url => Response.json(url.pathname)});
  for (const route of contract.routes) {
    const [method, path] = route.replace(/:\w+/g, 'demo-1').split(' ');
    if (path === contract.sse.path) continue;
    assert.equal(await request(method, path.slice('/api'.length)), path);
  }
});

test('SSE stays in main and only signals refresh for nonempty chunks', async () => {
  const calls = [];
  const api = createApiClient({origin, session, fetchImpl: async (url, options) => {
    assert.equal(url.href, origin + '/api/sync/stream');
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'error');
    assert.deepEqual(options.headers, {
      Authorization: 'Bearer ' + session,
      'X-Surface': 'desktop',
      'Accept-Language': 'en',
      Accept: 'text/event-stream'
    });
    return {ok: true, body: ['data: {}\n\n', '', 'data: {}\n\n']};
  }});
  await api.stream('en', (...args) => calls.push(args));
  assert.deepEqual(calls, [[], []]);
});

test('invalid origins, missing sessions and invalid renderer routes never reach fetch', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls++; };
  for (const options of [{origin: 'http://worker.example', session}, {session}, {origin}]) {
    const api = createApiClient({...options, fetchImpl});
    await assert.rejects(api.request('GET', '/home'));
    await assert.rejects(api.stream('en', () => {}));
  }
  const {request} = createApiClient({origin, session, fetchImpl});
  for (const route of ['/sync/stream', '//external', '/unknown', '/home?query', '/home#fragment']) {
    await assert.rejects(request('GET', route));
  }
  await assert.rejects(request('PATCH', '/standards/..'));
  await assert.rejects(request('POST', '/home'));
  assert.equal(calls, 0);
});

test('HTTP failures and transport errors cannot forward credentials through IPC', async () => {
  for (const fetchImpl of [
    async () => Response.json({error: session}, {status: 403}),
    async () => { throw Error('Invalid authorization header ' + session); }
  ]) {
    const handle = bridge(createApiClient({origin, session, fetchImpl}));
    await assert.rejects(handle('GET', '/home'), {message: 'Worker request failed'});
  }
});
