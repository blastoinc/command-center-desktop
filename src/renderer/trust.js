'use strict';

globalThis.createTrustPanels = function createTrustPanels({root,call,t,panel,el,btn,label,details,raw,select}) {
  const api=(op,input)=>call('trust',op,input);
  const metrics=['spend_usd','tokens','tool_calls','outbound_actions'];
  const surfaces=['api','web','desktop','mobile','admin','carplay','worker','pulse','vibe'];
  const risks=['read','write_reversible','high_risk'];
  const tr=key=>{
    const value=t('trust_'+key);
    return value==='trust_'+key?key:value;
  };
  const decision=value=>value==='deny'?tr('denied'):tr(value);
  const button=(key,fn)=>btn('trust_'+key,fn);
  const field=(key,input)=>label('trust_'+key,input);
  const text=(...parts)=>el('p',parts.filter(x=>x!=null&&x!=='').join(' · '));
  const input=(attrs={})=>el('input',null,attrs);
  const reason=()=>input({maxLength:1000});
  const number=n=>n.toLocaleString(document.documentElement.lang,{maximumFractionDigits:6});
  const time=date=>new Date(date).toLocaleString(document.documentElement.lang);
  const choice=keys=>{
    const control=select(keys);
    for(const option of control.options) option.textContent=option.value?tr(option.value):tr('any');
    return control;
  };
  let flags={},poll;
  function open(key) {
    const back=button('title',menu);
    const content=el('div',null,{className:'trust'});
    panel(tr(key),back,content);
    return content;
  }
  function problem(data) {
    const code='trust_error_'+data.code;
    const box=el('div',null,{role:'alert'});
    box.append(text(t(code)===code?t('invalid'):t(code),data.mfa?tr('mfa'):'',data.metric?tr(data.metric):''));
    if(data.headroom||data.alerts||data.frozen) {
      const limits=el('div');
      box.append(limits);
      usage(limits,data);
    }
    return box;
  }
  // Keep edits and focus intact on failure. Never attach a late result to a different panel.
  async function perform(box,op,params,done) {
    const status=el('div',tr('loading'),{role:'status'});
    box.querySelector(':scope > [role=status]')?.remove();
    box.append(status);
    const buttons=[...box.querySelectorAll('button:enabled')];
    for(const b of buttons) b.disabled=true;
    try {
      const result=await api(op,params);
      if(!status.isConnected) return;
      if(!result.ok) status.replaceChildren(problem(result));
      else {
        status.textContent=result.saved===false?'':t('saved');
        done?.(result);
      }
    } catch {
      status.replaceChildren(problem({code:'unavailable'}));
    } finally {
      for(const b of buttons) b.disabled=false;
    }
  }
  function watch(box,op,params,draw,onFailure=()=>{}) {
    let loading=false;
    poll=async()=>{
      if(!box.isConnected||loading) return;
      loading=true;
      try {
        const result=await api(op,params);
        if(!box.isConnected) return;
        if(result.ok) draw(result);
        else {onFailure();box.replaceChildren(problem(result));}
      } catch {onFailure();box.replaceChildren(problem({code:'unavailable'}));}
      finally {loading=false;}
    };
    poll();
  }
  function approval(a,retry) {
    const box=el('article'),note=reason();
    box.append(el('h3',a.action),text(tr(a.risk_tier),time(a.created_at)),
      text(tr('actor'),a.actor||a.user,tr('surface'),tr(a.surface)),text(t('reason'),a.reason||tr('none')),
      el('strong',tr('preview')),raw(a.preview));
    if(a.status==='pending'&&flags.approvals) {
      const decide=op=>perform(box,op,{id:a.id,reason:note.value},()=>{
        box.replaceChildren(text(a.action,tr(op==='approve'?'approved':'denied')));
        if(op==='approve'&&retry) box.append(btn('retry',event=>{
          event.currentTarget.disabled=true;
          retry(a.id);
        }));
      });
      box.append(label('reason',note),btn('approve',()=>decide('approve')),button('deny',()=>decide('deny')));
    }
    return box;
  }
  function blocked(reply,retry) {
    const box=el('div',null,{className:'trust'});
    panel(tr('title'),box);
    box.append(problem(reply));
    if(reply.approval&&flags.approvals) box.append(approval(reply.approval,retry));
  }
  function approvals() {
    const box=open('approvals');
    perform(box,'approvals',{},({approvals})=>{
      box.replaceChildren(...approvals.map(a=>approval(a)));
      if(!approvals.length) box.append(text(t('clear')));
    });
  }
  function usage(box,{headroom=[],alerts=[],frozen}) {
    box.replaceChildren(el('h3',tr('usage')));
    if(frozen) box.append(el('strong',tr('frozen'),{role:'alert'}));
    for(const row of [...alerts,...headroom]) {
      const {scope,bot_id,period,date,metric,used,limit,remaining,threshold}=row;
      const line=text(tr(scope),bot_id,tr(period),date,tr(metric),number(used)+' / '+(limit==null?tr('unlimited'):number(limit)),
        threshold?(threshold/100).toLocaleString(document.documentElement.lang,{style:'percent'}):remaining===0?tr('frozen'):'');
      if(threshold||remaining===0) line.className='warning';
      box.append(line);
    }
  }
  function caps() {
    const box=open('caps');
    perform(box,'caps',{},({policies})=>{
      const scope=choice(['user','tenant','bot']),bot=input({required:true}),botLabel=field('bot_id',bot);
      const editor=el('div'),windows=el('div');
      const draw=()=>{
        editor.replaceChildren();
        windows.replaceChildren();
        botLabel.hidden=scope.value!=='bot';
        const bot_id=botLabel.hidden?undefined:bot.value;
        if(!botLabel.hidden&&!bot_id) {poll=null;return;}
        const policy=policies.find(p=>p.scope===scope.value&&(scope.value!=='bot'||p.bot_id===bot_id));
        const form=el('form');
        form.append(text(tr('limits')));
        for(const period of ['daily','monthly']) {
          const group=el('fieldset');
          group.append(el('legend',tr(period)));
          for(const key of metrics) group.append(field(key,input({name:period+key,type:'number',min:0,
            step:key==='spend_usd'?'0.000001':'1',placeholder:tr('unlimited'),value:policy?.[period][key]??''})));
          form.append(group);
        }
        form.append(el('button',tr('save'),{type:'submit'}));
        form.onsubmit=event=>{
          event.preventDefault();
          const body={scope:scope.value,bot_id,daily:{},monthly:{}};
          for(const period of ['daily','monthly']) for(const key of metrics) {
            const control=form.elements.namedItem(period+key);
            if(control.value!=='') body[period][key]=control.valueAsNumber;
          }
          perform(form,'saveCaps',body,({policy})=>{
            policies.unshift(policy);
            poll?.();
          });
        };
        editor.append(form);
        const live=el('div');
        windows.append(live);
        watch(live,'usage',{bot_id},data=>usage(live,data));
      };
      scope.onchange=draw;
      bot.onchange=draw;
      bot.oninput=()=>{editor.replaceChildren();windows.replaceChildren();};
      box.replaceChildren(label('scope',scope),botLabel);
      for(const policy of policies.filter(p=>p.scope==='bot')) {
        box.append(el('button',policy.bot_id,{type:'button',onclick:()=>{
          scope.value='bot';bot.value=policy.bot_id;draw();
        }}));
      }
      box.append(windows,editor);
      draw();
    });
  }
  function audit() {
    const box=open('audit');
    const fields={q:input(),actor:input(),bot:input(),tenant:input(),action:input(),surface:choice(['',...surfaces]),
      risk_tier:choice(['',...risks]),from:input({type:'datetime-local'}),to:input({type:'datetime-local'}),
      limit:input({type:'number',min:1,max:1000,value:100})};
    const results=el('div');
    function search(format) {
      const query={format};
      for(const [key,control] of Object.entries(fields)) {
        if(!control.reportValidity()) return;
        if(control.value) query[key]=key==='from'||key==='to'?new Date(control.value).toISOString():
          key==='limit'?control.valueAsNumber:control.value;
      }
      if(format) return perform(box,'export',query);
      results.replaceChildren();
      perform(box,'audit',query,({entries})=>{
        box.querySelector(':scope > [role=status]').remove();
        if(!entries.length) results.append(text(tr('none')));
        for(const entry of entries) {
          const {id,at,action,actor,tenant,bot_id,task_id,surface,risk_tier,inputs,outputs,canUndo}=entry;
          const row=el('article');
          row.append(el('h3',action),text(time(at),tr(risk_tier),decision(entry.decision)),
            text(tr('actor'),actor,tr('surface'),tr(surface)),text(tr('tenant'),tenant,bot_id,task_id),
            details('inspect',text(id),el('strong',tr('inputs')),raw(inputs),el('strong',tr('outputs')),raw(outputs)));
          if(flags.undo&&canUndo) {
            const undoButton=btn('undo',()=>perform(row,'undo',{id},data=>undoButton.replaceWith(text(tr('undone'),data.audit_id))));
            row.append(undoButton);
          }
          results.append(row);
        }
      });
    }
    box.append(field('q',fields.q),details('trust_filters',...Object.entries(fields).slice(1).map(([k,v])=>field(k,v))),
      button('search',()=>search()),button('json',()=>search('json')),button('csv',()=>search('csv')),results);
    search();
  }
  function connectors() {
    const box=open('connectors');
    box.append(text(flags.secret_redaction?tr('redaction'):tr('noRedaction')));
    if(!flags.scoped_leases) return;
    const form=el('form'),list=el('div');
    const fields={bot_id:input({required:true}),task_id:input({required:true}),store_id:input(),org_id:input(),
      scopes:input({required:true,placeholder:tr('scopeExample')}),
      ttl_seconds:input({type:'number',min:1,max:900,value:300,required:true})};
    form.append(text(tr('leaseHint')),...Object.entries(fields).map(([k,v])=>field(k,v)),
      el('button',tr('issue'),{type:'submit'}));
    const scopes=control=>control.value.split(',').map(s=>s.trim());
    const show=lease=>{
      const row=el('article');
      const subset=input({value:lease.scopes.join(', ')});
      row.append(el('strong',lease.id),text(tr('bot_id'),lease.bot_id,tr('task_id'),lease.task_id),
        text(lease.store_id,lease.org_id),text(t('expiry'),time(lease.expires_at*1000)),
        text(lease.scopes.join(', ')),field('verifyScopes',subset),
        button('verify',()=>perform(row,'verify',{id:lease.id,scopes:scopes(subset)},()=>{
          row.querySelector('[role=status]').textContent=tr('valid');
        })),button('revoke',()=>revoke(row,lease.id)));
      list.prepend(row);
    };
    form.onsubmit=event=>{
      event.preventDefault();
      const body=Object.fromEntries(Object.entries(fields).map(([k,v])=>[k,v.value]));
      body.scopes=scopes(fields.scopes);
      body.ttl_seconds=fields.ttl_seconds.valueAsNumber;
      perform(form,'issue',body,({lease})=>show(lease));
    };
    const id=input(),other=el('div');
    const revoke=(row,id)=>perform(row,'revoke',{id},()=>{
      for(const item of list.querySelectorAll('article')) if(item.querySelector('strong').textContent===id) item.remove();
    });
    other.append(field('lease_id',id),button('revoke',()=>revoke(other,id.value)));
    box.append(form,el('h3',tr('sessionLeases')),list,other);
    perform(list,'leases',{},({leases})=>{
      list.replaceChildren();
      leases.forEach(show);
    });
  }
  function stops() {
    const box=open('emergency'),controls=el('div'),list=el('div');
    const scope=choice(['user','bot','store','org']),id=input(),note=reason();
    const target=field('scope_id',id);
    scope.onchange=()=>{target.hidden=scope.value==='user';id.value='';};
    scope.onchange();
    const pause=button('pauseAll',()=>perform(controls,'pause',
      {scope:scope.value,scope_id:id.value,reason:note.value},({drained})=>{
        controls.querySelector('[role=status]').textContent=['jobs','approvals','leases']
          .map(key=>tr(key==='approvals'?'cancelled':key)+' '+number(drained[key])).join(' · ');
        load();
      }));
    pause.className='danger';
    controls.append(label('scope',scope),target,label('reason',note),pause);
    box.append(controls,text(tr('resumeHint')),list);
    function load() {
      perform(list,'stops',{},({stops,paused})=>{
        list.replaceChildren(el('h3',paused?t('paused'):t('active')));
        for(const stop of stops) {
          const row=el('article'),why=reason();
          row.append(el('strong',tr(stop.scope)),text(stop.scope_id,stop.actor,stop.at&&time(stop.at)),text(stop.reason));
          if(['user','bot','store','org'].includes(stop.scope)) {
            row.append(field('requiredReason',why),btn('resume',()=>perform(row,'resume',
              {scope:stop.scope,scope_id:stop.scope_id,reason:why.value},load)));
          }
          list.append(row);
        }
      });
    }
    load();
  }
  function breakers() {
    const box=open('breakers'),rules=el('div'),alerts=el('div');
    box.append(text(tr('resetHint')),rules,el('h3',tr('signals')),alerts);
    const live=el('div');
    box.append(live);
    let snapshot;
    watch(live,'breakers',{},data=>{
      live.replaceChildren();
      const next=JSON.stringify(data.rules);
      if(snapshot!==next) {
        snapshot=next;
        rules.replaceChildren();
        if(!data.rules.length) rules.append(text(tr('none')));
        for(const rule of data.rules) {
          const row=el('article'),why=reason();
          row.append(el('strong',tr(rule.open?'tripped':'closed'),{className:rule.open?'warning':''}),
            text(rule.bot_id,rule.service,tr(rule.signal)),text(tr('threshold'),number(rule.threshold),
              number(rule.window_seconds),tr('seconds')));
          if(rule.open) row.append(field('requiredReason',why),button('reset',()=>perform(row,'reset',
            {id:rule.id,reason:why.value},()=>{snapshot=null;poll?.();})));
          rules.append(row);
        }
      }
      alerts.replaceChildren();
      for(const alert of data.alerts) {
        alerts.append(text(time(alert.at),t(alert.source),alert.bot_id,alert.service,tr(alert.signal)));
      }
      if(!data.alerts.length) alerts.append(text(tr('none')));
    },()=>{
      snapshot=null;
      rules.replaceChildren();
      alerts.replaceChildren();
    });
  }
  function simulate(standard_id,target_id) {
    const box=open('simulate');
    box.append(text(tr('simulationHint'),standard_id,target_id));
    perform(box,'simulate',{standard_id,target_id},data=>{
      box.querySelector('[role=status]').remove();
      box.append(el('h3',decision(data.decision)),text(data.action,tr(data.risk_tier)));
      if(data.code) box.append(problem({code:data.code}));
      box.append(el('strong',tr('preview')),raw(data.preview),el('strong',tr('effects')),raw(data.side_effects));
      if(data.headroom?.length) {
        const limits=el('div');
        box.append(limits);
        usage(limits,data);
      }
    });
  }
  function menu() {
    const box=el('div',null,{className:'trust'});
    panel(tr('title'),box);
    if(flags.kill_switch) box.append(emergency());
    if(flags.approvals) box.append(button('approvals',approvals));
    if(flags.hard_caps) box.append(button('caps',caps));
    if(flags.audit) box.append(button('audit',audit));
    if(flags.scoped_leases||flags.secret_redaction) box.append(button('connectors',connectors));
    if(flags.circuit_breakers) box.append(button('breakers',breakers));
    if(flags.dry_run) box.append(text(tr('dryHint')));
    if(flags.risk_tiers) box.append(text(tr('tiers'),...risks.map(tr)));
  }
  function emergency() {
    return Object.assign(button('emergency',stops),{className:'danger'});
  }
  function mount(nav,next) {
    if(JSON.stringify(flags)!==JSON.stringify(next)) {
      if(root.querySelector('.trust')) {poll=null;root.hidden=true;root.replaceChildren();}
      flags=next;
    }
    if(!Object.keys(flags).length) return;
    nav.append(button('title',menu));
    if(flags.kill_switch) nav.append(emergency());
    poll?.();
  }
  return {mount,blocked,simulate,canSimulate:()=>flags.dry_run,stopPolling:()=>{poll=null;}};
};
