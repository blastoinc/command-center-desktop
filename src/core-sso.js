'use strict';

const http = require('node:http');
const {once} = require('node:events');
const {createHash, randomBytes} = require('node:crypto');
const contract = require('../contracts/api-v1.json').sso;

const callbackPath = '/auth/callback';
const random = () => randomBytes(32).toString('base64url');
const present = value => typeof value === 'string' && value.length > 0;

// Only these codes cross IPC. Messages from Core or the network never do.
class SsoError extends Error {
  constructor(code) { super(code); this.code = code; }
}
const check = (valid, code = 'failed') => { if (!valid) throw new SsoError(code); };

function localHttp(url) {
  return url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
}

// Returns the issuer without a trailing slash. HTTPS is required except on localhost.
function coreIssuer(value) {
  check(present(value) && URL.canParse(value), 'invalid_core');
  const url = new URL(value);
  check((url.protocol === 'https:' || localHttp(url)) && !url.username && !url.password && !url.search && !url.hash, 'invalid_core');
  return url.href.replace(/\/+$/, '');
}

function validateDiscovery(data, issuer) {
  check(present(data?.issuer) && coreIssuer(data.issuer) === issuer, 'invalid_core');
  for (const key of ['authorization_endpoint', 'token_endpoint', 'end_session_endpoint', 'userinfo_endpoint', 'jwks_uri']) {
    check(new URL(coreIssuer(data[key])).origin === new URL(issuer).origin, 'invalid_core');
  }
  if (data.revocation_endpoint !== undefined) {
    check(new URL(coreIssuer(data.revocation_endpoint)).origin === new URL(issuer).origin, 'invalid_core');
  }
  const methods = data.code_challenge_methods_supported;
  check(methods === undefined || (Array.isArray(methods) && methods.includes(contract.codeChallengeMethod)), 'invalid_core');
  return data;
}

function pkce(verifier = random()) {
  return {verifier, challenge: createHash('sha256').update(verifier).digest('base64url')};
}

function endSessionUrl(metadata, clientId, idToken) {
  const url = new URL(metadata.end_session_endpoint);
  url.searchParams.set('client_id', clientId);
  if (idToken) url.searchParams.set('id_token_hint', idToken);
  return url.href;
}

// The ID token comes straight from the token endpoint over TLS, which OpenID Connect Core 3.1.3.7
// accepts in place of a signature check. The Worker verifies the access token itself.
function verifyIdToken(token, {issuer, clientId, nonce, subject, now}) {
  let claims;
  try { claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url')); } catch { /* Checked below. */ }
  check(claims?.iss === issuer && [claims.aud].flat().includes(clientId) &&
    (claims.azp === undefined ? !Array.isArray(claims.aud) || claims.aud.length === 1 : claims.azp === clientId) &&
    claims.exp * 1000 > now - 60000 && present(claims.sub));
  if (nonce) check(claims.nonce === nonce);
  if (subject) check(claims.sub === subject);
  return claims;
}

function profileFromClaims(claims = {}) {
  return {
    subject: claims.sub || '',
    email: typeof claims.email === 'string' ? claims.email : '',
    displayName: typeof claims.name === 'string' ? claims.name : '',
    avatarUrl: typeof claims.picture === 'string' ? claims.picture : ''
  };
}

// Core ties a refresh token to the app that received it, and another Blasto app may have saved this account.
function tokenClient(saved, fallback) {
  if (present(saved?.clientId)) return saved.clientId;
  for (const token of [saved?.tokens?.idToken, saved?.tokens?.accessToken]) {
    try {
      const {azp, aud} = JSON.parse(Buffer.from(token.split('.')[1], 'base64url'));
      const client = azp || [aud].flat()[0];
      if (present(client)) return client;
    } catch { /* Without a readable token, the account belongs to this app. */ }
  }
  return fallback;
}

// Resolves with the code from the first callback that carries the expected state.
async function listen({state, signal, message}) {
  const {promise, resolve, reject} = Promise.withResolvers();
  promise.catch(() => {}); // The caller may fail before it waits for the code.
  let redirectUri;
  const server = http.createServer((request, response) => {
    const reply = (status, text = '') => response.writeHead(status, {
      'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff', Connection: 'close'
    }).end(text);
    const {host} = new URL(redirectUri);
    const [path, query] = request.url.split(/\?(.*)/s);
    if (request.method !== 'GET' || request.headers.host !== host || path !== callbackPath) return reply(404);
    const params = new URLSearchParams(query);
    const code = params.get('code'), error = params.get('error');
    // Another local process or page can reach this port, so an unknown state must not end the attempt.
    if (params.get('state') !== state || (!code && !error)) return reply(400);
    reply(200, message);
    if (error) reject(new SsoError(error === 'access_denied' ? 'cancelled' : 'failed'));
    else resolve(code);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  redirectUri = 'http://127.0.0.1:' + server.address().port + callbackPath;
  const abort = () => reject(signal.reason);
  if (signal.aborted) abort();
  else signal.addEventListener('abort', abort, {once: true});
  return {redirectUri, code: promise, close: () => server.close()};
}

// Tokens stay in main-process memory. The browser keeps the Core session that Blasto apps share.
function createCoreSso({openExternal, clientId = contract.clientId, onChange = () => {}, onSession = () => {},
  fetchImpl = fetch, now = Date.now, timeout = 300000, sharedTokens}) {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  let session, pending, active = false;

  const within = signal => AbortSignal.any([AbortSignal.timeout(15000), ...(signal ? [signal] : [])]);

  async function discover(coreUrl, signal) {
    const issuer = coreIssuer(coreUrl);
    try {
      const response = await fetchImpl(issuer + contract.discovery,
        {redirect: 'error', headers: {Accept: 'application/json'}, signal: within(signal)});
      check(response.ok);
      return validateDiscovery(await response.json(), issuer);
    } catch (error) {
      if (signal?.aborted) throw signal.reason instanceof SsoError ? signal.reason : new SsoError('cancelled');
      throw new SsoError('invalid_core');
    }
  }

  // QR sign-in returns no ID token, and Core ignores a sign-out page visit that does not name the session.
  async function revoke(metadata, token) {
    if (!present(token)) return false;
    try {
      const response = await fetchImpl(metadata.revocation_endpoint || metadata.issuer + '/revoke', {
        method: 'POST', redirect: 'error', signal: within(), headers: {Accept: 'application/json'}, body: new URLSearchParams({token})
      });
      return response.ok;
    } catch { return false; }
  }

  async function exchange(metadata, grant, expected, signal, client = clientId) {
    const response = await fetchImpl(metadata.token_endpoint, {
      method: 'POST', redirect: 'error', signal: within(signal), headers: {Accept: 'application/json'},
      body: new URLSearchParams({...grant, client_id: client})
    });
    const data = await response.json();
    check(response.ok, data?.error === 'invalid_grant' ? 'expired' : 'failed');
    check(present(data.access_token) && /^bearer$/i.test(data.token_type));
    // A refresh response may omit the ID token, but sign-in may not.
    check(present(data.id_token) || expected.subject);
    const claims = data.id_token
      ? verifyIdToken(data.id_token, {issuer: metadata.issuer, clientId: client, now: now(), ...expected}) : {sub: expected.subject};
    const lifetime = (data.expires_in > 0 ? data.expires_in : 300) * 1000;
    return {
      metadata, clientId: client, subject: claims.sub, accessToken: data.access_token,
      // A renewed ID token may leave out details that sign-in already returned.
      profile: {...expected.profile, ...(data.id_token &&
        Object.fromEntries(Object.entries(profileFromClaims(claims)).filter(([, value]) => value)))},
      ...(data.id_token && {idToken: data.id_token}),
      ...(data.refresh_token && {refreshToken: data.refresh_token}),
      expiresAt: now() + lifetime, refreshAt: now() + lifetime - Math.min(60000, lifetime / 2)
    };
  }

  function snapshot() {
    if (!session) return null;
    return {
      coreUrl: session.metadata.issuer,
      clientId: session.clientId,
      subject: session.subject,
      email: session.profile?.email || '',
      displayName: session.profile?.displayName || '',
      avatarUrl: session.profile?.avatarUrl || '',
      tokens: {
        accessToken: session.accessToken,
        refreshToken: session.refreshToken || '',
        expiresAt: session.expiresAt,
        ...(session.idToken && {idToken: session.idToken})
      }
    };
  }

  function update(next) {
    session = next;
    if (next) active = true;
    onChange(Boolean(next));
    onSession(snapshot());
  }

  // Core accepts a refresh token once. Let a renewal that has started finish, so its account is saved with the new one.
  async function settled(signal) {
    while (session?.renewal) await session.renewal.catch(() => {});
    signal.throwIfAborted();
  }

  // commit runs right before the session changes, so its Worker origin never pairs with another session.
  async function signIn(coreUrl, message, commit = () => {}) {
    cancel();
    const attempt = pending = new AbortController();
    const {signal} = attempt;
    const timer = setTimeout(() => attempt.abort(new SsoError('timeout')), timeout);
    let listener;
    try {
      const metadata = await discover(coreUrl, signal);
      const state = random(), nonce = random(), {verifier, challenge} = pkce();
      listener = await listen({state, signal, message});
      const url = new URL(metadata.authorization_endpoint);
      for (const [key, value] of Object.entries({
        response_type: 'code', client_id: clientId, redirect_uri: listener.redirectUri, scope: contract.scope,
        state, nonce, code_challenge: challenge, code_challenge_method: contract.codeChallengeMethod,
        // Core signs the surface into the token, and the Worker binds the session to it.
        surface: contract.surface
      })) url.searchParams.set(key, value);
      signal.throwIfAborted();
      await openExternal(url.href);
      const code = await listener.code;
      const next = await exchange(metadata, {
        grant_type: 'authorization_code', code, redirect_uri: listener.redirectUri, code_verifier: verifier
      }, {nonce}, signal);
      await settled(signal);
      commit();
      update(next);
      return {ok: true};
    } catch (error) {
      const reason = signal.aborted ? signal.reason : error;
      return {ok: false, code: reason instanceof SsoError && reason.code !== 'expired' ? reason.code : 'failed'};
    } finally {
      clearTimeout(timer);
      listener?.close();
      if (pending === attempt) pending = undefined;
    }
  }

  function cancel() {
    pending?.abort(new SsoError('cancelled'));
  }

  // Another Blasto app may already have rotated this refresh token in the shared store.
  async function adoptShared(current) {
    if (!sharedTokens || session !== current) return false;
    const next = await sharedTokens(current);
    if (!next?.accessToken || session !== current) return false;
    if (next.accessToken === current.accessToken && (next.refreshToken || '') === (current.refreshToken || '')) return false;
    const expiresAt = Number(next.expiresAt) || current.expiresAt;
    const lifetime = Math.max(expiresAt - now(), 0);
    Object.assign(current, {
      accessToken: next.accessToken,
      refreshToken: next.refreshToken || current.refreshToken,
      // Core renews these tokens only for the app that received them.
      clientId: tokenClient({clientId: next.clientId, tokens: next}, current.clientId),
      expiresAt,
      refreshAt: now() + lifetime - Math.min(60000, Math.max(lifetime, 1) / 2),
      ...(next.idToken && {idToken: next.idToken})
    });
    onSession(snapshot());
    return true;
  }

  async function renew(current) {
    if (!current.refreshToken && now() < current.expiresAt) return;
    if (await adoptShared(current)) return;
    try {
      check(current.refreshToken, 'expired');
      const next = await exchange(current.metadata,
        {grant_type: 'refresh_token', refresh_token: current.refreshToken},
        {subject: current.subject, profile: current.profile}, undefined, current.clientId);
      if (session === current) {
        Object.assign(current, next);
        onSession(snapshot());
      }
    } catch (error) {
      if (session !== current) return;
      // Core refuses the grant once the person signs out in any Blasto app. Keep it through an outage.
      if (error.code === 'expired') {
        if (await adoptShared(current)) return;
        // The other app may still be writing the tokens it just received.
        for (let i = 0; i < 10 && session === current; i++) {
          await wait(50);
          if (await adoptShared(current)) return;
        }
        if (session === current) update(undefined);
      } else if (now() >= current.expiresAt) throw error;
    }
  }

  // Core rotates refresh tokens, so concurrent requests share one renewal.
  async function credentials() {
    const current = session;
    if (!current) return null;
    if (now() >= current.refreshAt) {
      await (current.renewal ??= renew(current).finally(() => { current.renewal = undefined; }));
    }
    return session === current ? {origin: current.metadata.issuer, token: current.accessToken} : null;
  }

  async function signOut() {
    cancel();
    const current = session;
    if (!current) return {ok: true};
    const {metadata, idToken, clientId: client} = current;
    update(undefined);
    if (!idToken) return await revoke(metadata, current.accessToken || current.refreshToken) ? {ok: true} : {ok: false, code: 'sign_out'};
    let ended = false;
    try {
      const response = await fetchImpl(endSessionUrl(metadata, client, idToken), {redirect: 'manual', signal: within()});
      ended = response.status < 400;
    } catch { /* The browser can still end the session. */ }
    try {
      // The browser has its own Core cookies. Windows caps this URL at 2081 characters, so leave out the token.
      await openExternal(endSessionUrl(metadata, client));
      ended = true;
    } catch { /* Core may already have confirmed. */ }
    return ended ? {ok: true} : {ok: false, code: 'sign_out'};
  }

  // Ends the Core session of a saved account that is not the current one.
  async function endSession(saved) {
    try {
      const {idToken, accessToken, refreshToken} = saved.tokens;
      const metadata = await discover(saved.coreUrl);
      if (!present(idToken)) return await revoke(metadata, accessToken || refreshToken);
      const response = await fetchImpl(endSessionUrl(metadata, tokenClient(saved, clientId), idToken),
        {redirect: 'manual', signal: within()});
      return response.status < 400;
    } catch { return false; }
  }

  async function restore(saved, commit = () => {}) {
    cancel();
    const attempt = pending = new AbortController();
    const {signal} = attempt;
    try {
      check(saved?.coreUrl && present(saved.tokens?.accessToken), 'failed');
      const metadata = await discover(saved.coreUrl, signal);
      await settled(signal);
      const expiresAt = Number(saved.tokens.expiresAt) || now();
      const lifetime = Math.max(expiresAt - now(), 0);
      commit();
      update({
        metadata,
        clientId: tokenClient(saved, clientId),
        subject: saved.subject,
        accessToken: saved.tokens.accessToken,
        refreshToken: saved.tokens.refreshToken,
        idToken: saved.tokens.idToken,
        profile: {
          subject: saved.subject || '',
          email: saved.email || '',
          displayName: saved.displayName || '',
          avatarUrl: saved.avatarUrl || ''
        },
        expiresAt,
        refreshAt: now() + lifetime - Math.min(60000, Math.max(lifetime, 1) / 2)
      });
      return {ok: true};
    } catch (error) {
      const reason = signal.aborted ? signal.reason : error;
      return {ok: false, code: reason instanceof SsoError ? reason.code : 'failed'};
    } finally {
      if (pending === attempt) pending = undefined;
    }
  }

  function clearLocal() {
    cancel();
    if (session) update(undefined);
  }

  return {
    signIn, signOut, endSession, cancel, credentials, restore, clearLocal, snapshot,
    get signedIn() { return Boolean(session); },
    // Stays true after sign-out so that the launch session cannot quietly take over.
    get active() { return active; }
  };
}

module.exports = {createCoreSso, coreIssuer, validateDiscovery, pkce, endSessionUrl, localHttp};
