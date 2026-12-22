'use strict';
const {ids,validId,check,can}=require('./rbac');

function validateManifest(m) {
  check(m && validId(m.tenant_id) && validId(m.package_tier) && ids(m.products) && ids(m.bots)
    && ids(m.standards) && m.standards.every(x=>['vibe','pulse'].includes(x)&&m.products.includes(x))
    && ['usage_pack','fair_use_pause'].includes(m.policy)
    && Number.isSafeInteger(m.revision) && m.revision>=0);
  for (const n of [m.monthly_allowance,m.rpm,m.tpm]) check(Number.isSafeInteger(n)&&n>0);
  check(m.pack_turns===undefined || (Number.isSafeInteger(m.pack_turns)&&m.pack_turns>=0));
  return structuredClone(m);
}
function entitled(m,r) {
  if (!r || m.tenant_id!==r.tenant_id) return false;
  return r.bot_id ? (m.bots.includes(r.bot_id)||m.bots.includes(r.role_category))
    && r.product_scope.every(x=>m.products.includes(x)) : m.standards.includes(r.product);
}
function modules(m,p) {
  check(p.tenant_id===m.tenant_id,403);
  const products=m.products.filter(x=>!p.product_scopes||p.product_scopes.includes(x));
  const standards=can(p,'standards:read')?m.standards.filter(x=>products.includes(x)):[];
  return {included:true,products,standards,bots:can(p,'bots:read')&&m.bots.length>0,
    chief:can(p,'chief_of_staff:tier0')};
}
function update(state,next) {
  const old=state.manifest;
  check(next.tenant_id===old.tenant_id && next.revision>old.revision,409);
  state.manifest=validateManifest(next);
  state.activation=Object.fromEntries(['products','standards','bots'].map(k=>[k,next[k].filter(x=>!old[k].includes(x))]));
  // Additive renewals preserve private history and pins. Revocations quarantine them.
  if(['products','standards','bots'].every(k=>old[k].every(x=>next[k].includes(x)))) {
    const advance=key=>{
      const parts=JSON.parse(key);
      if(parts.at(-1)===old.revision) parts[parts.length-1]=next.revision;
      return JSON.stringify(parts);
    };
    state.conversations=Object.fromEntries(Object.entries(state.conversations).map(([k,v])=>[advance(k),v]));
    for(const pin of state.pins) pin.key=advance(pin.key);
  }
  state.pending=[];
  state.dismissed=[];
}
module.exports={validateManifest,entitled,modules,update};
