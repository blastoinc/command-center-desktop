'use strict';
const {principal,can,requireGrant,check,validId}=require('./rbac');
const {Gateway,MODEL,assertModel,usage}=require('./ai-gateway');
const ent=require('./entitlements');
const rules=require('./standards-engine');
const bots=require('./bot-control');
const safety=require('./safety-tiers');
const audit=require('./audit-log');
const sync=require('./sync-hub');
const presets=require('./presets/standards-presets');

const grants={create:'standards:author',edit:'standards:author',publish:'standards:publish',
  rollback:'standards:rollback',toggle:'standards:publish',evaluate:'standards:remediate',
  exceptions:'standards:exception',remediate:'standards:remediate',archive:'standards:publish'};
const read=r=>r.bot_id?'bots:read':'standards:read';
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const revision=()=>crypto.randomUUID();

class ControlPlane {
  #state;
  constructor({manifest,state,now=Date.now,provider,log,model=MODEL,wait}) {
    this.#state=structuredClone(state||{manifest:ent.validateManifest(manifest),bots:[],standards:[],audit:[],
      pins:[],pending:[],conversations:{},ledger:{},dismissed:[],outbox:[]});
    this.now=now;
    this.gateway=new Gateway({now,provider,model,log,wait,ledger:this.#state.ledger});
    this.hub=new sync.SyncHub();
  }
  // Trusted persistence and adapter boundary. Never expose these methods via IPC.
  snapshot(){return structuredClone(this.#state);}
  checkpoint(auditOffset){
    const {audit:entries,...state}=this.#state;
    check(Number.isSafeInteger(auditOffset)&&auditOffset>=0&&auditOffset<=entries.length);
    return structuredClone({state,appended:entries.slice(auditOffset)});
  }
  nextDispatch(){
    const entry=this.#state.outbox[0];
    if(!entry) return null;
    return structuredClone({entry,record:this.#state.audit.find(r=>r.id===entry.id)});
  }
  manifest(){return structuredClone(this.#state.manifest);}
  hasWork(){return this.#state.outbox.length>0;}
  acknowledge(id){this.#state.outbox=this.#state.outbox.filter(x=>x.id!==id);}
  changed(event){this.hub.emit(this.#state.manifest.tenant_id,event);}
  subscribe(identity,custom,receive) {
    const p=principal(identity,custom);
    const m=this.#state.manifest;
    check(p.tenant_id===m.tenant_id,403);
    return this.hub.subscribe(p.tenant_id,receive,({resource,key,admins})=>
      (!key||key===sync.contextKey(p,this.#state.manifest))&&(!admins||p.account)&&
      (!resource||can(p,read(resource),resource)&&ent.entitled(this.#state.manifest,resource)));
  }
  provision(m){ent.update(this.#state,m);this.changed();}
  ingest(input) {
    const s=this.#state;
    const bot=bots.normalize(input);
    check(ent.entitled(s.manifest,bot),403);
    s.bots=s.bots.filter(x=>x.bot_id!==bot.bot_id);
    s.bots.push({...bot,revision:revision()});
    this.changed({resource:bot});
  }
  session(identity,{surface='web',locale='en',custom={},adapter=false}={}) {
    const s=this.#state;
    const p=principal(identity,custom);
    check(s.manifest.tenant_id===p.tenant_id && ['web','mobile','desktop','carplay'].includes(surface),403);
    const t=locale==='es'?require('./locales/es.json'):require('./locales/en.json');
    const key=sync.contextKey(p,s.manifest);
    const visible=r=>r&&ent.entitled(s.manifest,r)&&can(p,read(r),r);
    const modules=()=>ent.modules(s.manifest,p);
    const roster=()=>s.bots.filter(visible);
    const standards=()=>s.standards.filter(r=>visible(r)&&!r.archived).map(r=>rules.view(r,this.now()));
    const resource=(kind,id)=>(kind==='bot'?s.bots:s.standards)
      .find(r=>(r.bot_id||r.standard_id)===id&&!r.archived&&visible(r));
    const pins=()=>s.pins.filter(x=>x.key===key&&resource(x.kind,x.resource_id));
    const attention=(rows=standards())=>{
      if(!can(p,'attention:read')) return [];
      const issues=roster().map(bots.attention).filter(Boolean);
      for(const r of rows) for(const d of r.drift) if(d.status==='hard_drift')
        issues.push({id:'rule-'+r.standard_id+'.'+d.target_id,standard_id:r.standard_id,
          target_id:d.target_id,reason:d.status,title:r.live.name,severity:r.live.severity,rank:3});
      const pinned=pins();
      return [...pinned.map(({key,command,...item})=>item),
        ...issues.filter(i=>!pinned.some(x=>x.source===i.id))].sort((a,b)=>a.rank-b.rank);
    };
    const tools=()=>!modules().chief?{}:Object.fromEntries([['bot',bots.actions],['standard',grants]].map(([kind,map])=>
      [kind,Object.keys(map).filter(a=>a!=='evaluate'&&can(p,map[a])
        && (kind==='bot'?modules().bots:modules().standards.length)
        && can(p,'chief_of_staff:tier'+safety.classify(a,{})))]));
    const home=()=>{
      const m=modules(), a=s.activation;
      const activated=a&&!s.dismissed.includes(key)?
        [...new Set([...a.products.filter(x=>m.products.includes(x)),...a.standards.filter(x=>m.standards.includes(x)),
          ...(a.bots.length&&m.bots?['bots']:[])])]:[];
      const rows=standards();
      return {me:p,modules:m,attention:attention(rows),bots:roster(),standards:rows,activated,
        warnings:p.account?usage(s.manifest,s.ledger,this.now()).warnings:[],
        summary:Object.fromEntries(m.standards.map(x=>[x,rules.summary(rows.filter(r=>r.product===x))])),
        history:m.chief?s.conversations[key]?.slice(-40)||[]:[],
        presets:can(p,'standards:author')?presets.filter(x=>m.standards.includes(x.product)):[],
        schema:m.standards.length?rules.schema:undefined};
    };
    const save=(command,before,after,tier)=>{
      const {kind,action,input}=command;
      const list=kind==='bot'?s.bots:s.standards;
      if(after) after.revision=revision();
      if(!before) list.push(after);
      else if(!after) list.splice(list.indexOf(before),1);
      else list[list.indexOf(before)]=after;
      const id=audit.append(s,p,surface,tier,action,before,after,this.now(),input);
      if(kind==='bot'||['publish','rollback','toggle','remediate','exceptions','archive'].includes(action))
        s.outbox.push({id,kind,action,input,resource_id:command.id,revision:after?.revision});
      s.pins=s.pins.filter(x=>x.kind!==kind||x.resource_id!==command.id||
        action==='evaluate'&&x.target_id!==input.target_id);
      this.changed({resource:after||before});
      return {result:after,audit_id:id,undo:tier===1&&action!=='undo'?id:undefined};
    };
    const execute=(command,consent)=>{
      const {kind,id,action,input,chief}=command;
      check(['bot','standard'].includes(kind)&&input&&typeof input==='object');
      const map=kind==='bot'?bots.actions:grants;
      check(typeof action==='string'&&Object.hasOwn(map,action));
      const create=action==='create';
      const r=create?rules.create(p,input):resource(kind,id);
      check(visible(r),403);
      requireGrant(p,map[action],r);
      if(action==='evaluate') check(adapter&&!chief,403);
      if(action==='remediate'||action==='exceptions') rules.target(r,input.target_id);
      if(action==='publish') check(r.draft,409);
      if(action==='rollback') check(r.history.filter(v=>v.state==='published').length>1,409);
      if(action==='toggle') check(typeof input.enabled==='boolean');
      if(kind==='bot') bots.act(r,{action,note:input.note});
      const tier=safety.classify(action,r);
      if(chief) requireGrant(p,'chief_of_staff:tier'+tier,r);
      const now=this.now();
      if(consent) check(consent.revision===r.revision,409);
      if(tier===2 && surface==='carplay') {
        requireGrant(p,'attention:act');
        requireGrant(p,'attention:read');
        const pin=sync.handoff(s,key,{kind,resource_id:id,command,revision:r.revision,
          title:r.display_name||r.draft?.name||r.live?.name,reason:'parked'},true);
        this.changed({key});
        return {...pin,text:t.parked};
      }
      if(!consent&&(tier===2||tier===1&&surface==='carplay'))
        return safety.challenge(s,key,command,r,tier,surface,now);
      const next=structuredClone(r);
      if(kind==='bot') return save(command,r,bots.act(r,{action,note:input.note}),tier);
      switch(action) {
        case 'create':case 'edit':rules.draft(next,input,locale);break;
        case 'publish':case 'rollback':rules.publish(next,p,action==='rollback',now);break;
        case 'toggle':check(typeof input.enabled==='boolean');next.enabled=input.enabled;break;
        case 'evaluate':rules.observe(next,input,now);break;
        case 'exceptions':rules.exception(next,p,input,now);break;
        case 'archive':next.archived=true;next.enabled=false;break;
        case 'remediate':
          rules.target(next,input.target_id);
          next.remediation={target_id:input.target_id,version:r.live.version,status:'queued',
            queued_at:new Date(now).toISOString()};
          break;
      }
      return save(command,create?null:r,next,tier);
    };
    const undo=id=>{
      const e=s.audit.find(x=>x.id===id&&x.actor===p.user_id&&x.tier===1&&x.action!=='undo');
      check(e&&visible(e.after),403);
      const kind=e.after.bot_id?'bot':'standard';
      const rid=e.after.bot_id||e.after.standard_id;
      const r=resource(kind,rid);
      check(r&&same(r,e.after),409);
      requireGrant(p,(kind==='bot'?bots.actions:grants)[e.action],r);
      check(surface!=='carplay',403);
      const next=structuredClone(e.before);
      if(next&&kind==='standard') next.history=r.history;
      return save({kind,id:rid,action:'undo',input:{id}},r,next,1);
    };
    const desk=(id,standard_id)=>{
      requireGrant(p,'attention:read');
      if(standard_id){
        const r=resource('standard',standard_id);
        check(r,403);
        const pin=sync.handoff(s,key,{kind:'standard',resource_id:standard_id,standard_id,
          title:(r.draft||r.live).name,reason:'inspect'});
        this.changed({key});
        return pin;
      }
      const item=attention().find(x=>x.id===id&&x.rank>0);
      check(item,403);
      const pin=sync.handoff(s,key,{...item,source:item.id,kind:item.bot_id?'bot':'standard',
        resource_id:item.bot_id||item.standard_id});
      this.changed({key});
      return pin;
    };
    const unowned=prompt=>['pulse','vibe','php_pos','blastoclean'].some(x=>!modules().products.includes(x)
      && new RegExp('\\b'+x.replace('_','[ _]?')+'\\b','i').test(prompt));
    const turn=async input=>{
      requireGrant(p,'chief_of_staff:tier0');
      assertModel(this.gateway.model);
      for(const k of ['model','model_id','ASTRA_MODEL_ID']) if(Object.hasOwn(input,k)) assertModel(input[k]);
      check(bots.brief(input.prompt));
      const h=structuredClone(home());
      if(unowned(input.prompt)) return {text:t.unowned};
      const previousWarnings=usage(s.manifest,s.ledger,this.now()).warnings.length;
      const answer=await this.gateway.run(s.manifest,{kind:'conversation',prompt:input.prompt,locale,surface,
        voice:input.voice===true,prefix:{tenant_id:p.tenant_id,modules:h.modules,tools:tools(),
          instructions:'Brief blockers, decisions, drift, then outcomes. Clarify ambiguity. Propose one tool {kind,action,id,input}. Never claim execution. Stay within workspace.'},
        context:{attention:h.attention.slice(0,20),bots:h.bots.slice(0,30).map(b=>({
            id:b.bot_id,name:b.display_name,status:b.status,objective:b.current_objective,
            blocker:b.blocker_summary,pending:b.pending_approvals,stores:b.store_ids,teams:b.team_ids,
            recent_outcomes:b.recent_outcomes.slice(-2).map(o=>o.summary)})),
          standards:h.standards.slice(0,25).map(({standard_id,product,scope,live,drift,draft})=>({standard_id,product,scope,
            name:live?.name||draft?.name,version:live?.version,drift:drift.slice(0,5),changes:draft?.change_summary})),
          conversation:sync.compact(h.history)}});
      check(key===sync.contextKey(p,s.manifest),409);
      if(usage(s.manifest,s.ledger,this.now()).warnings.length>previousWarnings) this.changed({admins:true});
      if(answer.error) return answer;
      if(unowned(answer.text)) return {text:t.unowned};
      const {tool,text}=answer;
      let result={};
      if(tool) {
        if(tool.kind==='desk') result=desk(tool.id);
        else {
          check(['bot','standard'].includes(tool.kind)&&tools()[tool.kind].includes(tool.action),403);
          if(tool.action!=='create'){
            const shown=(tool.kind==='bot'?h.bots:h.standards).find(r=>(r.bot_id||r.standard_id)===tool.id);
            check(shown,403);
            check(resource(tool.kind,tool.id)?.revision===shown.revision,409);
          }
          result=execute({kind:tool.kind,id:tool.id,action:tool.action,input:tool.input||{},chief:true});
        }
      }
      if(tool?.action==='create'&&tool.review===true&&result.result&&can(p,'attention:read'))
        desk(null,result.result.standard_id);
      sync.record(s,key,{prompt:input.prompt,text:result.text||text,undo:result.undo,surface,at:this.now()});
      this.changed({key});
      return {text,...result};
    };
    const route=async(method,path,body={})=>{
      check(key===sync.contextKey(p,s.manifest),403);
      const input=structuredClone(body);
      check(input&&typeof input==='object'&&!Array.isArray(input));
      if(input.tenant_id!==undefined) check(input.tenant_id===p.tenant_id,403);
      if(method==='GET') switch(path) {
        case '/home':return home();
        case '/rbac/me':return p;
        case '/capabilities':return {...modules(),tools:tools(),model_id:MODEL};
        case '/entitlements':requireGrant(p,'entitlements:read');return {...modules(),package_tier:s.manifest.package_tier};
        case '/bots':requireGrant(p,'bots:read');return roster();
        case '/standards':requireGrant(p,'standards:read');return standards();
        case '/attention':requireGrant(p,'attention:read');return attention();
        case '/audit':return audit.query(s,p);
      }
      if(method==='POST') switch(path) {
        case '/chief-of-staff/turn':return turn(input);
        case '/confirm':{
          const item=safety.consume(s,key,input.id,surface,input.spoken,this.now());
          return execute(item.command,item);
        }
        case '/undo':return undo(input.id);
        case '/handoff/dismiss':{
          requireGrant(p,'attention:read');
          const pin=pins().find(x=>x.id===input.id);
          check(pin,403);
          s.pins.splice(s.pins.indexOf(pin),1);
          this.changed({key});
          return {};
        }
        case '/handoff/desk':return desk(input.id,input.standard_id);
        case '/entitlements/dismiss':if(!s.dismissed.includes(key)) s.dismissed.push(key);this.changed({key});return {};
        case '/standards':return execute({kind:'standard',action:'create',input});
      }
      const [,group,id,action,extra]=path.split('/');
      check(extra===undefined&&typeof id==='string',404);
      if(group==='bots'&&method==='POST'&&action==='action')
        return execute({kind:'bot',id,action:input.action,input:{note:input.note}});
      if(group==='standards'&&validId(id)){
        if(method==='PATCH'&&!action) return execute({kind:'standard',id,action:'edit',input});
        if(method==='POST'&&action&& !['edit','create'].includes(action))
          return execute({kind:'standard',id,action,input});
      }
      if(group==='attention'&&method==='POST'&&action==='resolve') {
        requireGrant(p,'attention:act');
        const item=attention().find(x=>x.id===id);
        check(item,403);
        const pin=pins().find(x=>x.id===id);
        if(pin?.parked) {
          check(surface!=='carplay'&&pin.revision===resource(pin.kind,pin.resource_id)?.revision,409);
          return execute(pin.command);
        }
        if(item.bot_id) check(['approve','reject','resolve'].includes(input.action||'resolve'));
        if(item.bot_id) return execute({kind:'bot',id:item.bot_id,action:input.action||'resolve',input});
        return execute({kind:'standard',id:item.standard_id,action:'remediate',input:{target_id:item.target_id}});
      }
      check(false,404);
    };
    return async(...args)=>structuredClone(await route(...args));
  }
}
module.exports={ControlPlane};
