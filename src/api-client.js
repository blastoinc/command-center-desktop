'use strict';

const contract = require('../contracts/api-v1.json');
const {createTrust, coreFailure} = require('./trust');
const {requiredHeaders, sse} = contract;
const jsonRoutes = contract.routes
  .filter(route => route !== 'GET ' + sse.path)
  // Attention IDs can combine a rule and a target with a dot.
  .map(route => new RegExp('^' + route.replace(/:\w+/g, '[\\w-]+(?:\\.[\\w-]+)*') + '$'));

// Only the main process owns the session and the refresh stream.
function createApiClient({origin, session, coreOrigin, coreSession, fetchImpl = fetch}) {
  const configured = Boolean(origin?.startsWith('https://') && session);

  if (coreOrigin === undefined && coreSession === undefined) {
    coreOrigin = origin;
    coreSession = session;
  }
  const coreConfigured = Boolean(coreOrigin?.startsWith('https://') && coreSession);
  async function send(method, path, locale, body, core = false) {
    if (!(core ? coreConfigured : configured)) throw Error('Worker session unavailable');
    const stream = path === sse.path;
    const headers = {
      Authorization: 'Bearer ' + (core ? coreSession : session),
      'X-Surface': requiredHeaders['X-Surface'],
      'Accept-Language': locale
    };
    if (core) headers['X-Blasto-Surface'] = contract.trust_guardrails.surface;
    if (stream) headers.Accept = sse.contentType;
    else headers['Content-Type'] = 'application/json';

    const response = await fetchImpl(new URL(path, core ? coreOrigin : origin), {
      method, headers, redirect: 'error',
      body: method === 'GET' ? undefined : JSON.stringify(body)
    });
    if (stream && !response.ok) throw Error('Worker request failed');
    return response;
  }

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

  const core = createTrust((method,path,locale,body) => send(method,path,locale,body,true));
  return {configured, request, stream, ...core};
}

module.exports = {createApiClient};
