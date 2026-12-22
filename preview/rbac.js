'use strict';

const viewer = ['bots:read','standards:read','attention:read','chief_of_staff:tier0','entitlements:read'];
const operator = [...viewer,'attention:act','bots:direct','bots:pause','chief_of_staff:tier1'];
const lead = [...operator,'bots:approve','chief_of_staff:tier2','audit:read','standards:author',
  'standards:remediate','standards:exception'];
const manager = [...lead,'standards:publish','standards:rollback'];
const permissions = Object.freeze([...manager,'rbac:manage']);
const roles = Object.freeze({owner:permissions,admin:permissions,store_manager:Object.freeze(manager),
  team_lead:Object.freeze(lead),operator:Object.freeze(operator),viewer:Object.freeze(viewer)});

function check(condition, status=400) {
  if (!condition) throw Object.assign(new Error(status===403?'Forbidden':'Invalid request'),{status});
}
const validId = s => typeof s==='string' && /^[a-zA-Z0-9_-]{1,100}$/.test(s)
  && !Object.hasOwn(Object.prototype,s) && s!=='prototype';
const ids = a => Array.isArray(a) && a.every(validId);
function principal(identity, custom={}) {
  const {tenant_id,user_id,role,store_ids=[],team_ids=[],product_scopes}=identity;
  check([tenant_id,user_id,role].every(validId) && ids(store_ids) && ids(team_ids)
    && (product_scopes===undefined || ids(product_scopes)),403);
  const grants=Object.hasOwn(roles,role)?roles[role]:Object.hasOwn(custom,role)?custom[role]:null;
  const account=['owner','admin'].includes(role);
  check(Array.isArray(grants) && grants.every(p=>permissions.includes(p))
    && (account || (store_ids.length+team_ids.length && !grants.includes('rbac:manage')))
    && (role!=='store_manager'||store_ids.length) && (role!=='team_lead'||team_ids.length),403);
  return structuredClone({tenant_id,user_id,role,store_ids,team_ids,product_scopes,permissions:grants,account});
}

function inScope(p,r) {
  if (!r || p.tenant_id!==r.tenant_id) return false;
  const products=r.product?[r.product]:r.product_scope||[];
  if (p.product_scopes && (!products.length || !products.every(x=>p.product_scopes.includes(x)))) return false;
  const stores=r.scope?.type==='store'?r.scope.ids:r.store_ids||[];
  const teams=r.scope?.type==='team'?r.scope.ids:r.team_ids||[];
  if (!ids(stores)||!ids(teams)) return false;
  if (!p.account && !(stores.length || teams.length)) return false;
  return [[p.store_ids,stores],[p.team_ids,teams]].every(([allowed,targets])=>
    !targets.length || (p.account && !allowed.length) || targets.every(x=>allowed.includes(x)));
}
function can(p,permission,resource) {
  return p.permissions.includes(permission) && (resource===undefined || inScope(p,resource));
}
function requireGrant(p,permission,resource) { check(can(p,permission,resource),403); }
function filterScope(p,permission,rows) { return rows.filter(r=>can(p,permission,r)); }
module.exports={principal,can,requireGrant,filterScope,permissions,roles,inScope,check,validId,ids};
