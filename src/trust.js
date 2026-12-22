'use strict';

const contract = require('../contracts/api-v1.json').trust_guardrails;
const metrics = ['spend_usd', 'tokens', 'tool_calls', 'outbound_actions'];
const auditFields = ['actor', 'bot', 'tenant', 'action', 'risk_tier', 'surface', 'from', 'to', 'q', 'limit'];
const errors = ['invalid_request', 'unauthorized', 'forbidden', 'carplay_forbidden', 'invalid_lease',
  'not_found', 'approval_required', 'approval_invalid', 'paused', 'breaker_open', 'undo_unavailable', 'cap_exceeded'];
const outputs = {
  approvals:['approvals'], approve:['approval'], deny:['approval'],
  caps:['policies'], saveCaps:['policy','audit_id'], usage:['headroom','alerts','frozen'],
  audit:['entries'], export:['entries'], undo:['undone','audit_id'],
  stops:['paused','stops'], pause:['stop','drained'], resume:['resumed'],
  simulate:['action','risk_tier','decision','code','headroom','preview','side_effects'],
  breakers:['rules','alerts'], reset:['rule']
};
const failure = code => ({ok:false, code});
const check = valid => { if (!valid) throw Error(); };
const present = value => typeof value === 'string' && value.trim().length > 0;
const pick = (data, keys) => Object.fromEntries(keys.filter(k => data[k] != null && data[k] !== '').map(k => [k,data[k]]));

function discover(data) {
  const block = data?.capabilities?.trust_guardrails;
  if (block?.api_version !== contract.api_version || block.base !== contract.base) return {};
  return Object.fromEntries(contract.flags.filter(key => block[key] === true).map(key => [key,true]));
}

// Do not propagate transport errors, server messages, credentials or MFA challenges to IPC.
function withoutSecrets(data) {
  return JSON.parse(JSON.stringify(data, (key,value) =>
    /^(lease_token|authorization|access_token|session|password|api_key)$/i.test(key) ? undefined : value));
}

function coreFailure(data) {
  if (data?.ok !== false || data.api_version !== contract.api_version || !errors.includes(data.code)) return null;
  const result = failure(data.code);
  if (data.mfa) result.mfa = true;
  if (data.code === 'approval_required' && data.approval) result.approval = data.approval;
  if (data.code === 'cap_exceeded') Object.assign(result, pick(data, ['metric','alerts','headroom','frozen']));
  return withoutSecrets(result);
}

function policy(input) {
  const {scope, bot_id} = input;
  check(['bot','user','tenant'].includes(scope));
  const body = {scope};
  if (scope === 'bot') {
    check(present(bot_id));
    body.bot_id = bot_id;
  }
  for (const period of ['daily','monthly']) {
    const limits = pick(input[period] || {}, metrics);
    for (const [key, value] of Object.entries(limits)) {
      check(Number.isFinite(value) && value >= 0 && (key === 'spend_usd'
        ? Number(value.toFixed(6)) === value : Number.isSafeInteger(value)));
    }
    body[period] = limits;
  }
  return body;
}

function leaseContext(input) {
  const {scopes,bot_id,task_id} = input;
  check(present(bot_id) && present(task_id) && Array.isArray(scopes) && scopes.length &&
    scopes.every(s => typeof s === 'string' && /^[a-z0-9_-]+:[a-z0-9_-]+$/.test(s)));
  return {...pick(input,['bot_id','task_id','store_id','org_id']), scopes};
}

function parameters(op, input, leases) {
  const {scope,scope_id,ttl_seconds,reason,id} = input;
  check(reason == null || (typeof reason === 'string' && reason.length <= 1000));
  const decision = {...pick(input,['reason']), surface:contract.surface};
  switch (op) {
    case 'approvals': return {status:'pending'};
    case 'usage': return pick(input,['bot_id']);
    case 'saveCaps': return policy(input);
    case 'audit':
    case 'export': {
      const query = pick(input,auditFields);
      if (query.limit != null) check(Number.isInteger(query.limit) && query.limit >= 1 && query.limit <= 1000);
      if (op === 'export') {
        check(['json','csv'].includes(input.format));
        query.format = input.format;
      }
      return query;
    }
    case 'issue':
      if (ttl_seconds != null) check(Number.isInteger(ttl_seconds) && ttl_seconds >= 1 && ttl_seconds <= 900);
      return {...leaseContext(input),...pick(input,['ttl_seconds']),surface:contract.surface};
    case 'verify': {
      const record = leases.get(id);
      check(record && input.scopes.every(s => record.lease.scopes.includes(s)));
      return {...leaseContext({...record.lease,scopes:input.scopes}),surface:contract.surface,lease_token:record.token};
    }
    case 'pause':
    case 'resume':
      check(['bot','store','org','user'].includes(scope));
      if (op === 'resume') check(present(reason));
      if (scope === 'user') return {scope,...decision};
      check(present(scope_id));
      return {scope,scope_id,...decision};
    case 'reset':
      check(present(reason));
      return decision;
    case 'approve': case 'deny': case 'revoke': case 'undo': return decision;
    case 'simulate': {
      check(present(input.standard_id) && present(input.target_id));
      const path = '/api/standards/' + segment(input.standard_id) + '/remediate';
      return {action:'standards.remediate',surface:contract.surface,
        payload:{method:'POST',path,body:{target_id:input.target_id}}};
    }
    default: return {};
  }
}

function segment(id) {
  check(present(id) && id !== '.' && id !== '..');
  return encodeURIComponent(id);
}

function createTrust(send) {
  let flags = {}, generation = 0, discovery;
  const leases = new Map();
  function forget(id) {
    clearTimeout(leases.get(id)?.timer);
    leases.delete(id);
  }
  function forgetAll() {
    for (const id of leases.keys()) forget(id);
  }
  function clear() {
    generation++;
    flags = {};
    forgetAll();
    discovery = undefined;
  }
  async function load(locale, current) {
    let next = {};
    try {
      const response = await send('GET','/api/capabilities',locale);
      if (response.ok) next = discover(await response.json());
    } catch { /* Older or unreachable Core leaves Worker features available. */ }
    if (current !== generation) return {};
    discovery = undefined;
    flags = next;
    if (!flags.scoped_leases) forgetAll();
    return flags;
  }
  async function trust(op, input = {}, locale = 'en') {
    if (typeof op !== 'string' || !input || typeof input !== 'object' || Array.isArray(input)) return failure('invalid_request');
    if (op === 'discover') return discovery ??= load(locale, generation);
    if (op === 'leases' && flags.scoped_leases) {
      return {ok:true,leases:Array.from(leases.values(), record => record.lease)};
    }
    if (!Object.hasOwn(contract.routes, op)) return failure('invalid_request');
    const [flag,route] = contract.routes[op];
    if (!flags[flag] || (op === 'undo' && !flags.audit)) return failure('unavailable');
    const current = generation;
    const [method,template] = route.split(' ');
    let path, body;
    try {
      path = contract.base + template.replace(':id', () => segment(input.id));
      body = parameters(op, input, leases);
      if (method === 'GET' && Object.keys(body).length) path += '?' + new URLSearchParams(body);
    } catch { return failure('invalid_request'); }
    try {
      const response = await send(method,path,locale,body);
      if (op === 'export' && body.format === 'csv' && response.status === 200) {
        check(/^text\/csv\b/i.test(response.headers.get('content-type')));
        const csv = await response.text();
        check(current === generation && flags.audit);
        return {ok:true,csv};
      }
      const data = await response.json();
      check(current === generation && flags[flag]);
      if (response.status !== 200 || data.ok !== true) return coreFailure(data) || failure('unavailable');
      check(data.api_version === contract.api_version);
      if (op === 'issue' || op === 'verify' || op === 'revoke') {
        const lease = pick(data.lease,['id','user','scopes','bot_id','task_id','org_id','store_id','surface','expires_at','revoked']);
        check(present(lease.id) && Array.isArray(lease.scopes));
        if (op === 'issue') {
          check(present(data.lease_token) && Number.isFinite(lease.expires_at));
          forget(lease.id);
          const timer = setTimeout(() => forget(lease.id), Math.max(0,lease.expires_at*1000-Date.now()));
          leases.set(lease.id,{lease,token:data.lease_token,timer:timer.unref()});
        }
        if (op === 'verify') check(data.valid === true);
        if (op === 'revoke') forget(input.id);
        return {ok:true,lease,...pick(data,['audit_id','valid'])};
      }
      if (op === 'undo') check(data.undone === true);
      if (op === 'resume') check(data.resumed === true);
      if (op === 'audit') {
        // Only the service can execute a hook. IPC needs eligibility and the record ID.
        data.entries = data.entries.map(({undo,...entry}) => ({
          ...entry, canUndo:Boolean(flags.undo && entry.risk_tier === 'write_reversible' &&
            undo && typeof undo === 'object' && !Array.isArray(undo) && Object.keys(undo).length)
        }));
      }
      if (op === 'breakers') data.alerts = [...new Map(data.alerts.map(alert => [alert.id,alert])).values()];
      const fields = Object.fromEntries(outputs[op].map(key => [key,data[key]]));
      return withoutSecrets({ok:true,api_version:data.api_version,...fields});
    } catch { return failure('unavailable'); }
  }
  return {trust, clearTrust:clear};
}

module.exports = {createTrust, coreFailure};
