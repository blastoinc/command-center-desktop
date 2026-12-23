'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {ControlPlane}=require('../preview/control-plane');
const rules=require('../preview/standards-engine');
const {categories}=require('../preview/bot-control');
const {principal,can,inScope}=require('../preview/rbac');
const {MODEL}=require('../preview/ai-gateway');
const {sse,websocket}=require('../preview/sync-hub');
const manifest={tenant_id:'a',products:['pulse','vibe'],standards:['pulse','vibe'],bots:categories,
  package_tier:'full',revision:1,monthly_allowance:10,policy:'fair_use_pause',rpm:30,tpm:100000};
const owner={tenant_id:'a',user_id:'user',role:'owner'};
const manager={...owner,role:'store_manager',store_ids:['4']};
const lead={...owner,role:'team_lead',team_ids:['red']};
const bot=(id='b',scope={store_ids:['4']})=>({tenant_id:'a',bot_id:id,role_category:'qa',
  display_name:id,product_scope:['pulse'],status:'blocked',current_objective:'Check',
  last_heartbeat_at:new Date().toISOString(),...scope});
const draft=(id='4')=>({product:'pulse',name:'Limit',severity:'critical',enforcement_mode:'enforce',
  scope:{type:'store',ids:[id]},rules_payload:{field:'x',op:'gt',value:1}});
const plane=options=>new ControlPlane({manifest,...options});
const forbidden={status:403};
async function confirm(call,path,body={}) {
  const {confirmation}=await call('POST',path,body);
  assert.equal(confirmation.tier,2);
  assert.ok(confirmation.scope.id);
  return (await call('POST','/confirm',{id:confirmation.id})).result;
}
async function published(call,id) {
  const {result}=await call('POST','/standards',draft(id));
  const path='/standards/'+result.standard_id;
  await confirm(call,path+'/publish');
  return path;
}
test('AC-1.2 AC-2.1 AC-2.2 AC-3.1 AC-3.2 AC-3.3 roster, conversation and SSE invalidation',async()=>{
  let payload;
  const c=plane({provider:async p=>{payload=p;return {model_id:MODEL,text:'OK',tool:{kind:'bot',id:'b',action:'redirect',input:{note:'First'}}};}});
  const desk=c.session(owner,{surface:'desktop'});
  const web=c.session(owner);
  const phone=c.session(owner,{surface:'mobile'});
  assert.deepEqual((await web('GET','/home')).attention,[]);
  const events=[];
  const off=c.hub.subscribe('a',e=>events.push(sse(e)));
  c.hub.subscribe('b',()=>events.push('wrong'));
  categories.forEach((role_category,i)=>c.ingest({...bot('id'+i),role_category,status:['error','needs_approval','blocked'][i%3]}));
  off();
  assert.equal(events.length,categories.length);
  assert.equal(events[0],'data: '+websocket({refresh:true})+'\n\n');
  c.ingest(bot());
  assert.equal((await web('GET','/attention')).length,10);
  const result=await desk('POST','/chief-of-staff/turn',{prompt:'Prioritize it'});
  assert.equal(payload.model_id,MODEL);
  assert.equal((await phone('GET','/home')).history[0].prompt,'Prioritize it');
  assert.equal((await web('GET','/bots')).at(-1).current_objective,'First');
  await phone('POST','/undo',{id:result.undo});
  assert.equal((await web('GET','/bots')).at(-1).current_objective,'Check');
  for(const action of ['pause','resume','resolve']) await desk('POST','/bots/b/action',{action});
  assert.equal((await phone('GET','/attention')).length,9);
});
test('AC-1.3 AC-1.4 CarPlay spoken confirmation and exact parked handoff',async()=>{
  const c=plane();
  c.ingest({...bot(),status:'needs_approval'});
  const car=c.session(owner,{surface:'carplay'}),desk=c.session(owner);
  const {confirmation}=await car('POST','/bots/b/action',{action:'pause'});
  assert.ok(confirmation.spoken);
  await assert.rejects(car('POST','/confirm',{id:confirmation.id}),forbidden);
  await car('POST','/confirm',{id:confirmation.id,spoken:true});
  c.ingest({...bot(),status:'needs_approval'});
  const {id}=await car('POST','/handoff/desk',{id:'bot-b'});
  assert.equal((await desk('GET','/attention'))[0].id,id);
  const parked=await car('POST','/bots/b/action',{action:'approve'});
  assert.equal(parked.text,'Ready to approve when parked');
  assert.ok((await desk('GET','/attention')).some(i=>i.parked));
  await assert.rejects(car('POST','/attention/'+parked.id+'/resolve'));
  await confirm(desk,'/attention/'+parked.id+'/resolve');
  assert.deepEqual(await desk('GET','/attention'),[]);
});
test('AC-2.3 AC-2.4 immutable audit, scoped explicit one-time confirmation',async()=>{
  const c=plane();
  c.ingest({...bot(),status:'needs_approval'});
  const call=c.session(owner);
  const request=()=>call('POST','/bots/b/action',{action:'reject',tier:0,confirmed:true,note:'Hold'});
  const {confirmation}=await request();
  assert.equal(confirmation.impact.action,'reject');
  assert.deepEqual(confirmation.scope.target.store_ids,['4']);
  assert.equal((await call('GET','/audit')).length,0);
  await assert.rejects(c.session({...owner,user_id:'other'})('POST','/confirm',confirmation),forbidden);
  c.ingest({...bot(),status:'needs_approval'});
  await assert.rejects(call('POST','/confirm',confirmation),{status:409});
  const second=(await request()).confirmation;
  await call('POST','/confirm',second);
  await assert.rejects(call('POST','/confirm',second),forbidden);
  const [entry]=await call('GET','/audit');
  entry.before.status='changed';
  assert.equal((await call('GET','/audit'))[0].before.status,'needs_approval');
  assert.equal(entry.after.decision.note,'Hold');
  assert.equal(entry.actor,owner.user_id);
});
test('AC-4.1 AC-4.2 immutable drafts, published heads, rollback, toggle and archive',async()=>{
  const call=plane().session(manager);
  const path=await published(call);
  const edited=(await call('PATCH',path,{name:'New'})).result;
  assert.match(edited.draft.change_summary,/Limit.*New/);
  const live=await confirm(call,path+'/publish');
  assert.equal(live.history[1].name,'Limit');
  const restored=await confirm(call,path+'/rollback');
  assert.equal(restored.live.name,'Limit');
  assert.notEqual(restored.live.version,live.live.version);
  assert.equal((await confirm(call,path+'/toggle',{enabled:false})).enabled,false);
  await confirm(call,path+'/archive');
  assert.deepEqual(await call('GET','/standards'),[]);
});
test('AC-4.3 AC-4.4 AC-6.6 root cause, apply, exception expiry, stale and soft drift consume zero tokens',async()=>{
  let now=Date.now(),calls=0;
  const c=plane({now:()=>now,provider:()=>{calls++;}});
  const call=c.session(owner,{adapter:true});
  const path=await published(call);
  const data={target_id:'4',observed_at:new Date(now).toISOString(),data:{x:0}};
  await assert.rejects(c.session(owner)('POST',path+'/evaluate',data),forbidden);
  await call('POST',path+'/evaluate',data);
  const status=async()=> (await call('GET','/standards'))[0].drift[0];
  assert.equal((await status()).fields[0].actual,0);
  assert.equal((await call('GET','/attention'))[0].reason,'hard_drift');
  assert.equal((await confirm(call,path+'/remediate',{target_id:'4'})).remediation.status,'queued');
  await assert.rejects(confirm(call,path+'/exceptions',{target_id:'4',reason:'',expires_at:'2020-01-01'}));
  await confirm(call,path+'/exceptions',{target_id:'4',reason:'Repairs',expires_at:new Date(now+5000).toISOString()});
  assert.equal((await status()).status,'compliant');
  assert.equal((await call('GET','/standards'))[0].remediation.status,'queued');
  now+=6000;
  assert.equal((await status()).status,'hard_drift');
  now+=300000;
  assert.equal((await status()).status,'stale');
  await call('PATCH',path,{enforcement_mode:'warn'});
  await confirm(call,path+'/publish');
  await call('POST',path+'/evaluate',{...data,observed_at:new Date(now).toISOString()});
  assert.equal((await status()).status,'soft_drift');
  assert.equal(calls,0);
});
test('only fresh compliance for the queued target clears remediation',async()=>{
  let now=Date.now();
  const call=plane({now:()=>now}).session(owner,{adapter:true});
  const {result}=await call('POST','/standards',{...draft(),scope:{type:'store',ids:['4','7']}});
  const path='/standards/'+result.standard_id;
  await confirm(call,path+'/publish');
  const observe=(target_id,x,at=now,reachable=true)=>call('POST',path+'/evaluate',
    {target_id,data:{x},observed_at:new Date(at).toISOString(),reachable});
  const remediation=async()=> (await call('GET','/standards'))[0].remediation;
  await observe('4',0);
  await confirm(call,path+'/remediate',{target_id:'4'});
  await observe('4',2,now-1);
  await observe('7',2);
  await observe('4',2,now,false);
  await observe('4',0);
  now+=300001;
  await observe('4',2,now-300001);
  assert.equal((await remediation()).status,'queued');
  await observe('4',2);
  assert.equal(await remediation(),undefined);
});
test('all operators and compound conditions, fail closed on malformed schema',()=>{
  const values={eq:3,neq:1,gt:1,gte:3,lt:4,lte:3,in:[3],not_in:[1],contains:'es',regex:'^yes$',exists:true,range:[2,4]};
  for(const [op,value] of Object.entries(values)){
    const node={field:'a.b',op,value};
    assert.ok(rules.evaluate({all:[node,{any:[node]},{not:{not:node}}]},{a:{b:['regex','contains'].includes(op)?'yes':3}}).ok,op);
  }
  for(const invalid of [{any:[]},{op:'bad',field:'x'},{not:null},{field:'x',op:'regex',value:'('}])
    assert.throws(()=>rules.evaluate(invalid,{}));
});
test('dual assignments require all targeted stores and teams within tenant and product scope',()=>{
  const p=principal({...manager,team_ids:['red'],product_scopes:['pulse']});
  const allowed=scope=>inScope(p,bot('b',scope));
  assert.ok(allowed({store_ids:['4']}));
  assert.ok(allowed({team_ids:['red']}));
  assert.ok(allowed({store_ids:['4'],team_ids:['red']}));
  assert.ok(!allowed({store_ids:['4','7'],team_ids:['red']}));
  assert.ok(!allowed({store_ids:['4'],team_ids:['red','blue']}));
  assert.ok(!allowed({store_ids:[],team_ids:[]}));
  assert.ok(!allowed({store_ids:['4'],tenant_id:'b'}));
  assert.ok(!allowed({team_ids:['red'],product_scope:['pulse','vibe']}));
  assert.ok(!inScope(principal(manager),bot('b',{store_ids:['4'],team_ids:['red']})));
});
test('dual assignments filter standards, audit, conversations and desk handoffs consistently',async()=>{
  let context;
  const c=plane({provider:async p=>{context=p.context;return {model_id:MODEL,text:'Brief'};}});
  const admin=c.session(owner);
  const call=c.session({...manager,team_ids:['red'],product_scopes:['pulse']});
  const create=async input=>(await admin('POST','/standards',input)).result.standard_id;
  const store=await create(draft());
  const team=await create({...draft(),scope:{type:'team',ids:['red']}});
  const other=await create(draft('7'));
  await create({...draft(),scope:{type:'team',ids:['blue']}});
  await create({...draft(),product:'vibe'});
  assert.deepEqual((await call('GET','/audit')).map(e=>e.after.standard_id),[store,team]);
  await call('POST','/handoff/desk',{standard_id:team});
  await assert.rejects(call('POST','/handoff/desk',{standard_id:other}),forbidden);
  await call('POST','/chief-of-staff/turn',{prompt:'Brief'});
  assert.deepEqual(context.standards.map(r=>r.standard_id),[store,team]);
  assert.deepEqual(context.attention.map(r=>r.standard_id),[team]);
  const home=await c.session(manager)('GET','/home');
  assert.deepEqual(home.history,[]);
  assert.deepEqual(home.attention,[]);
});
test('tenant, store, team, product, audit and tool isolation',async()=>{
  const c=plane({provider:async()=>({model_id:MODEL,text:'OK',tool:{kind:'bot',id:'seven',action:'pause'}})});
  assert.throws(()=>c.session({...owner,tenant_id:'b'}),forbidden);
  assert.throws(()=>c.ingest({...bot(),tenant_id:'b'}),forbidden);
  c.ingest(bot('seven',{store_ids:['7']}));
  c.ingest(bot('red',{team_ids:['red']}));
  c.ingest(bot('blue',{team_ids:['blue']}));
  const admin=c.session(owner,{adapter:true}),four=c.session(manager),red=c.session(lead);
  const path=await published(admin,'7');
  await admin('POST',path+'/evaluate',{target_id:'7',data:{x:0},observed_at:new Date().toISOString()});
  assert.equal((await four('GET','/home')).attention.length,0);
  assert.equal((await four('GET','/audit')).length,0);
  for(const verb of ['publish','rollback','remediate','exceptions','toggle','evaluate'])
    await assert.rejects(four('POST',path+'/'+verb,{target_id:'4'}),forbidden);
  await assert.rejects(four('PATCH',path,draft()),forbidden);
  await assert.rejects(four('POST','/standards',{...draft(),scope:{type:'global',ids:[]}}),forbidden);
  await assert.rejects(four('POST','/chief-of-staff/turn',{prompt:'Pause'}),forbidden);
  assert.deepEqual((await red('GET','/bots')).map(b=>b.bot_id),['red']);
  await assert.rejects(red('POST','/bots/blue/action',{action:'pause'}),forbidden);
  await assert.rejects(red('POST','/handoff/desk',{id:'bot-blue'}),forbidden);
  assert.deepEqual(await c.session({...owner,product_scopes:['vibe']})('GET','/bots'),[]);
  const limited=c.session({...manager,role:'observer'},{custom:{observer:['bots:read']}});
  await assert.rejects(limited('GET','/attention'),forbidden);
  assert.throws(()=>principal({...manager,role:'unknown'}),forbidden);
  assert.equal(can(principal(manager),'rbac:manage'),false);
});
test('AC-5.1 AC-5.2 AC-5.3 AC-5.4 AC-5.5 AC-5.6 adaptive modules, activation and tool gating',async()=>{
  for(const products of [[],['pulse'],['vibe'],['pulse','vibe']]){
    let prefix;
    const c=plane({manifest:{...manifest,products,standards:products,bots:products.length?[]:['qa']},
      provider:async p=>{prefix=p.prefix;return {model_id:MODEL,text:'done'};}});
    const call=c.session(owner);
    const h=await call('GET','/home');
    assert.ok(h.modules.included);
    assert.deepEqual(h.modules.standards,products);
    await call('POST','/chief-of-staff/turn',{prompt:'Brief me'});
    assert.equal(prefix.tools.standard.length>0,products.length>0);
    assert.equal(prefix.tools.bot.length>0,!products.length);
    const missing=['pulse','vibe'].find(x=>!products.includes(x));
    if(missing){
      assert.ok(!JSON.stringify(h).includes(missing));
      assert.match((await call('POST','/chief-of-staff/turn',{prompt:missing})).text,/outside/);
      c.provision({...manifest,revision:2});
      const fresh=c.session(owner);
      assert.ok((await fresh('GET','/home')).activated.includes(missing));
      await fresh('POST','/entitlements/dismiss');
      assert.deepEqual((await fresh('GET','/home')).activated,[]);
    }
  }
});
test('AC-1.1 official application names and shared model',()=>{
  const spec=JSON.parse(fs.readFileSync(path.join(__dirname,'../spec/service.blastospec'),'utf8'));
  assert.deepEqual(Object.values(spec.surfaces).map(x=>x.name),['Command Center','Command Center Mobile','Command Center Web']);
  assert.equal(spec.ai.model_id,MODEL);
});
test('subscription invalidation is scoped to the affected resource or private thread',async()=>{
  const c=plane({provider:async()=>({model_id:MODEL,text:'Summary'})});
  let notices=0;
  const unsubscribe=c.subscribe(manager,{},()=>notices++);
  c.ingest(bot('other',{store_ids:['7']}));
  await c.session(owner)('POST','/chief-of-staff/turn',{prompt:'Brief'});
  assert.equal(notices,0);
  c.ingest(bot());
  assert.equal(notices,1);
  await c.session(manager)('POST','/handoff/desk',{id:'bot-b'});
  assert.equal(notices,2);
  unsubscribe();
  c.ingest(bot());
  assert.equal(notices,2);
});
test('an in-flight tool cannot use a stale entitlement or a replaced resource',async()=>{
  for(const change of ['manifest','resource']){
    const c=plane({provider:async()=>{
      if(change==='manifest') c.provision({...manifest,revision:2,bots:[]});
      else c.ingest({...bot(),current_objective:'Replaced'});
      return {model_id:MODEL,text:'Pause',tool:{kind:'bot',action:'pause',id:'b'}};
    }});
    c.ingest(bot());
    await assert.rejects(c.session(manager)('POST','/chief-of-staff/turn',{prompt:'Pause'}),{status:409});
    assert.equal(c.snapshot().bots[0].status,'blocked');
    assert.deepEqual(c.snapshot().audit,[]);
  }
});
test('custom read-only chief cannot approve, inject consent or undo another user action',async()=>{
  const c=plane({provider:async()=>({model_id:MODEL,text:'Approve',tool:{kind:'bot',id:'b',action:'approve',input:{confirmed:true}}})});
  c.ingest({...bot(),status:'needs_approval'});
  const custom={review:['bots:read','bots:approve','chief_of_staff:tier0']};
  const restricted=c.session({...manager,user_id:'guest',role:'review'},{custom});
  await assert.rejects(restricted('POST','/chief-of-staff/turn',{prompt:'Approve'}),forbidden);
  const call=c.session(manager);
  const {confirmation}=await call('POST','/chief-of-staff/turn',{prompt:'Approve'});
  assert.equal(confirmation.tier,2);
  assert.equal((await call('GET','/attention')).length,1);
  const {undo}=await call('POST','/bots/b/action',{action:'pause'});
  await assert.rejects(restricted('POST','/undo',{id:undo}),forbidden);
});
test('team and product specific standards stay out of unauthorized home, handoff and conversation',async()=>{
  let context;
  const c=plane({provider:async p=>{context=p.context;return {model_id:MODEL,text:'Brief'};}});
  const red=c.session(lead);
  const {result}=await red('POST','/standards',{...draft(),scope:{type:'team',ids:['red']}});
  const id=result.standard_id;
  await assert.rejects(red('POST','/standards/'+id+'/publish'),forbidden);
  await red('POST','/handoff/desk',{standard_id:id});
  assert.equal((await red('GET','/attention'))[0].standard_id,id);
  const blue=c.session({...lead,team_ids:['blue']});
  await assert.rejects(blue('POST','/handoff/desk',{standard_id:id}),forbidden);
  await blue('POST','/chief-of-staff/turn',{prompt:'Status'});
  assert.deepEqual(context.standards,[]);
  assert.deepEqual(context.attention,[]);
  assert.deepEqual((await red('GET','/home')).history,[]);
  await assert.rejects(blue('PATCH','/standards/'+id,{severity:'critical'}),forbidden);
});
test('additive activation preserves context and desk pins, revocation removes both',async()=>{
  const c=plane({provider:async()=>({model_id:MODEL,text:'Summary'})});
  c.ingest(bot());
  const call=c.session(manager);
  await call('POST','/chief-of-staff/turn',{prompt:'Brief me'});
  await call('POST','/handoff/desk',{id:'bot-b'});
  c.provision({...manifest,revision:2,products:[...manifest.products,'extra']});
  const h=await c.session(manager)('GET','/home');
  assert.equal(h.history.length,1);
  assert.equal(h.attention[0].rank,0);
  c.provision({...manifest,revision:3,products:[],standards:[],bots:[]});
  const revoked=await c.session(manager)('GET','/home');
  assert.deepEqual(revoked.history,[]);
  assert.deepEqual(revoked.attention,[]);
});
test('checkpoint appends only new audit entries and survives a tenant restart',async()=>{
  const c=plane();
  c.ingest(bot());
  await c.session(manager)('POST','/bots/b/action',{action:'pause'});
  const {state,appended}=c.checkpoint(0);
  assert.equal(state.audit,undefined);
  assert.equal(appended.length,1);
  const restored=plane({state:{...state,audit:appended}});
  const dispatch=restored.nextDispatch();
  assert.equal(dispatch.record.id,appended[0].id);
  restored.acknowledge(dispatch.entry.id);
  assert.equal(restored.nextDispatch(),null);
  const call=restored.session(manager);
  await call('POST','/bots/b/action',{action:'resume'});
  assert.deepEqual(restored.checkpoint(1).appended.map(x=>x.action),['resume']);
  assert.deepEqual((await call('GET','/audit')).map(x=>x.action),['pause','resume']);
});
test('critical pause, expiry, rollback and exception consent bind to the authenticated surface',async()=>{
  let now=Date.now();
  const c=plane({now:()=>now});
  c.ingest({...bot(),critical:true});
  const call=c.session(manager);
  const {confirmation}=await call('POST','/bots/b/action',{action:'pause',tier:1});
  assert.equal(confirmation.tier,2);
  await assert.rejects(c.session(manager,{surface:'desktop'})('POST','/confirm',confirmation),forbidden);
  now+=300001;
  await assert.rejects(call('POST','/confirm',confirmation),forbidden);
  assert.equal((await call('GET','/bots'))[0].status,'blocked');
  const path=await published(call);
  await assert.rejects(call('POST',path+'/rollback'),{status:409});
  await assert.rejects(call('POST',path+'/exceptions',{target_id:'7'}));
  await assert.rejects(call('PATCH',path,{scope:{type:'store',ids:['7']}}));
});
test('Chief of Staff can author and queue an arbitrary rule but cannot self-confirm publication',async()=>{
  let tool={kind:'standard',action:'create',input:draft(),review:true};
  const c=plane({provider:async()=>({model_id:MODEL,text:'Review',tool})});
  const call=c.session(manager);
  const proposal=await call('POST','/chief-of-staff/turn',{prompt:'Draft and queue a limit'});
  const id=proposal.result.standard_id;
  assert.equal((await call('GET','/attention'))[0].standard_id,id);
  tool={kind:'standard',action:'publish',id,input:{confirmed:true}};
  const publish=await call('POST','/chief-of-staff/turn',{prompt:'Publish it'});
  assert.equal(publish.confirmation.tier,2);
  assert.equal((await call('GET','/standards'))[0].live,undefined);
  await call('POST','/confirm',publish.confirmation);
  assert.equal((await call('GET','/standards'))[0].live.state,'published');
});
