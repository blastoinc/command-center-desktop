'use strict';
// Shared progressive disclosure controls for both browser and sandboxed desktop.
globalThis.createPanels = function createPanels(root,call,refresh,getHome,translate) {
  const t=translate;
  let dismissed;
  const can=permission=>getHome().me.permissions.includes(permission);
  function el(tag,text,attrs={}) {
    const node=Object.assign(document.createElement(tag),attrs);
    if(text!=null) node.textContent=text;
    return node;
  }
  const btn=(key,action)=>el('button',t(key),{type:'button',className:'btn btn-secondary',onclick:action});
  const raw=data=>el('pre',JSON.stringify(data,null,2));
  const markdown=text=>typeof markdownView==='function'?markdownView(text):el('p',text);
  const label=(key,field)=>{
    const l=el('label',t(key));l.append(field);return l;
  };
  function details(key,...nodes) {
    const box=el('details');
    box.append(el('summary',t(key)),...nodes);
    return box;
  }
  function panel(title,...nodes) {
    const done=dismissed;dismissed=undefined;done?.();
    root.hidden=false;
    root.replaceChildren(btn('close',close),el('h2',title),...nodes);
    root.scrollTop=0;
    root.querySelector('button')?.focus();
  }
  function close(){
    root.hidden=true;root.replaceChildren();
    const done=dismissed;dismissed=undefined;done?.();
  }
  // Runs once when the current panel closes or gives way to another one.
  function onDismiss(callback){dismissed=callback;}
  function failed(){root.hidden=false;root.prepend(el('p',t('invalid'),{role:'alert'}));}
  function blocked(reply) {
    const message=t('trust_error_'+reply.code);
    panel(t('trust_title'),el('p',message===('trust_error_'+reply.code)?t('invalid'):message),
      reply.mfa?el('p',t('trust_mfa')):null,btn('trust_open',()=>call('trust','open')));
  }
  function shown(value) {
    if(value==null||value==='') return '';
    if(Array.isArray(value)) return value.map(shown).filter(Boolean).join(', ');
    if(typeof value==='object') return Object.values(value).map(shown).filter(Boolean).join(', ');
    return String(value);
  }
  function reviewDetails(scope,impact={}) {
    const nodes=[];
    const where=scope?.type?[t(scope.type),shown(scope.ids)].filter(Boolean).join(' '):shown(scope);
    if(where) nodes.push(el('p',t('scope')+' · '+where));
    for(const [key,value] of Object.entries(impact)) {
      if(key==='action'||value==null||value==='') continue;
      const text=shown(value);
      if(!text) continue;
      const label=t(key);
      nodes.push(el('p',label===key?text:label+' · '+text));
    }
    return nodes;
  }
  function trust() {
    panel(t('trust_title'),el('p',t('trust_hint')),btn('trust_open',()=>call('trust','open')));
  }
  async function run(path,input={},method='POST') {
    try {
      root.hidden=false;
      if(!root.querySelector('[role=status]')) root.append(el('p',t('trust_loading'),{role:'status'}));
      const reply=await call(method,path,input);
      if(reply.ok===false) {
        blocked(reply);
        return;
      }
      if(reply.confirmation) {
        const {id,scope,impact}=reply.confirmation;
        panel(t('review'),el('h3',t(impact.action)),...reviewDetails(scope,impact),
          btn('confirm',()=>run('/confirm',{id})),btn('cancel',close));
        return;
      }
      await refresh();
      if(reply.text) panel(path==='/chief-of-staff/turn'?t('chief'):t('saved'),markdown(reply.text));
      else panel(t('saved'));
      if(reply.undo) root.append(btn('undo',()=>run('/undo',{id:reply.undo})));
      if(reply.retry) root.append(btn('retry',()=>run(path,input,method)));
    } catch {failed();}
  }
  function audit(id) {
    return btn('audit',async()=>{
      try{
        const entries=await call('GET','/audit');
        panel(t('audit'),raw(entries.filter(e=>[e.before,e.after].some(r=>r&&(r.standard_id||r.bot_id)===id))));
      }catch{failed();}
    });
  }
  function bot(b) {
    const note=el('textarea',null,{placeholder:t('note')});
    panel(b.display_name,el('strong',t(b.status)),el('p',b.current_objective),
      el('p',b.blocker_summary),el('p',t('needs_approval')+' · '+b.pending_approvals));
    if(can('bots:approve')||can('bots:direct')) root.append(note);
    const add=action=>root.append(btn(action,()=>run('/bots/'+b.bot_id+'/action',{action,note:note.value})));
    if(can('bots:direct')){
      add('direct');add('redirect');
      if(['blocked','error'].includes(b.status)) add('resolve');
    }
    if(can('bots:approve')&&(b.pending_approvals||b.status==='needs_approval')){add('approve');add('reject');}
    if(can('bots:pause')) add(b.status==='paused'?'resume':'pause');
    root.append(details('inspect',raw(b.recent_outcomes),...(can('audit:read')?[audit(b.bot_id)]:[])));
  }
  async function batch(pending,action){
    try {
      const checks=[];
      for(const b of pending) {
        const path='/bots/'+b.bot_id+'/action';
        const result=await call('POST',path,{action});
        if(result.ok===false) {
          blocked(result);
          return;
        }
        if(result.confirmation?.tier!==2) throw Error();
        checks.push(result.confirmation);
      }
      panel(t('review')+' · '+t(action));
      for(const check of checks) root.append(el('h3',check.impact.name),...reviewDetails(check.scope,check.impact));
      const confirm=btn('confirm',async()=>{
        confirm.disabled=true;
        try{
          while(checks.length){
            const {id}=checks[0];
            const reply=await call('POST','/confirm',{id});
            if(reply.ok===false) {
              blocked(reply);
              root.append(el('p',t('remaining')+' · '+checks.map(x=>x.impact.name).join(', ')));
              await refresh();
              return;
            }
            checks.shift();
          }
          panel(t('saved'));
        }catch{
          panel(t('invalid'),el('p',t('remaining')+' · '+checks.map(x=>x.impact.name).join(', ')));
        }
        await refresh();
      });
      root.append(confirm,btn('cancel',close));
    } catch {failed();}
  }
  function roster(){
    const bots=getHome().bots;
    panel(t('bots'),...bots.map(b=>btn(b.display_name+' · '+t(b.status),()=>bot(b))));
    const pending=bots.filter(b=>b.status==='needs_approval'||b.pending_approvals);
    if(can('bots:approve')&&pending.length>1){
      const selected=new Set();
      const review=action=>{if(selected.size) batch([...selected],action);};
      const rows=pending.map(b=>{
        const field=el('input',null,{type:'checkbox'});
        field.onchange=()=>field.checked?selected.add(b):selected.delete(b);
        return label(b.display_name,field);
      });
      root.append(details('batch',...rows,btn('approve',()=>review('approve')),btn('reject',()=>review('reject'))));
    }
  }
  function select(options,value) {
    const field=el('select');
    for(const v of options) field.append(el('option',t(v),{value:v,selected:v===value}));
    return field;
  }
  function condition(schema,node={},depth=0) {
    const box=el('fieldset');
    const group=schema.groups.find(key=>Object.hasOwn(node,key));
    const modes={simple:'simple',all:'matchAll',any:'matchAny',not:'negate'};
    const mode=el('select');
    for(const [value,key] of Object.entries(modes))
      mode.append(el('option',t(key),{value,selected:value===group}));
    const body=el('div');
    box.append(label('conditions',mode),body);
    let read;
    function draw() {
      body.replaceChildren();
      if(mode.value==='simple') {
        const field=el('input',null,{value:node.field||''});
        const op=select(schema.operators,node.op);
        const value=el('input',null,{value:JSON.stringify(node.value??true)});
        body.append(label('field',field),label('op',op),label('value',value));
        read=()=>({field:field.value,op:op.value,value:JSON.parse(value.value)});
        return;
      }
      const children=el('div');
      body.append(children);
      const nested=[];
      function add(child){
        if(depth>=9) return;
        const item=condition(schema,child,depth+1);
        nested.push(item);
        children.append(item.box);
        if(mode.value!=='not') item.box.append(btn('remove',()=>{
          nested.splice(nested.indexOf(item),1);
          item.box.remove();
        }));
      }
      if(mode.value==='not') add(node.not);
      else {
        (node[mode.value]||[{}]).forEach(add);
        body.append(btn('add',()=>add({})));
      }
      read=()=>({[mode.value]:mode.value==='not'?nested[0].read():nested.map(item=>item.read())});
    }
    mode.onchange=draw;
    draw();
    return {box,read:()=>read()};
  }
  function editor(product,row,example) {
    const {me,schema,presets}=getHome();
    const base=example||row?.draft||row?.live||{};
    const rule=base.rules_payload;
    const name=el('input',null,{value:base.name||''});
    const description=el('textarea',base.description);
    const severity=select(schema.severity,base.severity||'warn');
    const mode=select(schema.enforcement_mode,base.enforcement_mode||'warn');
    const allowed=me.store_ids.length?['store']:me.team_ids.length?['team']:schema.scope;
    const applies=select(allowed,row?.scope.type);
    const targets=el('input',null,{value:(row?.scope.ids||[...me.store_ids,...me.team_ids]).join(',')});
    applies.disabled=targets.disabled=!!row;
    const builder=condition(schema,rule);
    panel(t(product)+' · '+t(row?'edit':'create'));
    if(!row) for(const ex of presets.filter(e=>e.product===product))
      root.append(btn(t('preset')+' · '+ex.name,()=>editor(product,null,ex)));
    root.append(label('name',name),label('description',description),label('severity',severity),
      label('mode',mode),label('scope',applies),label('targets',targets),
      builder.box,btn('create',()=>{
        try{
          const rules_payload=builder.read();
          run('/standards'+(row?'/'+row.standard_id:''),{name:name.value,description:description.value,product,
            severity:severity.value,enforcement_mode:mode.value,rules_payload,
            scope:{type:applies.value,ids:targets.value.split(',').map(x=>x.trim()).filter(Boolean)}},row?'PATCH':'POST');
        }catch{failed();}
      }));
  }
  function rule(r) {
    const path='/standards/'+r.standard_id+'/';
    panel((r.draft||r.live).name,el('p',t(r.product)+' · '+t(r.scope.type)+' '+r.scope.ids.join(', ')),
      el('p',r.live?.version||t('draft')),el('p',(r.draft||r.live).description));
    if(r.draft) root.append(el('p',r.draft.change_summary));
    if(can('standards:author')) root.append(btn('edit',()=>editor(r.product,r)));
    if(can('standards:publish')) {
      if(r.draft) root.append(btn('publish',()=>run(path+'publish')));
      root.append(btn(r.enabled?'disable':'enable',()=>run(path+'toggle',{enabled:!r.enabled})),
        btn('archive',()=>run(path+'archive')));
    }
    if(can('standards:rollback')&&r.history.filter(v=>v.state==='published').length>1)
      root.append(btn('rollback',()=>run(path+'rollback')));
    for(const d of r.drift){
      const {target_id}=d;
      root.append(el('h3',target_id+' · '+t(d.status)),raw(d.fields));
      if(can('standards:remediate')) root.append(btn('remediate',()=>run(path+'remediate',{target_id})));
      if(can('standards:exception')){
        const reason=el('input'),expiry=el('input',null,{type:'datetime-local'});
        root.append(details('exceptions',label('reason',reason),label('expiry',expiry),
          btn('exceptions',()=>run(path+'exceptions',{reason:reason.value,expires_at:expiry.value?
            new Date(expiry.value).toISOString():'',target_id}))));
      }
    }
    root.append(details('changes',raw(r.history),raw(r.exceptions),...(can('audit:read')?[audit(r.standard_id)]:[])));
  }
  function standards(product) {
    const h=getHome();
    panel(t(product)+' · '+t('standards'));
    for(const [key,n] of Object.entries(h.summary[product]))
      root.append(el('p',t(key)+' · '+(n??'–')+(key==='compliant'&&n!==null?'%':'')));
    if(can('standards:author')) root.append(btn('create',()=>editor(product)));
    for(const r of h.standards.filter(x=>x.product===product))
      root.append(btn((r.draft||r.live).name+' · '+(r.live?.version||t('draft')),()=>rule(r)));
  }
  function item(i) {
    const h=getHome();
    if(i.parked) {
      panel(t('parked'),el('p',i.title));
      if(can('attention:act')) root.append(btn('review',()=>run('/attention/'+i.id+'/resolve')));
    } else if(i.bot_id) bot(h.bots.find(b=>b.bot_id===i.bot_id));
    else rule(h.standards.find(r=>r.standard_id===i.standard_id));
    if(i.rank===0) root.append(btn('dismiss',()=>run('/handoff/dismiss',{id:i.id})));
  }
  function history(){
    panel(t('history'),...getHome().history.flatMap(x=>[el('strong',x.prompt),markdown(x.text),...(x.undo?[btn('undo',()=>run('/undo',{id:x.undo}))]:[])]));
  }
  function voice(locale) {
    const Speech=window.SpeechRecognition||window.webkitSpeechRecognition;
    if(!Speech) return failed();
    const recognition=new Speech();
    recognition.lang=locale;
    recognition.onresult=e=>run('/chief-of-staff/turn',{voice:true,prompt:e.results[0][0].transcript});
    recognition.onerror=failed;
    recognition.start();
  }
  return {trust,run,item,standards,roster,history,voice,close,onDismiss,failed,panel};
};
