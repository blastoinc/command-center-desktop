'use strict';
// Invalidate only. Sessions reauthorize and fetch their own projection.
const sse=data=>'data: '+JSON.stringify(data)+'\n\n';
const websocket=data=>JSON.stringify(data);
class SyncHub {
  #listeners=new Set();
  subscribe(tenant,receive,accept=()=>true) {
    const entry={tenant,receive,accept};
    this.#listeners.add(entry);
    return ()=>this.#listeners.delete(entry);
  }
  emit(tenant,event={}) {
    for(const entry of this.#listeners) if(entry.tenant===tenant) {
      try {if(entry.accept(event)) entry.receive({refresh:true});} catch {this.#listeners.delete(entry);}
    }
  }
}
function contextKey(p,m) {
  return JSON.stringify([p.tenant_id,p.user_id,p.role,p.permissions,p.store_ids,p.team_ids,p.product_scopes,m.revision]);
}
function handoff(state,key,item,parked=false) {
  const id=crypto.randomUUID();
  const pin={...structuredClone(item),id,parked,rank:0,severity:'critical',key};
  state.pins.push(pin);
  return {id,parked};
}
function record(state,key,turn) {
  const history=state.conversations[key] ||= [];
  history.push(structuredClone(turn));
}
function compact(history) {
  return {previous:history.slice(-12,-4).map(t=>t.text.slice(0,80)),recent:history.slice(-4).map(({prompt,text})=>({prompt,text}))};
}
module.exports={SyncHub,sse,websocket,contextKey,handoff,record,compact};
