'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Gateway,MODEL,AstraModelViolationError,PriorityQueue,priority}=require('../preview/ai-gateway');
const {ControlPlane}=require('../preview/control-plane');
const m={tenant_id:'a',package_tier:'base',products:[],bots:['qa'],standards:[],monthly_allowance:5,
  policy:'fair_use_pause',rpm:100,tpm:100000,revision:1};
const request={surface:'web',kind:'conversation',prompt:'Brief me'};
const ok=()=>({model_id:MODEL,text:'Summary',input_tokens:12,cached_tokens:5,output_tokens:4});
test('AC-6.1 AC-6.2 startup, per-request, provider and every surface pin',async()=>{
  assert.throws(()=>new Gateway({model:'other'}),AstraModelViolationError);
  const logs=[];
  const g=new Gateway({provider:p=>{assert.equal(p.model_id,MODEL);return ok();},log:e=>logs.push(e)});
  for(const surface of ['desktop','web','mobile','carplay']){
    await g.run(m,{...request,surface});
    assert.deepEqual(logs.at(-1),{model_id:MODEL,tenant_id:'a',package_tier:'base',surface,
      input_tokens:12,cached_tokens:5,output_tokens:4,latency_ms:logs.at(-1).latency_ms,rate_limit_outcome:'ok'});
  }
  assert.throws(()=>g.run(m,{...request,model_id:'other'}),AstraModelViolationError);
  g.provider=()=>({...ok(),model_id:'other'});
  await assert.rejects(g.run(m,request),AstraModelViolationError);
  g.model='other';
  assert.throws(()=>g.run(m,request),AstraModelViolationError);
});
test('AC-6.3 outage and 429 retry on same model leave deterministic controls available',async()=>{
  for(const status of [429,503]){
    const attempts=[];
    const c=new ControlPlane({manifest:m,provider:p=>{attempts.push(p.model_id);return {status};},wait:async()=>{}});
    c.ingest({tenant_id:'a',role_category:'qa',bot_id:'qa',display_name:'QA',status:'needs_approval',
      current_objective:'Test',last_heartbeat_at:new Date().toISOString()});
    const call=c.session({role:'owner',user_id:'me',tenant_id:'a'});
    const answer=await call('POST','/chief-of-staff/turn',request);
    assert.equal(answer.error,status===429?'capacity':'outage');
    assert.ok(answer.spoken.length<answer.text.length);
    const {confirmation}=await call('POST','/bots/qa/action',{action:'approve'});
    await call('POST','/confirm',confirmation);
    assert.deepEqual((await call('GET','/home')).attention,[]);
    assert.deepEqual(attempts,Array(status===429?3:1).fill(MODEL));
  }
});
test('AC-6.4 monthly thresholds, prepaid usage pack, fair use and reset',async()=>{
  let now=Date.UTC(2026,1);
  const g=new Gateway({provider:ok,now:()=>now});
  for(let i=0;i<4;i++)await g.run(m,request);
  assert.deepEqual(g.ledger.a.warnings,[80]);
  await g.run(m,request);
  assert.deepEqual(g.ledger.a.warnings,[80,100]);
  assert.equal((await g.run(m,request)).error,'allowance');
  const plus={...m,policy:'usage_pack',pack_turns:1};
  assert.equal((await g.run(plus,request)).text,'Summary');
  assert.equal((await g.run(plus,request)).error,'allowance');
  now=Date.UTC(2026,2);
  assert.equal((await g.run(m,request)).text,'Summary');
  assert.equal(g.ledger.a.turns,1);
});
test('AC-6.5 priority, reserved lane, per-tenant RPM and TPM',async()=>{
  const q=new PriorityQueue(2);
  const order=[];
  const add=s=>q.add(priority({surface:s}),()=>order.push(s));
  await Promise.all(['background','web','carplay'].map(add));
  assert.deepEqual(order,['carplay','web','background']);
  let release;
  const busy=q.add(2,()=>new Promise(resolve=>{release=resolve;}));
  await new Promise(resolve=>setImmediate(resolve));
  await add('carplay');
  release();await busy;
  let now=0;
  const g=new Gateway({provider:ok,now:()=>now,wait:async()=>{}});
  await g.run({...m,rpm:1},request);
  assert.equal((await g.run({...m,rpm:1},request)).error,'capacity');
  assert.equal((await g.run({...m,tenant_id:'b'},request)).text,'Summary');
  now+=60000;
  assert.equal((await g.run({...m,rpm:1},request)).text,'Summary');
  assert.equal((await g.run({...m,tpm:1},request)).error,'capacity');
  for(const kind of ['heartbeat','poll','evaluate'])assert.throws(()=>g.run(m,{kind}));
});
test('in-flight reservations prevent overspend without billing failed concurrent turns',async()=>{
  const finish=[];
  const g=new Gateway({provider:()=>new Promise(resolve=>finish.push(resolve))});
  const plan={...m,monthly_allowance:2};
  const a=g.run(plan,request),b=g.run(plan,request);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal((await g.run(plan,{...request,surface:'carplay'})).error,'allowance');
  finish[0](ok());await a;
  assert.deepEqual(g.ledger.a.warnings,[]);
  finish[1]({status:503});await b;
  assert.equal(g.ledger.a.turns,1);
});
