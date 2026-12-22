'use strict';
const {requireGrant,can}=require('./rbac');
const {entitled}=require('./entitlements');
function append(state,p,surface,tier,action,before,after,now,details) {
  const entry=structuredClone({id:crypto.randomUUID(),actor:p.user_id,role:p.role,tenant_id:p.tenant_id,
    timestamp:new Date(now).toISOString(),surface,tier,action,before,after,details});
  state.audit.push(entry);
  return entry.id;
}
function query(state,p) {
  requireGrant(p,'audit:read');
  return structuredClone(state.audit.filter(e=>{
    const r=e.after||e.before;
    return e.tenant_id===p.tenant_id && entitled(state.manifest,r)
      && can(p,r.bot_id?'bots:read':'standards:read',r);
  }));
}
module.exports={append,query};
