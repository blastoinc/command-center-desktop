'use strict';
const {check}=require('./rbac');
function classify(action,r={}) {
  if(['inspect','summary','generate','evaluate'].includes(action)) return 0;
  if(['direct','redirect','resume','resolve','create','edit'].includes(action)||action==='pause'&&!r.critical) return 1;
  return 2;
}
// Bind consent to the actor, resource revision and full server-normalized command.
// Neither model output nor caller-provided tier flags can supply consent.
function challenge(state,key,command,resource,tier,surface,now) {
  const scope={tenant_id:resource.tenant_id,product:resource.product??resource.product_scope,
    target:resource.scope??{store_ids:resource.store_ids,team_ids:resource.team_ids},
    id:resource.standard_id||resource.bot_id};
  const impact={action:command.action,name:resource.display_name||resource.draft?.name||resource.live?.name,
    version:resource.live?.version,change:command.action==='publish'?resource.draft?.change_summary:undefined,
    objective:resource.current_objective,parameters:command.input};
  if(command.action==='rollback') impact.restore=resource.history.filter(v=>v.state==='published').at(-2);
  if(resource.bot_id){
    impact.status=resource.status;
    impact.pending_approvals=resource.pending_approvals;
    impact.blocker=resource.blocker_summary;
  }
  if(command.action==='create') impact.name=command.input.name;
  const confirmation={id:crypto.randomUUID(),scope,impact,tier,spoken:surface==='carplay'};
  state.pending=state.pending.filter(x=>x.expires>now);
  state.pending.push({key,confirmation,command:structuredClone(command),revision:resource.revision,
    expires:now+300000,surface});
  return {confirmation};
}
function consume(state,key,id,surface,spoken,now) {
  const index=state.pending.findIndex(x=>x.key===key&&x.confirmation.id===id);
  const item=state.pending[index];
  check(item && item.expires>now && item.surface===surface && (surface!=='carplay'||spoken===true),403);
  state.pending.splice(index,1);
  return item;
}
module.exports={classify,challenge,consume};
