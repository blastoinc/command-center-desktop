'use strict';

const {coreIssuer} = require('./core-sso');
const {svg} = require('./qr');

const present = value => typeof value === 'string' && value.length > 0;
const first = (...values) => values.find(present);

function qrPayload(coreUrl, mode, fields) {
  const params = new URLSearchParams({v: '1', core: coreUrl, mode, ...fields});
  return 'blasto://qr-login?' + params.toString();
}

function tokensFrom(data = {}) {
  const nested = data.tokens && typeof data.tokens === 'object' ? data.tokens : {};
  const accessToken = first(data.accessToken, data.access_token, nested.accessToken, nested.access_token);
  if (!accessToken) return;
  const expiresIn = Number(data.expiresIn ?? data.expires_in ?? nested.expiresIn ?? nested.expires_in);
  const expiresAt = Number(data.expiresAt ?? data.expires_at ?? nested.expiresAt ?? nested.expires_at)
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
    if (tokens?.idToken) claims = JSON.parse(Buffer.from(tokens.idToken.split('.')[1], 'base64url'));
  } catch { /* Use the status body when the ID token is absent. */ }
  return {
    subject: first(data.subject, data.sub, claims.sub) || '',
    email: first(data.email, claims.email) || '',
    displayName: first(data.displayName, data.name, claims.name) || '',
    avatarUrl: first(data.avatarUrl, data.picture, claims.picture) || ''
  };
}

function expiryOf(data, fallbackMs) {
  const absolute = Number(data.expiresAt ?? data.expires_at);
  if (absolute > 1e12) return absolute;
  if (absolute > 1e9) return absolute * 1000;
  const seconds = Number(data.expiresIn ?? data.expires_in);
  if (seconds > 0) return Date.now() + seconds * 1000;
  return Date.now() + fallbackMs;
}

function createQrLogin({fetchImpl = fetch, now = Date.now} = {}) {
  let pending;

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
    const data = await request(issuer, '/api/auth/qr/create', {
      method: 'POST', body: {mode}, token: mode === 'link' ? token : undefined
    });
    const challengeId = first(data.challengeId, data.challenge_id, data.challenge);
    const pollToken = first(data.pollToken, data.poll_token);
    const code = first(data.code, data.linkCode, data.link_code);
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
    if (!pending) return {ok: false, code: 'failed'};
    if (now() >= pending.expiresAt) {
      pending = undefined;
      return {ok: false, status: 'expired', code: 'timeout'};
    }
    if (!pending.challengeId || !pending.pollToken) {
      return {ok: true, status: 'pending', expiresAt: pending.expiresAt};
    }
    const data = await request(pending.coreUrl,
      '/api/auth/qr/status?challengeId=' + encodeURIComponent(pending.challengeId),
      {pollToken: pending.pollToken});
    const status = String(data.status || data.state || 'pending').toLowerCase();
    if (status === 'pending' || status === 'created' || status === 'scanned') {
      return {ok: true, status: 'pending', expiresAt: pending.expiresAt};
    }
    if (status === 'expired' || status === 'denied' || status === 'cancelled') {
      pending = undefined;
      return {ok: false, status, code: status === 'expired' ? 'timeout' : 'cancelled'};
    }
    if (status !== 'approved' && status !== 'linked' && status !== 'complete') {
      return {ok: true, status: 'pending', expiresAt: pending.expiresAt};
    }
    const tokens = tokensFrom(data);
    const result = {
      ok: true, status: pending.mode === 'link' ? 'linked' : 'approved',
      coreUrl: pending.coreUrl, baseUrl: pending.baseUrl, tokens, profile: profileFrom(data, tokens)
    };
    pending = undefined;
    return result;
  }

  function cancel() {
    pending = undefined;
    return {ok: true};
  }

  function current() {
    return pending ? publicChallenge(pending) : null;
  }

  return {start, poll, cancel, current};
}

module.exports = {createQrLogin, qrPayload, tokensFrom};
