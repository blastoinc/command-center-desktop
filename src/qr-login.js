'use strict';

const {coreIssuer} = require('./core-sso');
const contract = require('../contracts/api-v1.json').sso;
const {svg} = require('./qr');

const present = value => typeof value === 'string' && value.length > 0;
const first = (...values) => values.find(present);

function qrPayload(coreUrl, mode, fields) {
  const params = new URLSearchParams({v: '1', core: coreUrl, mode, ...fields});
  return 'blasto://qr-login?' + params.toString();
}

// Core returns a link code inside its QR address, not as a field of its own.
function linkCode(data) {
  try {
    const url = new URL(first(data.qrUri, data.qr_uri));
    return url.protocol === 'blasto:' ? url.searchParams.get('code') : undefined;
  } catch { return undefined; }
}

// Core sends times as ISO text. Other formats are milliseconds or seconds.
function moment(value) {
  const number = Number(value);
  if (number > 1e12) return number;
  if (number > 1e9) return number * 1000;
  return typeof value === 'string' ? Date.parse(value) || 0 : 0;
}

function tokensFrom(data = {}) {
  const nested = data.tokens && typeof data.tokens === 'object' ? data.tokens : {};
  const accessToken = first(data.accessToken, data.access_token, nested.accessToken, nested.access_token);
  if (!accessToken) return;
  const expiresIn = Number(data.expiresIn ?? data.expires_in ?? nested.expiresIn ?? nested.expires_in);
  const expiresAt = moment(data.expiresAt ?? data.expires_at ?? nested.expiresAt ?? nested.expires_at)
    || (expiresIn > 0 ? Date.now() + expiresIn * 1000 : Date.now() + 300000);
  return {
    accessToken,
    refreshToken: first(data.refreshToken, data.refresh_token, nested.refreshToken, nested.refresh_token) || '',
    expiresAt,
    ...(first(data.idToken, data.id_token, nested.idToken, nested.id_token) && {
      idToken: first(data.idToken, data.id_token, nested.idToken, nested.id_token)
    }),
    ...(first(data.sessionCookie, data.session_cookie, nested.sessionCookie, nested.session_cookie) && {
      sessionCookie: first(data.sessionCookie, data.session_cookie, nested.sessionCookie, nested.session_cookie)
    })
  };
}

function profileFrom(data = {}, tokens) {
  let claims = {};
  try {
    claims = JSON.parse(Buffer.from((tokens.idToken || tokens.accessToken).split('.')[1], 'base64url'));
  } catch { /* Use the status body when no token is readable. */ }
  return {
    subject: first(data.subject, data.sub, claims.sub) || '',
    email: first(data.email, claims.email) || '',
    displayName: first(data.displayName, data.name, claims.name) || '',
    avatarUrl: first(data.avatarUrl, data.picture, claims.picture) || ''
  };
}

function expiryOf(data, fallbackMs) {
  const absolute = moment(data.expiresAt ?? data.expires_at);
  if (absolute) return absolute;
  const seconds = Number(data.expiresIn ?? data.expires_in);
  if (seconds > 0) return Date.now() + seconds * 1000;
  return Date.now() + fallbackMs;
}

function createQrLogin({fetchImpl = fetch, now = Date.now, clientId = contract.clientId} = {}) {
  let pending, turn = 0;

  async function request(coreUrl, path, {method = 'GET', body, token, pollToken} = {}) {
    const issuer = coreIssuer(coreUrl);
    const headers = {Accept: 'application/json'};
    if (body) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = 'Bearer ' + token;
    if (pollToken) headers['X-QR-Poll-Token'] = pollToken;
    const response = await fetchImpl(issuer + path, {
      method, redirect: 'error', headers, body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Error('failed');
    return data;
  }

  function publicChallenge(challenge) {
    return {
      ok: true,
      mode: challenge.mode,
      qr: challenge.qr,
      svg: svg(challenge.qr),
      expiresAt: challenge.expiresAt,
      coreUrl: challenge.coreUrl
    };
  }

  async function start({mode, coreUrl, baseUrl, token} = {}) {
    const issuer = coreIssuer(coreUrl);
    const ticket = ++turn;
    pending = undefined;
    let data;
    try {
      data = await request(issuer, '/api/auth/qr/create', {
        method: 'POST', body: {mode}, token: mode === 'link' ? token : undefined
      });
    } catch (error) { if (ticket === turn) throw error; }
    // A newer code or a cancel replaced this one while Core was creating it.
    if (ticket !== turn) return {ok: false, code: 'cancelled'};
    const challengeId = first(data.challengeId, data.challenge_id, data.challenge);
    const pollToken = first(data.pollToken, data.poll_token);
    const code = first(data.code, data.linkCode, data.link_code, linkCode(data));
    if (mode === 'link') {
      if (!code) throw Error('failed');
    } else if (!challengeId || !pollToken) throw Error('failed');
    const qr = mode === 'link'
      ? qrPayload(issuer, 'link', {code})
      : qrPayload(issuer, 'approve', {challenge: challengeId});
    pending = {
      mode, coreUrl: issuer, baseUrl, challengeId, pollToken, code, qr,
      expiresAt: expiryOf(data, mode === 'link' ? 120000 : 180000)
    };
    return publicChallenge(pending);
  }

  async function poll() {
    const challenge = pending;
    if (!challenge) return {ok: false, code: 'failed'};
    if (challenge.polling) return challenge.polling;
    const run = (async () => {
      if (now() >= challenge.expiresAt) {
        if (pending === challenge) pending = undefined;
        return pending && pending !== challenge
          ? {ok: true, status: 'pending', expiresAt: pending.expiresAt}
          : {ok: false, status: 'expired', code: 'timeout'};
      }
      if (!challenge.challengeId || !challenge.pollToken) {
        return {ok: true, status: 'pending', expiresAt: challenge.expiresAt};
      }
      const data = await request(challenge.coreUrl,
        // Without its own client, Core issues tokens for another Blasto app, which the Worker then refuses.
        '/api/auth/qr/status?' + new URLSearchParams({challengeId: challenge.challengeId, clientId}),
        {pollToken: challenge.pollToken});
      if (pending !== challenge) {
        return pending
          ? {ok: true, status: 'pending', expiresAt: pending.expiresAt}
          : {ok: false, code: 'cancelled'};
      }
      const status = String(data.status || data.state || 'pending').toLowerCase();
      if (status === 'pending' || status === 'created' || status === 'scanned') {
        return {ok: true, status: 'pending', expiresAt: challenge.expiresAt};
      }
      if (status === 'expired' || status === 'denied' || status === 'cancelled') {
        pending = undefined;
        return {ok: false, status, code: status === 'expired' ? 'timeout' : 'cancelled'};
      }
      if (status !== 'approved' && status !== 'linked' && status !== 'complete') {
        return {ok: true, status: 'pending', expiresAt: challenge.expiresAt};
      }
      const tokens = tokensFrom(data);
      const result = {
        ok: true, status: challenge.mode === 'link' ? 'linked' : 'approved',
        coreUrl: challenge.coreUrl, baseUrl: challenge.baseUrl, tokens, profile: profileFrom(data, tokens)
      };
      pending = undefined;
      return result;
    })();
    challenge.polling = run;
    try { return await run; }
    finally { if (challenge.polling === run) challenge.polling = undefined; }
  }

  function cancel() {
    turn++;
    pending = undefined;
    return {ok: true};
  }

  function current() {
    return pending ? publicChallenge(pending) : null;
  }

  return {start, poll, cancel, current};
}

module.exports = {createQrLogin, qrPayload, tokensFrom};
