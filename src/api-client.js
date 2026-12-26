'use strict';

const {createSwitcher} = require('./switcher');
const contract = require('../contracts/api-v1.json');
const {requiredHeaders, sse, sso: ssoContract} = contract;
const loopback = url => {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
      && !parsed.username && !parsed.password;
  } catch { return false; }
};
const secure = url => Boolean(url?.startsWith('https://') || loopback(url));
const jsonRoutes = contract.routes
  .filter(route => route !== 'GET ' + sse.path)
  // Attention IDs can combine a rule and a target with a dot.
  .map(route => new RegExp('^' + route.replace(/:\w+/g, '[\\w-]+(?:\\.[\\w-]+)*') + '$'));
const errors = ['invalid_request', 'unauthorized', 'forbidden', 'carplay_forbidden', 'invalid_lease',
  'not_found', 'approval_required', 'approval_invalid', 'paused', 'breaker_open', 'undo_unavailable', 'cap_exceeded'];

// Only the main process owns the session and the refresh stream.
// Once the person signs in with Core, its access token replaces both launch sessions.
function coreFailure(data) {
  if (data?.ok !== false || data.api_version !== 'v1' || !errors.includes(data.code)) return null;
  const result = {ok: false, code: data.code};
  if (data.mfa) result.mfa = true;
  return result;
}

function createApiClient({origin, session, sso, localMode=false, onSwitcher=()=>{}, fetchImpl = fetch}) {
  let connection = new AbortController(), ssoStatus, currentOrigin = origin, local = Boolean(localMode) || loopback(origin);

  async function send(method, path, locale, body) {
    const {signal} = connection;
    const credentials = sso?.active ? await sso.credentials() : null;
    const token = sso?.active ? credentials?.token : session;
    if (!secure(currentOrigin) || !token) throw Error('Worker session unavailable');
    const stream = path === sse.path;
    const headers = {
      Authorization: 'Bearer ' + token,
      'X-Surface': requiredHeaders['X-Surface'],
      'Accept-Language': locale
    };
    if (stream) headers.Accept = sse.contentType;
    else headers['Content-Type'] = 'application/json';

    const response = await fetchImpl(new URL(path, currentOrigin), {
      method, headers, redirect: 'error', signal,
      body: method === 'GET' ? undefined : JSON.stringify(body)
    });
    signal.throwIfAborted();
    if (response.status === 402) {
      switcher.clear(true);
      const billing = await response.json().catch(() => null);
      if (!signal.aborted && billing?.renewUrl && switcher.state().suspended) switcher.clear(true, billing.renewUrl);
      throw Error('License suspended');
    }
    if (response.status === 401 && !switcher.state().suspended) switcher.clear();
    if (stream && !response.ok) throw Error('Worker request failed');
    return response;
  }

  const switcher = createSwitcher(async locale => {
    const {signal} = connection;
    // The entitlements route may still be available while the host is suspended.
    if (switcher.state().suspended) {
      const home = await send('GET', '/api/home', locale);
      if (!home.ok) return null;
      await home.body?.cancel();
    }
    for (const path of [contract.switcher.source, contract.switcher.fallback]) {
      signal.throwIfAborted();
      const response = await send('GET', path, locale);
      if (response.status >= 500) throw Error('Unavailable');
      if ([404,405].includes(response.status)) continue;
      if (!response.ok) return null;
      const data = await response.json().catch(() => null);
      if (data?.switcher !== undefined) return data;
    }
    return null;
  }, onSwitcher, local);

  async function request(method, route, body = {}, locale = 'en') {
    const path = '/api' + route;
    if (!jsonRoutes.some(pattern => pattern.test(method + ' ' + path))) {
      throw Error('Unknown v1 route');
    }
    try {
      const response = await send(method, path, locale, body);
      const data = await response.json();
      if (!response.ok) {
        const guard = coreFailure(data);
        if (guard && method !== 'GET') return guard;
        throw Error();
      }
      return data;
    } catch {
      // Fetch errors can include header values. Never forward them over IPC.
      throw Error('Worker request failed');
    }
  }

  async function stream(locale, refresh) {
    const response = await send('GET', sse.path, locale);
    for await (const chunk of response.body) {
      if (chunk.length) refresh();
    }
  }

  // Drops the stream and pending requests of the previous session.
  function disconnect() {
    switcher.clear();
    connection.abort();
    connection = new AbortController();
  }

  // Asks the Worker, without credentials, whether it accepts Core sign-in and which Core it uses.
  async function discoverSso(locale) {
    if (ssoStatus || !secure(currentOrigin)) return ssoStatus ?? {available: false};
    const get = (path, redirect) => fetchImpl(new URL(path, currentOrigin), {
      redirect, signal: AbortSignal.timeout(10000),
      headers: {'X-Surface': requiredHeaders['X-Surface'], 'Accept-Language': locale}
    });
    for (const path of ssoContract.status) {
      try {
        const response = await get(path, 'error');
        if (!response.ok) continue;
        const enabled = (await response.json())[ssoContract.enabledField];
        if (typeof enabled !== 'boolean') continue;
        if (!enabled) break;
        ssoStatus = {available: true};
        // The login route redirects to the authorization endpoint directly beneath the issuer.
        const location = (await get(ssoContract.login, 'manual')).headers.get('location');
        if (secure(location)) ssoStatus.coreUrl = new URL('.', location).href;
        break;
      } catch { /* Try the next path. An older Worker has none of them. */ }
    }
    return ssoStatus ?? {available: false};
  }

  function setOrigin(value) {
    currentOrigin = value;
    ssoStatus = undefined;
    local = Boolean(localMode) || loopback(value);
    switcher.setLocal(local);
  }

  return {
    get configured() { return secure(currentOrigin) && Boolean(sso?.active ? sso.signedIn : session); },
    get origin() { return currentOrigin; },
    setOrigin, switcher, request, stream, disconnect, discoverSso
  };
}

module.exports = {createApiClient, coreFailure};
