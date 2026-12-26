'use strict';
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {foregroundThrottleMs}=require('../contracts/api-v1.json').switcher;
const names={'command-center':'Command Center',core:'Blasto Core',vibe:'Blasto Vibe',
  pulse:'Blasto Pulse',bots:'Blasto Bots',admin:'Blasto Admin'};

function validOrigin(value,local=false){
  if(typeof value!=='string'||/[\s\x00-\x1f\x7f\\%]/.test(value)||
    !/^(https:\/\/[^/?#@]+|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)\/?$/.test(value))return;
  try{
    const url=new URL(value);
    if(url.protocol!=='https:'&&!local)return;
    const host=url.hostname;
    if(!host.startsWith('[')&&host.split('.').some(label=>
      !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)||
      /^(example|invalid|placeholder|changeme|your-domain|yourdomain|replace-me)$/.test(label)))return;
    if(host==='0.0.0.0'||host==='[::]'||value.endsWith(':')||value.endsWith(':/'))return;
    return url.origin;
  }catch{return;}
}

function incomingOrigin(link,local){
  if(typeof link!=='string'||!/^blasto-command-center:\/\/open\?[^#\s]+$/.test(link))return;
  const origins=new URL(link).searchParams.getAll('origin');
  if(origins.length===1)return validOrigin(origins[0],local);
}

function parseSwitcher(data,local){
  const block=data?.switcher,apps=block?.entitled_apps;
  if(data?.api_version!=='1'||block?.current_app!=='command-center'||Object.keys(block).length!==3||
    !Number.isSafeInteger(block.revision)||block.revision<0||!Array.isArray(apps)||apps.length>6)return;
  const seen=new Set();
  for(const app of apps){
    const id=app?.id;
    if(typeof id!=='string'||!Object.hasOwn(names,id)||seen.has(id)||Object.keys(app).length!==6||
      app.name!==names[id]||app.icon_key!==id||typeof app.sso_handoff!=='boolean'||
      app.uri_scheme!==(['core','admin'].includes(id)?null:'blasto-'+id+'://')||
      !validOrigin(app.web_url,local))return;
    seen.add(id);
  }
  return block;
}

async function installed(scheme,app,platform=process.platform,run=promisify(execFile)){
  if(platform==='linux'){
    const {stdout}=await run('xdg-mime',['query','default','x-scheme-handler/'+scheme.slice(0,-3)],{timeout:2500});
    return Boolean(stdout.trim());
  }
  return Boolean(app.getApplicationNameForProtocol(scheme));
}

// A client belongs to one Worker origin. Discard in-flight reads on identity changes.
function createSwitcher(load,changed,local=false){
  let block,generation=0,last=-Infinity,suspended=false,renew,localMode=Boolean(local);
  function state(){
    return {suspended,canRenew:Boolean(renew),apps:(block?.entitled_apps||[]).map(({id,name})=>({id,name}))};
  }
  function clear(locked=false,url){
    generation++;
    block=undefined;
    last=-Infinity;
    suspended=locked;
    renew=undefined;
    if(locked&&typeof url==='string'){
      try{
        const parsed=new URL(url);
        if(parsed.protocol==='https:'&&!parsed.username&&!parsed.password&&validOrigin(parsed.origin))renew=parsed.href;
      }catch{/* Keep the renewal notice without a link. */}
    }
    changed(state());
  }
  async function refresh(locale,foreground=false){
    if(foreground&&Date.now()-last<foregroundThrottleMs)return;
    last=Date.now();
    const ticket=++generation;
    let data;
    try{data=await load(locale);}catch{return;}
    if(ticket!==generation)return;
    const next=parseSwitcher(data,localMode);
    if(next&&block&&next.revision<block.revision)return;
    // Keep pending probes valid when an SSE refresh returns the same assignments.
    if(!block||JSON.stringify(next)!==JSON.stringify(block))block=next;
    if(block){suspended=false;renew=undefined;}
    changed(state());
  }
  async function open(id,{app,shell},probe=installed){
    if(suspended&&id==='renew'&&renew){await shell.openExternal(renew);return true;}
    const rows=block?.entitled_apps;
    if(suspended||!rows||rows.length<2||id==='command-center')return false;
    const target=rows.find(row=>row.id===id);
    if(!target)return false;
    const {uri_scheme,web_url}=target;
    const active=()=>rows===block?.entitled_apps&&!suspended;
    if(uri_scheme)try{
      if(await probe(uri_scheme,app)&&active()){
        await shell.openExternal(uri_scheme+'open?origin='+encodeURIComponent(web_url));
        return true;
      }
    }catch{/* A removed or unavailable handler falls back to the browser. */}
    if(!active())return false;
    await shell.openExternal(web_url);
    return true;
  }
  function setLocal(value){localMode=Boolean(value);}
  return {state,clear,refresh,open,setLocal,get revision(){return block?.revision;}};
}
module.exports={validOrigin,incomingOrigin,parseSwitcher,installed,createSwitcher};
