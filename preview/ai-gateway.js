'use strict';
const {check}=require('./rbac');
const MODEL='astra-6.3-ultra';
class AstraModelViolationError extends Error {
  constructor(){ super('Astra 6.3 Ultra required'); this.name='AstraModelViolationError'; }
}
function assertModel(id) {
  if (id!==MODEL) throw new AstraModelViolationError();
}
assertModel(globalThis.process?.env?.ASTRA_MODEL_ID??MODEL);
const priority=({surface,voice})=>voice||['carplay','voice'].includes(surface)?1:
  ['scheduled','background'].includes(surface)?3:2;
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

class PriorityQueue {
  pending=[];
  active=0;
  constructor(slots=3){this.slots=slots;}
  add(lane,task) {
    return new Promise((resolve,reject)=>{
      this.pending.push({lane,task,resolve,reject});
      this.pending.sort((a,b)=>a.lane-b.lane);
      queueMicrotask(()=>this.drain());
    });
  }
  drain() {
    while(this.pending.length && this.active<this.slots) {
      if(this.slots>1 && this.active===this.slots-1 && this.pending[0].lane!==1) break;
      this.active++;
      const job=this.pending.shift();
      Promise.resolve().then(job.task).then(job.resolve,job.reject).finally(()=>{
        this.active--; this.drain();
      });
    }
  }
}
function usage(m,ledger,now) {
  const month=new Date(now).toISOString().slice(0,7);
  if (!Object.hasOwn(ledger,m.tenant_id)||ledger[m.tenant_id].month!==month)
    ledger[m.tenant_id]={month,turns:0,warnings:[],rpm:m.rpm,tpm:m.tpm,at:now};
  return ledger[m.tenant_id];
}
function take(m,u,tokens,now) {
  const fraction=Math.max(0,now-u.at)/60000;
  for (const key of ['rpm','tpm']) u[key]=Math.min(m[key],u[key]+fraction*m[key]);
  u.at=now;
  if(u.rpm<1||u.tpm<tokens) return false;
  u.rpm--; u.tpm-=tokens;
  return true;
}
class Gateway {
  constructor({model=MODEL,provider,ledger={},log=()=>{},now=Date.now,wait=sleep,slots}={}) {
    assertModel(model);
    Object.assign(this,{model,provider,ledger,log,now,wait,slots});
    this.queues=new Map();
    this.reserved=new WeakMap();
  }
  run(manifest,request) {
    assertModel(this.model);
    assertModel(globalThis.process?.env?.ASTRA_MODEL_ID??MODEL);
    for(const k of ['model','model_id','ASTRA_MODEL_ID']) if(Object.hasOwn(request,k)) assertModel(request[k]);
    check(request.kind==='conversation'||request.kind==='scheduled_brief');
    const lane=priority(request);
    const id=manifest.tenant_id;
    if (!this.queues.has(id)) this.queues.set(id,new PriorityQueue(this.slots));
    const start=this.now();
    return this.queues.get(id).add(lane,async()=>{
      const {surface,locale}=request;
      const t=locale==='es'?require('./locales/es.json'):require('./locales/en.json');
      const stats={model_id:MODEL,tenant_id:id,package_tier:manifest.package_tier,surface,
        input_tokens:0,cached_tokens:0,output_tokens:0,rate_limit_outcome:'outage'};
      function fail(key) {
        stats.rate_limit_outcome=key;
        return {error:key,text:t[key],spoken:t[key+'Voice']||t[key],retry:key!=='allowance'};
      }
      try {
        if(lane===3) await this.wait(Math.random()*30000);
        const u=usage(manifest,this.ledger,this.now());
        const budget=manifest.monthly_allowance+(manifest.policy==='usage_pack'?manifest.pack_turns||0:0);
        const max_output_tokens=lane===1?128:640;
        const payload={model_id:MODEL,prefix:request.prefix,context:request.context,
          prompt:request.prompt,max_output_tokens,locale};
        const estimate=new TextEncoder().encode(JSON.stringify(payload)).length+max_output_tokens;
        const deadline=lane===1?start+2400:this.now()+15000;
        for(let attempt=0;attempt<(lane===1?2:3);attempt++) {
          if (attempt) await this.wait((lane===1?100:300)*2**(attempt-1)+Math.random()*100);
          const remaining=deadline-this.now();
          if(remaining<=0) return fail('capacity');
          if(u.turns+(this.reserved.get(u)||0)>=budget) return fail('allowance');
          if(!take(manifest,u,estimate,this.now())) continue;
          this.reserved.set(u,(this.reserved.get(u)||0)+1);
          let timer,success=false;
          const controller=new AbortController();
          try {
            assertModel(this.model);
            const result=await Promise.race([
              this.provider(payload,controller.signal),
              new Promise((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(new Error());},remaining);})
            ]);
            if(result.status===429) continue;
            if(result.status>=400) return fail('outage');
            assertModel(result.model_id);
            check(typeof result.text==='string');
            for(const key of ['input_tokens','cached_tokens','output_tokens'])
              if(Number.isSafeInteger(result[key])&&result[key]>=0) stats[key]=result[key];
            if(stats.input_tokens+stats.output_tokens)
              u.tpm+=estimate-stats.input_tokens-stats.output_tokens;
            success=true;
            u.turns++;
            stats.rate_limit_outcome=attempt?'retried':'ok';
            for(const n of [80,100]) if(u.turns*100>=manifest.monthly_allowance*n&&!u.warnings.includes(n)) u.warnings.push(n);
            const text=lane===1 ? result.text.split(/(?<=[.!?])\s+/).slice(0,4).join(' ').slice(0,480)
              : result.text.slice(0,4096);
            return {text,tool:result.tool};
          } catch(error) {
            if(error instanceof AstraModelViolationError) throw error;
            if(error?.status!==429) return fail('outage');
          } finally {
            clearTimeout(timer);
            this.reserved.set(u,this.reserved.get(u)-1);
            if(!success) u.tpm+=estimate;
          }
        }
        return fail('capacity');
      } finally {this.log({...stats,latency_ms:this.now()-start});}
    });
  }
}
module.exports={Gateway,MODEL,assertModel,AstraModelViolationError,priority,PriorityQueue,usage};
