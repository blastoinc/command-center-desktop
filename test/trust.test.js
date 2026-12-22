'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {createApiClient} = require('../src/api-client');
const {bridge,preview} = require('../src/main');
const {trust_guardrails:contract} = require('../contracts/api-v1.json');

const origin = 'https://worker.example';
const coreOrigin = 'https://core.example';
const enabled = {api_version:'v1',base:'/api/trust',...Object.fromEntries(contract.flags.map(key=>[key,true]))};
const ok = fields => Response.json({ok:true,api_version:'v1',...fields});
const error = (status,code,details) => Response.json({ok:false,api_version:'v1',code,...details},{status});

async function client(respond,block=enabled) {
  const calls=[],files=[];
  const session=randomUUID(),coreSession=randomUUID();
  const api=createApiClient({origin,session,coreOrigin,coreSession,fetchImpl:async(url,options)=>{
    calls.push({url,...options,body:options.body&&JSON.parse(options.body)});
    if(url.pathname==='/api/capabilities') return Response.json({
      api_version:'2026-12-22',capabilities:{trust_guardrails:block}
    });
    return respond(calls.at(-1));
  }});
  const handle=bridge({...api,saveAudit:async(format,data)=>{files.push({format,data});return true;}});
  const trust=(op,input)=>handle('trust',op,input);
  await handle('settings','es');
  const flags=await trust('discover');
  return {calls,files,flags,trust,handle,coreSession,session};
}

test('preview, legacy, incompatible and incomplete discovery fail closed without breaking home',async()=>{
  const local=bridge({plane:preview()});
  assert.deepEqual(await local('trust','discover'),{});
  assert.equal((await local('trust','pause',{scope:'user'})).ok,false);
  for(const block of [null,{}, {...enabled,api_version:'v2'}, {...enabled,base:'https://other.example'}]) {
    const {flags,trust,handle,calls}=await client(()=>Response.json({attention:[]}),block);
    assert.deepEqual(flags,{});
    assert.equal((await trust('stops')).ok,false);
    assert.deepEqual(await handle('GET','/home'),{attention:[]});
    assert.deepEqual(calls.map(c=>c.url.pathname),['/api/capabilities','/api/home']);
  }
  const {flags,trust,calls}=await client(()=>ok({entries:[]}),{
    api_version:'v1',base:'/api/trust',audit:true,undo:1,unknown:true
  });
  assert.deepEqual(flags,{audit:true});
  assert.equal((await trust('undo',{id:'a'})).ok,false);
  assert.equal((await trust('constructor')).ok,false);
  assert.equal(calls.length,1);
  assert.deepEqual((await trust('audit')).entries,[]);
});

test('discovery and approvals use the configured HTTPS session with opaque IDs and fixed identity',async()=>{
  const {trust,calls,coreSession}=await client(()=>ok({approvals:[],approval:{status:'approved'}}));
  await trust('approvals');
  const id='a/b ?#%é';
  for(const op of ['approve','deny']) await trust(op,{id,reason:'Reviewed',actor:'override',surface:'mobile'});
  assert.equal(calls[1].url.search,'?status=pending');
  for(const [index,op] of ['approve','deny'].entries()) {
    const call=calls[index+2];
    assert.equal(call.url.pathname,'/api/trust/approvals/'+encodeURIComponent(id)+'/'+op);
    assert.equal(call.method,'POST');
    assert.deepEqual(call.body,{surface:'desktop',reason:'Reviewed'});
  }
  for(const call of calls) {
    assert.equal(call.url.origin,coreOrigin);
    assert.equal(call.redirect,'error');
    assert.equal(call.headers.Authorization,'Bearer '+coreSession);
    assert.equal(call.headers['X-Blasto-Surface'],'desktop');
    assert.equal(call.headers['Accept-Language'],'es');
    assert.equal(call.headers['X-Blasto-User-Id'],undefined);
  }
  assert.equal((await trust('approve',{id:'..'})).ok,false);
  assert.equal(calls.length,4);
  for(const options of [{coreOrigin},{coreSession},{coreOrigin:'http://core.example',coreSession}]) {
    let count=0;
    const api=createApiClient({origin,session:randomUUID(),...options,fetchImpl:()=>{count++;}});
    assert.deepEqual(await api.trust('discover'),{});
    assert.equal(count,0);
  }
});

test('caps replace daily and monthly limits, preserving zero and optional bot usage',async()=>{
  const {trust,calls}=await client(({body})=>ok({policy:body,policies:[],frozen:true,
    headroom:[{remaining:0}],alerts:[{threshold:75},{threshold:90}]}));
  await trust('caps');
  const daily={spend_usd:0.000001,tokens:0},monthly={tool_calls:2,outbound_actions:1};
  for(const scope of ['user','tenant','bot']) {
    await trust('saveCaps',{scope,bot_id:'a/b',daily,monthly,user:'override'});
    assert.equal(calls.at(-1).method,'PUT');
    assert.deepEqual(calls.at(-1).body,{scope,daily,monthly,...(scope==='bot'?{bot_id:'a/b'}:{})});
  }
  const data=await trust('usage',{bot_id:'a/b'});
  assert.equal(calls.at(-1).url.searchParams.get('bot_id'),'a/b');
  assert.equal(data.frozen,true);
  assert.deepEqual(data.alerts.map(a=>a.threshold),[75,90]);
  for(const daily of [{spend_usd:0.0000001},{tokens:-1},{tool_calls:0.2},{tokens:2**53}]) {
    assert.equal((await trust('saveCaps',{scope:'user',daily})).code,'invalid_request');
  }
  assert.equal((await trust('saveCaps',{scope:'bot'})).ok,false);
  assert.equal(calls.length,6);
});

test('filtered audit exports stay in main and undo accepts no executable instructions',async()=>{
  const {trust,calls,files}=await client(({url})=>url.searchParams.get('format')==='csv'
    ? new Response('id,action\n1,caps.update',{headers:{'Content-Type':'text/csv; charset=utf-8'}})
    : ok({entries:[{id:'1'}],undone:true,audit_id:'inverse'}));
  const filters={actor:'a',bot:'b',q:'a&b = 1',tenant:'t',surface:'desktop',action:'caps.update',
    risk_tier:'write_reversible',from:'2026-01-01T00:00:00.000Z',to:'2026-02-01T00:00:00.000Z',limit:1000};
  assert.deepEqual((await trust('audit',filters)).entries,[{id:'1',canUndo:false}]);
  for(const format of ['json','csv']) {
    assert.deepEqual(await trust('export',{...filters,format}),{ok:true,saved:true});
    const query=calls.at(-1).url.searchParams;
    assert.equal(query.get('format'),format);
    query.delete('format');
    assert.equal(query.toString(),calls[1].url.searchParams.toString());
  }
  assert.deepEqual(JSON.parse(files[0].data).entries,[{id:'1'}]);
  assert.equal(files[1].data,'id,action\n1,caps.update');
  assert.equal((await trust('audit',{limit:1001})).ok,false);
  assert.equal((await trust('undo',{id:'a/b',undo:{command:'ignored'}})).audit_id,'inverse');
  assert.equal(calls.at(-1).url.pathname,'/api/trust/audit/a%2Fb/undo');
  assert.deepEqual(calls.at(-1).body,{surface:'desktop'});
});

test('undo eligibility needs both a reversible tier and a hook, and breaker alerts are unique by ID',async()=>{
  const undo={kind:'lease'};
  const entries=[{risk_tier:'read',undo},{risk_tier:'high_risk',undo},
    {risk_tier:'write_reversible'},{risk_tier:'write_reversible',undo:{}},{risk_tier:'write_reversible',undo}];
  const alerts=[{id:'1',source:'pulse'},{id:'1',source:'pulse'},{id:'2',source:'vibe'}];
  const {trust}=await client(()=>ok({entries,rules:[],alerts}));
  const audit=await trust('audit');
  assert.deepEqual(audit.entries.map(row=>row.canUndo),[false,false,false,false,true]);
  assert.ok(audit.entries.every(row=>!row.undo));
  assert.deepEqual((await trust('breakers')).alerts.map(row=>row.source),['pulse','vibe']);
  const partial=await client(()=>ok({entries}),{...enabled,undo:false});
  assert.ok((await partial.trust('audit')).entries.every(row=>!row.canUndo));
});

test('owner leases verify a subset against original context and never expose the token',async()=>{
  const token=randomUUID();
  const context={bot_id:'bot',task_id:'task',store_id:'store',org_id:'org',surface:'desktop'};
  const lease={...context,id:'a/b',scopes:['email:read','calendar:read'],expires_at:Math.floor(Date.now()/1000)+300};
  const {trust,calls,handle}=await client(({url})=>url.pathname==='/api/home'
    ? Response.json({attention:[],me:{tenant_id:randomUUID()}})
    : ok({lease,lease_token:token,valid:true}));
  await handle('GET','/home');
  const issue=()=>trust('issue',{...context,scopes:lease.scopes,ttl_seconds:300});
  for(const request of [{scopes:['*']},{scopes:['email:*']},{scopes:lease.scopes,ttl_seconds:901}])
    assert.equal((await trust('issue',{...context,...request})).ok,false);
  const issued=await issue();
  assert.equal(issued.lease.id,lease.id);
  assert.ok(!JSON.stringify([issued,await trust('leases')]).includes(token));
  const verify=scopes=>trust('verify',{id:lease.id,bot_id:'other',scopes});
  assert.equal((await verify([])).ok,false);
  assert.equal((await verify(['email:send'])).ok,false);
  const result=await verify(['email:read']);
  assert.equal(result.valid,true);
  assert.ok(!JSON.stringify(result).includes(token));
  assert.deepEqual(calls.at(-1).body,{...context,scopes:['email:read'],lease_token:token});
  assert.ok(!calls.some(call=>call.url.href.includes(token)));
  await trust('revoke',{id:lease.id});
  assert.equal(calls.at(-1).url.pathname,'/api/trust/leases/a%2Fb/revoke');
  assert.equal((await verify(lease.scopes)).ok,false);
  await issue();
  await handle('GET','/home');
  await trust('discover');
  assert.deepEqual((await trust('leases')).leases,[]);
});

test('emergency stops and breaker resets require the proper scope and never resume implicitly',async()=>{
  const {trust,calls}=await client(()=>ok({rules:[],alerts:[],resumed:true,drained:{jobs:1,approvals:2,leases:3}}));
  await trust('stops');
  for(const scope of ['bot','store','org']) {
    assert.equal((await trust('pause',{scope})).ok,false);
    await trust('pause',{scope,scope_id:'x'});
    assert.deepEqual(calls.at(-1).body,{scope,scope_id:'x',surface:'desktop'});
  }
  await trust('pause',{scope:'user',scope_id:'ignored'});
  assert.deepEqual(calls.at(-1).body,{scope:'user',surface:'desktop'});
  assert.equal((await trust('resume',{scope:'user',reason:'  '})).ok,false);
  assert.equal((await trust('reset',{id:'r',reason:'x'.repeat(1001)})).ok,false);
  await trust('breakers');
  await trust('reset',{id:'r/1',reason:'Checked'});
  assert.equal(calls.at(-1).url.pathname,'/api/trust/breakers/r%2F1/reset');
  assert.deepEqual(calls.at(-1).body,{reason:'Checked',surface:'desktop'});
  assert.ok(!calls.some(call=>call.url.pathname.endsWith('/resume')));
  await trust('resume',{scope:'bot',scope_id:'x',reason:'Checked'});
  assert.equal(calls.at(-1).url.pathname,'/api/trust/kill-switch/resume');
});

test('dry run binds the remediation and leaves a denied decision free of side effects',async()=>{
  const {trust,calls}=await client(()=>ok({decision:'deny',code:'paused',preview:{},side_effects:[]}));
  const result=await trust('simulate',{standard_id:'one',target_id:'two',risk_tier:'read'});
  assert.equal(result.decision,'deny');
  assert.equal(calls.length,2);
  assert.equal(calls[1].url.pathname,'/api/trust/dry-run');
  assert.deepEqual(calls[1].body,{action:'standards.remediate',surface:'desktop',
    payload:{method:'POST',path:'/api/standards/one/remediate',body:{target_id:'two'}}});
});

test('Core errors retain actionable fields without forwarding messages or retrying operations',async()=>{
  const secret=randomUUID();
  const {trust,handle,calls}=await client(({url})=>{
    if(url.pathname.endsWith('/remediate')) return error(409,'approval_required',{
      approval:{id:'a',preview:{lease_token:secret}},error:secret});
    if(url.pathname.endsWith('/caps')) return error(403,'forbidden',{mfa:{challenge:secret},error:secret});
    if(url.pathname.endsWith('/usage')) return error(429,'cap_exceeded',{metric:'tokens',frozen:true,error:secret});
    if(url.pathname.endsWith('/audit')) return ok({api_version:'v2',entries:[]});
    throw Error(secret);
  });
  assert.deepEqual(await handle('POST','/standards/x/remediate',{target_id:'t'}),
    {ok:false,code:'approval_required',approval:{id:'a',preview:{}}});
  assert.deepEqual(await trust('caps'),{ok:false,code:'forbidden',mfa:true});
  assert.deepEqual(await trust('usage'),{ok:false,code:'cap_exceeded',metric:'tokens',frozen:true});
  assert.deepEqual(await trust('audit'),{ok:false,code:'unavailable'});
  assert.deepEqual(await trust('pause',{scope:'user'}),{ok:false,code:'unavailable'});
  assert.equal(calls.length,6);
});
