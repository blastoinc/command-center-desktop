'use strict';
const {check,ids,validId}=require('./rbac');
const categories=['support','developer','business','qa','design','chief_of_staff','outbound_prospecting','executive_assistant','custom'];
const actions={direct:'bots:direct',redirect:'bots:direct',pause:'bots:pause',resume:'bots:pause',
  approve:'bots:approve',reject:'bots:approve',resolve:'bots:direct'};
const brief=s=>typeof s==='string' && s.trim().length>0 && s.length<=1000;
function normalize(input) {
  const {tenant_id,bot_id,display_name,role_category,product_scope=[],store_ids=[],team_ids=[],
    status,current_objective,pending_approvals=0,blocker_summary=null,last_heartbeat_at,
    recent_outcomes=[],critical=false}=input;
  check(validId(tenant_id)&&validId(bot_id)&&brief(display_name)&&categories.includes(role_category)
    && [product_scope,store_ids,team_ids].every(ids) && typeof critical==='boolean'
    && ['active','idle','blocked','needs_approval','error','paused'].includes(status)
    && brief(current_objective)&&Number.isSafeInteger(pending_approvals)&&pending_approvals>=0
    && (!blocker_summary||brief(blocker_summary)) && Number.isFinite(Date.parse(last_heartbeat_at))
    && Array.isArray(recent_outcomes) && recent_outcomes.every(o=>brief(o.summary)
      && Number.isFinite(Date.parse(o.timestamp)) && (!o.artifact_url||/^https:\/\//.test(o.artifact_url))));
  return structuredClone({tenant_id,bot_id,display_name,role_category,product_scope,store_ids,team_ids,
    status,current_objective,pending_approvals,blocker_summary,last_heartbeat_at,recent_outcomes,critical});
}
function act(bot,{action,note}) {
  check(Object.hasOwn(actions,action) && (!note||brief(note)));
  const next={...bot};
  switch(action) {
    case 'direct': case 'redirect':
      check(brief(note)); next.current_objective=note; break;
    case 'pause': check(bot.status!=='paused'); next.previous=bot.status; next.status='paused'; break;
    case 'resume': check(bot.status==='paused'); next.status=bot.previous||'active'; delete next.previous; break;
    case 'resolve':
      check(['blocked','error'].includes(bot.status)); next.blocker_summary=null; next.status='active'; break;
    default:
      check(bot.pending_approvals>0 || bot.status==='needs_approval');
      next.pending_approvals=Math.max(0,bot.pending_approvals-1);
      if (!next.pending_approvals && bot.status==='needs_approval') next.status='active';
      next.decision={action,note};
  }
  return next;
}
function attention(bot) {
  const urgent=['error','blocked'].includes(bot.status);
  if (urgent||bot.status==='needs_approval'||bot.pending_approvals)
    return {id:'bot-'+bot.bot_id,bot_id:bot.bot_id,title:bot.display_name,
      reason:urgent?bot.status:'needs_approval',severity:urgent?'critical':'error',rank:urgent?1:2};
}
module.exports={categories,normalize,actions,act,attention,brief};
