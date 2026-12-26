'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {createApiClient, coreFailure} = require('../src/api-client');
const {bridge} = require('../src/main');

const origin = 'https://worker.example';
const session = randomUUID();

test('Worker write failures return a localized code without credentials', async () => {
  const secret = randomUUID();
  const {request} = createApiClient({origin, session, fetchImpl: async () =>
    Response.json({ok:false,api_version:'v1',code:'approval_required',approval:{id:'a',lease_token:secret}}, {status:409})});
  const reply = await request('POST', '/bots/qa/action', {action:'approve'});
  assert.deepEqual(reply, {ok:false, code:'approval_required'});
  assert.ok(!JSON.stringify(reply).includes(secret));
  assert.equal(coreFailure({ok:false,api_version:'v1',code:'paused',mfa:true}).mfa, true);
  assert.equal(coreFailure({ok:false,code:'approval_required'}), null);
});

test('the Core link opens the dashboard and never returns a token', async () => {
  const opened = [];
  const api = createApiClient({origin, session, fetchImpl: async () => Response.json({attention:[]})});
  const handle = bridge({...api, coreUrl:'https://core.example', openExternal: async url => opened.push(url)});
  const settings = await handle('settings', 'en');
  assert.equal(settings.coreUrl, 'https://core.example/');
  assert.ok(!JSON.stringify(settings).includes(session));
  assert.deepEqual(await handle('trust', 'open'), {ok:true});
  assert.deepEqual(opened, ['https://core.example/']);
});
