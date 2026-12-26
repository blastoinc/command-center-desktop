'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {createCoreSso, coreIssuer, validateDiscovery, pkce, endSessionUrl} = require('../src/core-sso');
const {createApiClient} = require('../src/api-client');
const {bridge} = require('../src/main');

const core = 'https://core.example', worker = 'https://worker.example';
const client = 'command-center-desktop';
const metadata = {
  issuer: core, authorization_endpoint: core + '/authorize', token_endpoint: core + '/token',
  end_session_endpoint: core + '/logout', userinfo_endpoint: core + '/userinfo',
  jwks_uri: core + '/.well-known/jwks.json', code_challenge_methods_supported: ['S256']
};
const jwt = claims => ['e30', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'signature'].join('.');

// A Core whose browser approves at once. Options replace single steps of the flow.
function fixture(options = {}) {
  const state = {time: Date.now(), calls: [], opened: [], changes: [], tokens: 0, replies: []};
  const {callback = q => ({code: 'code', state: q.state}), claims = {}, ...rest} = options;
  let nonce;
  const sso = createCoreSso({
    now: () => state.time,
    onChange: signedIn => state.changes.push(signedIn),
    fetchImpl: async (url, init) => {
      state.calls.push({url: String(url), ...init, body: init.body && Object.fromEntries(init.body)});
      const {pathname} = new URL(url);
      if (pathname === '/logout') return state.logout?.() ?? new Response(null, {status: 302, headers: {location: core}});
      if (pathname !== '/token') return Response.json(metadata);
      if (state.replies.length) return state.replies.shift()();
      const n = ++state.tokens;
      return Response.json({
        access_token: 'access-' + n, refresh_token: 'refresh-' + n, token_type: 'Bearer', expires_in: 300,
        id_token: jwt({iss: core, aud: client, azp: client, sub: 'sam', exp: state.time / 1000 + 300,
          ...(init.body.get('grant_type') === 'authorization_code' && {nonce}), ...claims})
      });
    },
    openExternal: async href => {
      if (state.noBrowser) throw Error('no browser');
      const url = new URL(href);
      state.opened.push(url);
      if (url.pathname !== '/authorize') return;
      const query = Object.fromEntries(url.searchParams);
      nonce = query.nonce;
      const reply = await callback(query);
      if (reply) state.page = await fetch(query.redirect_uri + '?' + new URLSearchParams(reply));
    },
    ...rest
  });
  return {sso, state};
}

test('discovery accepts only HTTPS issuers and endpoints on one origin', () => {
  assert.equal(coreIssuer(core + '/'), core);
  assert.equal(coreIssuer(core + '/oidc/'), core + '/oidc');
  for (const value of [undefined, '', 'core.example', 'http://core.example', 'https://user:pass@core.example',
    core + '/?q=1', core + '/#x']) assert.throws(() => coreIssuer(value), {code: 'invalid_core'});
  assert.equal(coreIssuer('http://127.0.0.1:8443'), 'http://127.0.0.1:8443');
  assert.equal(coreIssuer('http://localhost'), 'http://localhost');
  assert.equal(validateDiscovery(metadata, core), metadata);
  for (const change of [
    {issuer: 'http://core.example'}, {issuer: 'https://other.example'}, {token_endpoint: undefined},
    {token_endpoint: 'http://core.example/token'}, {authorization_endpoint: 'https://other.example/authorize'},
    {end_session_endpoint: 'https://other.example/logout'}, {jwks_uri: 'https://other.example/jwks'},
    {code_challenge_methods_supported: ['plain']}
  ]) assert.throws(() => validateDiscovery({...metadata, ...change}, core), {code: 'invalid_core'}, JSON.stringify(change));
});

test('failed discovery never opens the browser', async () => {
  for (const fetchImpl of [
    async (url, {redirect}) => { assert.equal(redirect, 'error'); throw TypeError('redirected'); },
    async () => Response.json({...metadata, issuer: 'https://other.example'}),
    async () => new Response('<html>')
  ]) {
    const {sso, state} = fixture({fetchImpl});
    assert.deepEqual(await sso.signIn(core, ''), {ok: false, code: 'invalid_core'});
    assert.deepEqual(state.opened, []);
    assert.equal(sso.active, false);
  }
});

test('PKCE matches the RFC 7636 S256 example', () => {
  assert.equal(pkce('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk').challenge,
    'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  assert.match(pkce().verifier, /^[\w-]{43}$/);
});

test('sign-in exchanges the loopback code with PKCE', async () => {
  const {sso, state} = fixture();
  assert.deepEqual(await sso.signIn(core + '/', 'Return to the app'), {ok: true});
  const query = Object.fromEntries(state.opened[0].searchParams);
  assert.match(query.redirect_uri, /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
  assert.deepEqual({...query, redirect_uri: '', state: '', nonce: '', code_challenge: ''}, {
    response_type: 'code', client_id: client, scope: 'openid profile email', code_challenge_method: 'S256',
    surface: 'desktop', redirect_uri: '', state: '', nonce: '', code_challenge: ''
  });
  assert.equal(state.calls[0].url, core + '/.well-known/openid-configuration');
  const {body, redirect, method} = state.calls[1];
  assert.deepEqual([method, redirect], ['POST', 'error']);
  assert.deepEqual({...body, code_verifier: ''}, {grant_type: 'authorization_code', code: 'code', client_id: client,
    redirect_uri: query.redirect_uri, code_verifier: ''});
  assert.equal(pkce(body.code_verifier).challenge, query.code_challenge);
  assert.equal(await state.page.text(), 'Return to the app');
  assert.deepEqual(state.changes, [true]);
  assert.deepEqual(await sso.credentials(), {origin: core, token: 'access-1'});
  await assert.rejects(fetch(query.redirect_uri));
});

test('the callback ignores other paths, methods and states', async () => {
  const statuses = [];
  const {sso} = fixture({callback: async query => {
    const good = '?' + new URLSearchParams({code: 'code', state: query.state});
    for (const [path, method] of [['/', 'GET'], ['/callback' + good, 'GET'], ['/auth/callback' + good, 'POST'],
      ['/auth/callback', 'GET'], ['/auth/callback?code=x&state=wrong', 'GET'],
      ['/auth/callback?error=access_denied', 'GET'], ['/auth/callback?state=' + query.state, 'GET']]) {
      statuses.push((await fetch(new URL(query.redirect_uri).origin + path, {method})).status);
    }
    return {code: 'code', state: query.state};
  }});
  assert.deepEqual(await sso.signIn(core, ''), {ok: true});
  assert.deepEqual(statuses, [404, 404, 404, 400, 400, 400, 400]);
});

test('denied, cancelled, expired and unopened attempts report a code', async () => {
  const run = async options => {
    const {sso, state} = fixture(options);
    const result = await sso.signIn(core, '');
    assert.equal(sso.signedIn, false);
    assert.deepEqual(state.changes, []);
    return result.code;
  };
  assert.equal(await run({callback: ({state}) => ({error: 'access_denied', state})}), 'cancelled');
  assert.equal(await run({callback: ({state}) => ({error: 'server_error', state})}), 'failed');
  assert.equal(await run({callback: () => {}, timeout: 50}), 'timeout');
  assert.equal(await run({openExternal: async () => { throw Error('no browser'); }}), 'failed');
  const {sso} = fixture({callback: () => sso.cancel()});
  assert.deepEqual(await sso.signIn(core, ''), {ok: false, code: 'cancelled'});
});

test('sign-in rejects ID tokens for another issuer, client or attempt', async () => {
  for (const claims of [{iss: 'https://other.example'}, {aud: 'other'}, {azp: 'other'}, {nonce: 'other'}, {exp: 1}, {sub: ''}]) {
    const {sso} = fixture({claims});
    assert.deepEqual(await sso.signIn(core, ''), {ok: false, code: 'failed'}, JSON.stringify(claims));
    assert.equal(await sso.credentials(), null);
  }
});

test('concurrent requests share one refresh and rotate the token', async () => {
  const {sso, state} = fixture();
  await sso.signIn(core, '');
  state.time += 250000;
  const tokens = await Promise.all([sso.credentials(), sso.credentials()]);
  assert.deepEqual(tokens.map(({token}) => token), ['access-2', 'access-2']);
  assert.deepEqual(state.calls.at(-1).body, {grant_type: 'refresh_token', refresh_token: 'refresh-1', client_id: client});
  assert.equal(state.tokens, 2);
  state.time += 250000;
  await sso.credentials();
  assert.equal(state.calls.at(-1).body.refresh_token, 'refresh-2');
});

test('refresh survives an outage and signs out when Core ends the grant', async () => {
  const {sso, state} = fixture();
  await sso.signIn(core, '');
  const outage = () => Response.json({}, {status: 503});
  state.replies = [outage, outage];
  state.time += 250000;
  assert.equal((await sso.credentials()).token, 'access-1');
  state.time += 60000;
  await assert.rejects(sso.credentials());
  assert.equal(sso.signedIn, true);
  state.replies = [() => Response.json({error: 'invalid_grant'}, {status: 400})];
  assert.equal(await sso.credentials(), null);
  assert.deepEqual([sso.signedIn, sso.active, state.changes], [false, true, [true, false]]);
});

test('sign-out ends the Core session with the ID token hint and clears the tokens', async () => {
  assert.equal(endSessionUrl(metadata, client), core + '/logout?client_id=' + client);
  assert.equal(endSessionUrl(metadata, client, 'a.b.c'), core + '/logout?client_id=' + client + '&id_token_hint=a.b.c');
  const {sso, state} = fixture();
  await sso.signIn(core, '');
  assert.deepEqual(await sso.signOut(), {ok: true});
  const {url, redirect} = state.calls.at(-1);
  assert.equal(redirect, 'manual');
  assert.match(new URL(url).searchParams.get('id_token_hint'), /^e30\./);
  assert.equal(state.opened.at(-1).href, core + '/logout?client_id=' + client);
  assert.equal(await sso.credentials(), null);
  assert.deepEqual(state.changes, [true, false]);
});

test('sign-out reports when neither Core nor the browser confirms it', async () => {
  const {sso, state} = fixture();
  await sso.signIn(core, '');
  state.logout = () => { throw TypeError('offline'); };
  state.noBrowser = true;
  assert.deepEqual(await sso.signOut(), {ok: false, code: 'sign_out'});
  assert.equal(sso.signedIn, false);
});

test('the Core token replaces launch sessions and stays out of IPC', async () => {
  const session = randomUUID(), calls = [];
  const {sso} = fixture();
  const api = createApiClient({origin: worker, session, sso, fetchImpl: async (url, {headers}) => {
    calls.push([url.href, headers.Authorization]);
    return Response.json({attention: []});
  }});
  const handle = bridge({...api, sso});
  await handle('GET', '/home');
  assert.equal(calls.at(-1)[1], 'Bearer ' + session);
  assert.deepEqual(await handle('sso', 'signIn', {coreUrl: core}), {ok: true});
  await handle('GET', '/home');
  assert.deepEqual(calls.at(-1), [worker + '/api/home', 'Bearer access-1']);
  assert.equal(api.configured, true);
  assert.deepEqual(await handle('sso', 'signOut'), {ok: true});
  const {length} = calls;
  await assert.rejects(handle('GET', '/home'), {message: 'Worker request failed'});
  assert.equal(calls.length, length);
  assert.equal(api.configured, false);
  await assert.rejects(handle('sso', 'credentials'));
});

test('after Core sign-in, Worker calls use the Core token and stay on the Worker origin', async () => {
  const calls = [];
  const {sso} = fixture();
  const api = createApiClient({origin: worker, sso,
    fetchImpl: async (url, {headers}) => { calls.push([url.origin, headers.Authorization]); return Response.json({}); }});
  await sso.signIn(core, '');
  await api.request('GET', '/home');
  assert.deepEqual(calls, [[new URL(worker).origin, 'Bearer access-1']]);
});

test('the Worker announces Core sign-in without receiving credentials', async () => {
  const calls = [];
  const {sso} = fixture();
  const api = createApiClient({origin: worker, session: randomUUID(), sso, fetchImpl: async (url, {headers, redirect}) => {
    assert.equal(headers.Authorization, undefined);
    calls.push([url.pathname, redirect]);
    if (url.pathname === '/api/auth/session') return Response.json({sso_enabled: true});
    if (url.pathname === '/api/auth/sso/login')
      return new Response(null, {status: 302, headers: {location: core + '/authorize?client_id=command-center'}});
    return Response.json({}, {status: 401});
  }});
  const handle = bridge({...api, sso, coreUrl: 'https://fallback.example'});
  const expected = {available: true, signedIn: false, coreUrl: core + '/'};
  assert.deepEqual(await handle('sso', 'status'), expected);
  assert.deepEqual(await handle('sso', 'status'), expected);
  assert.deepEqual(calls, [['/api/auth/sso/status', 'error'], ['/api/auth/status', 'error'],
    ['/api/auth/session', 'error'], ['/api/auth/sso/login', 'manual']]);
});

test('cancel during Worker discovery does not start browser or QR sign-in', async () => {
  let release;
  const started = [];
  const handle = bridge({
    request: async () => ({}),
    sso: {
      signedIn: false,
      signIn: async () => { started.push('signIn'); return {ok: true}; },
      cancel() { started.push('cancel'); }
    },
    connect: () => new Promise(resolve => { release = () => resolve({ok: true, coreUrl: core}); }),
    qr: {start: async () => { started.push('qr'); return {ok: true}; }, cancel() { started.push('qrCancel'); }}
  });
  const untilConnect = async () => { for (let i = 0; i < 50 && !release; i++) await new Promise(resolve => setImmediate(resolve)); };
  const browser = handle('sso', 'signIn', {baseUrl: 'command.example'});
  await untilConnect();
  await handle('sso', 'cancel');
  release();
  assert.deepEqual(await browser, {ok: false, code: 'cancelled'});
  release = undefined;
  const qr = handle('sso', 'qrStart', {baseUrl: 'command.example'});
  await untilConnect();
  await handle('sso', 'qrCancel');
  release();
  assert.deepEqual(await qr, {ok: false, code: 'cancelled'});
  // A browser sign-in drops an open QR code first. Neither sign-in starts after its cancel.
  assert.deepEqual(started, ['qrCancel', 'cancel', 'qrCancel', 'cancel', 'qrCancel']);
});

test('starting a QR code ends a browser sign-in that is still open', async () => {
  let end;
  const handle = bridge({
    request: async () => ({}),
    sso: {
      signedIn: false,
      signIn: () => new Promise(resolve => { end = () => resolve({ok: false, code: 'cancelled'}); }),
      cancel() { end?.(); }
    },
    connect: async () => ({ok: true, coreUrl: core}),
    qr: {start: async () => ({ok: true}), cancel() {}}
  });
  const browser = handle('sso', 'signIn', {baseUrl: 'command.example'});
  for (let i = 0; i < 50 && !end; i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal((await handle('sso', 'qrStart', {baseUrl: 'command.example'})).ok, true);
  assert.deepEqual(await browser, {ok: false, code: 'cancelled'});
});

test('an invalid Blasto URL is rejected before browser sign-in', async () => {
  const started = [];
  const handle = bridge({
    request: async () => ({}),
    sso: {
      signedIn: true,
      signIn: async () => { started.push('signIn'); return {ok: true}; },
      cancel() {}
    },
    connect: async () => { started.push('connect'); return {ok: true, coreUrl: core}; }
  });
  assert.deepEqual(await handle('sso', 'signIn', {baseUrl: 'http://worker.example', coreUrl: core}), {ok: false, code: 'invalid_url'});
  assert.deepEqual(started, []);
});

test('cancel during QR session restore does not keep the approved account', async () => {
  let release;
  const handle = bridge({
    request: async () => ({}),
    sso: {signedIn: true, signIn: async () => ({ok: true}), cancel() {}},
    connect: async () => ({ok: true, coreUrl: core}),
    qr: {
      start: async () => ({ok: true}),
      poll: async () => ({status: 'approved', tokens: {accessToken: 'qr-token'}, baseUrl: 'https://command.example'}),
      cancel() {}
    },
    accountState: Object.assign(() => ({}), {
      completeQr: () => new Promise(resolve => { release = () => resolve({ok: true, status: 'approved'}); }),
      cancelQr() {},
      startQrLink: async () => ({ok: false, code: 'failed'})
    })
  });
  assert.equal((await handle('sso', 'qrStart', {baseUrl: 'command.example'})).ok, true);
  const poll = handle('sso', 'qrPoll');
  for (let i = 0; i < 50 && !release; i++) await new Promise(resolve => setImmediate(resolve));
  await handle('sso', 'qrCancel');
  release();
  assert.deepEqual(await poll, {ok: false, code: 'cancelled'});
});

test('a stale refresh grant adopts tokens another app already saved', async () => {
  let shared;
  const {sso, state} = fixture({
    sharedTokens: current => shared && (shared.accessToken !== current.accessToken || shared.refreshToken !== current.refreshToken)
      ? shared : undefined
  });
  await sso.signIn(core, '');
  shared = {accessToken: 'access-shared', refreshToken: 'refresh-shared', expiresAt: state.time + 300000, clientId: 'bots-desktop'};
  state.time += 250000;
  assert.equal((await sso.credentials()).token, 'access-shared');
  // The next renewal must name the app that these tokens belong to.
  assert.equal(sso.snapshot().clientId, 'bots-desktop');
  assert.equal(sso.signedIn, true);
  assert.equal(state.tokens, 1);
});

test('a rejected stale grant waits for the shared store and stays signed in', async () => {
  let shared;
  const {sso, state} = fixture({sharedTokens: () => shared});
  await sso.signIn(core, '');
  state.time += 250000;
  state.replies = [() => {
    setTimeout(() => { shared = {accessToken: 'access-later', refreshToken: 'refresh-later', expiresAt: state.time + 300000}; }, 80);
    return Response.json({error: 'invalid_grant'}, {status: 400});
  }];
  assert.equal((await sso.credentials()).token, 'access-later');
  assert.equal(sso.signedIn, true);
});

test('older Workers keep their existing sign-in', async () => {
  const session = randomUUID();
  const {sso} = fixture();
  const api = createApiClient({origin: worker, session, sso, fetchImpl: async (url, {headers}) =>
    url.pathname.startsWith('/api/auth/') ? new Response('', {status: 404}) : Response.json({token: headers.Authorization})});
  const handle = bridge({...api, sso});
  assert.equal((await handle('sso', 'status')).available, false);
  assert.equal(api.configured, true);
  assert.deepEqual(await handle('GET', '/bots'), {token: 'Bearer ' + session});
  assert.deepEqual(await bridge({})('sso', 'signIn', {coreUrl: core}), {available: false, signedIn: false});
});
