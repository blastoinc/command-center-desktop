'use strict';

const contract = require('../contracts/api-v1.json');
const {requiredHeaders, sse} = contract;
const jsonRoutes = contract.routes
  .filter(route => route !== 'GET ' + sse.path)
  // Attention IDs can combine a rule and a target with a dot.
  .map(route => new RegExp('^' + route.replace(/:\w+/g, '[\\w-]+(?:\\.[\\w-]+)*') + '$'));

// Only the main process owns the session and the refresh stream.
function createApiClient({origin, session, fetchImpl = fetch}) {
  const configured = Boolean(origin?.startsWith('https://') && session);

  async function send(method, path, locale, body) {
    if (!configured) throw Error('Worker session unavailable');
    const stream = path === sse.path;
    const headers = {
      Authorization: 'Bearer ' + session,
      'X-Surface': requiredHeaders['X-Surface'],
      'Accept-Language': locale
    };
    if (stream) headers.Accept = sse.contentType;
    else headers['Content-Type'] = 'application/json';

    const response = await fetchImpl(new URL(path, origin), {
      method, headers, redirect: 'error',
      body: method === 'GET' ? undefined : JSON.stringify(body)
    });
    if (!response.ok) throw Error('Worker request failed');
    return response;
  }

  async function request(method, route, body = {}, locale = 'en') {
    const path = '/api' + route;
    if (!jsonRoutes.some(pattern => pattern.test(method + ' ' + path))) {
      throw Error('Unknown v1 route');
    }
    try {
      const response = await send(method, path, locale, body);
      return await response.json();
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

  return {configured, request, stream};
}

module.exports = {createApiClient};
