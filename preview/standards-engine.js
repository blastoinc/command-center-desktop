'use strict';
const {check,validId,ids}=require('./rbac');
const {brief}=require('./bot-control');
const maxObservationAgeMs=300000;
const schema={
  scope:['global','store','team','region','environment','tenant_group'],
  severity:['info','warn','error','critical'],
  enforcement_mode:['advisory','warn','enforce'],
  operators:['eq','neq','gt','gte','lt','lte','in','not_in','contains','regex','exists','range'],
  groups:['all','any','not']
};
const scalar=x=>typeof x==='boolean'||Number.isFinite(x)||typeof x==='string';
function validate(node,depth=0) {
  check(depth<10 && node && typeof node==='object');
  const group=schema.groups.find(g=>Object.hasOwn(node,g));
  if (group) {
    const children=group==='not'?[node.not]:node[group];
    check(Object.keys(node).length===1 && Array.isArray(children)&&children.length);
    children.forEach(c=>validate(c,depth+1));
    return;
  }
  const {op,field,value}=node;
  check(schema.operators.includes(op)&&brief(field)&&field.split('.').every(validId)
    && Object.keys(node).every(k=>['field','op','value'].includes(k)));
  if (op==='range') check(Array.isArray(value)&&value.length===2&&value.every(Number.isFinite)&&value[0]<=value[1]);
  else if (['in','not_in'].includes(op)) check(Array.isArray(value)&&value.length&&value.every(scalar));
  else if (op==='exists') check(value===undefined||typeof value==='boolean');
  else if (op==='regex') {
    // Limit patterns to simple atoms and character classes without backreferences.
    check(brief(value)&&value.length<=128&&!/[()|]|\\[1-9]/.test(value)
      && (value.match(/[+*?{]/g)||[]).length<=2);
    new RegExp(value,'u');
  } else if (['gt','gte','lt','lte'].includes(op)) check(Number.isFinite(value));
  else check(scalar(value));
}
function compare(op,x,v) {
  if (op==='exists') return (x!==undefined)===(v??true);
  if (x===undefined) return false;
  switch(op) {
    case 'eq': return x===v;
    case 'neq': return x!==v;
    case 'in': return v.includes(x);
    case 'not_in': return !v.includes(x);
    case 'contains': return (Array.isArray(x)||typeof x==='string'&&typeof v==='string')&&x.includes(v);
    case 'regex': return typeof x==='string'&&x.length<=1024&&new RegExp(v,'u').test(x);
  }
  if (!Number.isFinite(x)) return false;
  switch(op) {
    case 'gt': return x>v;
    case 'gte': return x>=v;
    case 'lt': return x<v;
    case 'lte': return x<=v;
    case 'range': return v[0]<=x&&x<=v[1];
  }
}
function evaluate(node,data) {
  validate(node);
  function walk(n) {
    if (n.not) {
      const child=walk(n.not);
      return {ok:!child.ok,fields:child.fields};
    }
    if (n.all||n.any) {
      const results=(n.all||n.any).map(walk);
      const ok=n.all?results.every(r=>r.ok):results.some(r=>r.ok);
      return {ok,fields:results.filter(r=>r.ok===ok).flatMap(r=>r.fields)};
    }
    const actual=n.field.split('.').reduce((o,k)=>o!=null&&Object.hasOwn(o,k)?o[k]:undefined,data);
    return {ok:compare(n.op,actual,n.value),fields:[{...n,actual:actual??null}]};
  }
  const result=walk(node);
  return {ok:result.ok,fields:result.ok?[]:result.fields};
}
function create(p,input) {
  const {product,scope}=input;
  check(['vibe','pulse'].includes(product)&&scope&&schema.scope.includes(scope.type)
    && ids(scope.ids)&& (scope.type==='global'?scope.ids.length===0:scope.ids.length>0));
  return {tenant_id:p.tenant_id,standard_id:crypto.randomUUID(),product,scope:{type:scope.type,ids:scope.ids},
    owner:p.user_id,history:[],enabled:true,drift:[],exceptions:[]};
}
function draft(r,input,locale='en') {
  const base=r.draft||r.live;
  const {name,description='',rules_payload,severity,enforcement_mode}={...base,...input};
  check(brief(name)&&typeof description==='string'&&description.length<=2000
    && schema.severity.includes(severity)&&schema.enforcement_mode.includes(enforcement_mode)
    && (!input.product||input.product===r.product)
    && (!input.scope||JSON.stringify(input.scope)===JSON.stringify(r.scope))
    && JSON.stringify(rules_payload||null).length<=8192);
  validate(rules_payload);
  const values={name,description,rules_payload,severity,enforcement_mode};
  const labels=locale==='es'?['nombre','descripción','condiciones','gravedad','aplicación']:
    ['name','description','conditions','severity','enforcement mode'];
  const changes=Object.keys(values).flatMap((k,i)=>JSON.stringify(r.live?.[k])===JSON.stringify(values[k])?[]:
    [labels[i]+' '+(r.live?JSON.stringify(r.live[k])+' → ':'')+JSON.stringify(values[k])]);
  check(changes.length && (!r.draft||Object.keys(values).some(k=>JSON.stringify(r.draft[k])!==JSON.stringify(values[k]))));
  const version={...values,state:'draft',version:'v'+(r.history.length+1),
    change_summary:(locale==='es'?'Cambios en ':'Changes to ')+changes.join(', ')};
  r.draft=structuredClone(version);
  r.history.push(r.draft);
}
function publish(r,p,rollback,now) {
  const source=rollback?r.history.filter(v=>v.state==='published').at(-2):r.draft;
  check(source,409);
  r.live={...source,state:'published',version:'v'+(r.history.length+1),
    published_by:p.user_id,published_at:new Date(now).toISOString(),
    change_summary:rollback?r.live.version+' → '+source.version:source.change_summary};
  r.history.push(r.live);
  delete r.draft;
  r.exceptions=[];
  r.drift=[];
}
function target(r,id) {
  check(r.live && r.enabled && validId(id) && (r.scope.type==='global'||r.scope.ids.includes(id)));
}
function observe(r,{target_id,data,observed_at,reachable=true},now) {
  target(r,target_id);
  const at=Date.parse(observed_at);
  check(!reachable || (Number.isFinite(at)&&at<=now&&data&&typeof data==='object'));
  const {ok,fields}=reachable?evaluate(r.live.rules_payload,data):{ok:false,fields:[]};
  const status=!reachable?'stale':ok?'compliant':r.live.enforcement_mode==='enforce'?'hard_drift':'soft_drift';
  r.drift=r.drift.filter(x=>x.target_id!==target_id);
  r.drift.push({target_id,status,fields,observed_at,version:r.live.version});
  const queued=r.remediation;
  if (queued?.status==='queued' && queued.target_id===target_id && status==='compliant'
    && now-at<=maxObservationAgeMs && (!queued.queued_at || at>=Date.parse(queued.queued_at))) {
    delete r.remediation;
  }
}
function exception(r,p,{target_id,reason,expires_at},now) {
  target(r,target_id);
  check(brief(reason)&&Date.parse(expires_at)>now);
  r.exceptions.push({target_id,reason,expires_at,actor:p.user_id});
}
function view(row,now) {
  const r=structuredClone(row);
  r.drift=r.enabled?r.drift.map(d=>{
    if (now-Date.parse(d.observed_at)>maxObservationAgeMs) d.status='stale';
    else if (d.status!=='stale'&&r.exceptions.some(e=>e.target_id===d.target_id&&Date.parse(e.expires_at)>now)) {
      d.exempt=true;
      d.status='compliant';
    }
    return d;
  }):[];
  return r;
}
function summary(rows) {
  const list=rows.flatMap(r=>r.drift);
  const count=status=>list.filter(d=>d.status===status).length;
  return {compliant:list.length?Math.round(100*count('compliant')/list.length):null,
    hard_drift:count('hard_drift'),soft_drift:count('soft_drift'),stale:count('stale'),
    drafts:rows.filter(r=>r.draft).length};
}
module.exports={schema,validate,evaluate,create,draft,publish,exception,observe,target,view,summary};
