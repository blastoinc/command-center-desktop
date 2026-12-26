'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {randomUUID}=require('node:crypto');
const {runInNewContext}=require('node:vm');
const {createApiClient}=require('../src/api-client');
const {createSwitcher,validOrigin,incomingOrigin,parseSwitcher,installed}=require('../src/switcher');
const {bridge,deepLink}=require('../src/main');
const origin='https://cc.tenant.test';
const read=file=>readFileSync(file,'utf8');
function payload(revision=1,ids=['command-center','core','vibe']){
  const entitled_apps=ids.map(id=>({id,name:id==='command-center'?'Command Center':'Blasto '+id[0].toUpperCase()+id.slice(1),
    icon_key:id,web_url:'https://'+id+'.tenant.test',uri_scheme:['admin','core'].includes(id)?null:'blasto-'+id+'://',
    sso_handoff:true}));
  return {api_version:'1',switcher:{current_app:'command-center',revision,entitled_apps}};
}

test('v1 validates all fields, unique IDs and exact branding without sorting or adding rows',()=>{
  const data=payload(0,['command-center','vibe','core','bots','pulse','admin']);
  assert.deepEqual(parseSwitcher(data),data.switcher);
  assert.deepEqual(parseSwitcher(payload(2,[])).entitled_apps,[]);
  for(const value of [null,{},payload(-1),payload(1.5),payload(1,['core','core']),payload(1,['other']),
    {...data,api_version:1},{...data,switcher:{...data.switcher,current_app:'core'}},
    {...data,switcher:{...data.switcher,extra:true}}])assert.equal(parseSwitcher(value),undefined);
  for(const invalid of [{name:'wrong'},{icon_key:'pulse'},{uri_scheme:'file://'},{sso_handoff:1},{locked:true},
    {web_url:'https://user@tenant.test'}]){
    const bad=payload();
    Object.assign(bad.switcher.entitled_apps[2],invalid);
    assert.equal(parseSwitcher(bad),undefined);
  }
});

test('incoming links only consume one bare origin, never credentials, paths or placeholders',()=>{
  const link='blasto-command-center://open?origin=';
  assert.equal(incomingOrigin(link+encodeURIComponent(origin+'/')+'&token=ignored&secret=ignored'),origin);
  assert.equal(deepLink(link+origin,origin),'home');
  assert.equal(deepLink(link+origin,'https://other.test'),undefined);
  assert.equal(deepLink(link+origin),undefined);
  assert.equal(validOrigin('https://[::1]:9000/'),'https://[::1]:9000');
  for(const host of ['localhost','127.0.0.1']){
    const url='http://'+host+':8080';
    assert.equal(incomingOrigin(link+url),undefined);
    assert.equal(incomingOrigin(link+url,true),url);
    assert.equal(deepLink(link+url,url,true),'home');
  }
  for(const url of ['','file:///tmp','https://example.com','https://placeholder.test','https://x.invalid',
    'https://0.0.0.0','http://127.1','http://localhost.evil','http://[::1]','https://a@b','https://a/b',
    origin+'?secret=bad',origin+'#hash',origin+'/..',origin+':','https://a b','https://foo\\bar']){
    assert.equal(validOrigin(url,true),undefined,url);
    assert.equal(incomingOrigin(link+encodeURIComponent(url),true),undefined,url);
  }
  for(const url of [link+origin+'&origin='+origin,link.replace('open','other')+origin,link+origin+'#x',
    link.replace('command-center','bots')+origin])assert.equal(incomingOrigin(url),undefined);
});

test('platform probes use only the approved protocol',async()=>{
  for(const platform of ['win32','darwin']){
    assert.equal(await installed('blasto-vibe://',{getApplicationNameForProtocol:s=>s==='blasto-vibe://'?'Vibe':''},platform),true);
  }
  assert.equal(await installed('blasto-vibe://',{},'linux',async(cmd,args)=>{
    assert.equal(cmd,'xdg-mime');
    assert.deepEqual(args,['query','default','x-scheme-handler/blasto-vibe']);
    return {stdout:'  '};
  }),false);
});

test('handoff accepts only an entitled sibling ID and rechecks access after async probes',async()=>{
  const calls=[],web='https://vibe.tenant.test',native='blasto-vibe://open?origin='+encodeURIComponent(web);
  const electron={shell:{openExternal:async url=>{calls.push(url);}}};
  const sw=createSwitcher(async()=>payload(),()=>{});
  await sw.refresh();
  for(const id of ['command-center','bots',web,{id:'core'}])assert.equal(await sw.open(id,electron),false);
  await sw.open('core',electron);
  await sw.open('vibe',electron,()=>true);
  await sw.open('vibe',electron,()=>false);
  await sw.open('vibe',electron,()=>{throw Error();});
  electron.shell.openExternal=async url=>{calls.push(url);if(url===native)throw Error();};
  await sw.open('vibe',electron,()=>true);
  assert.equal(await sw.open('vibe',electron,()=>{sw.clear(true);return true;}),false);
  assert.deepEqual(calls,['https://core.tenant.test',native,web,web,native,web]);
});

test('authenticated fallback, foreground throttle, stale reads, transient errors and suspension',async()=>{
  const paths=[],session=randomUUID();
  let status=404;
  const api=createApiClient({origin,session,fetchImpl:async(url,opts)=>{
    paths.push(url.pathname);
    assert.equal(opts.headers.Authorization,'Bearer '+session);
    assert.equal(opts.redirect,'error');
    if(status===0)throw Error();
    if(url.pathname==='/api/app-switcher')return Response.json(payload());
    if(status===402)return Response.json({code:'LICENSE_SUSPENDED',renewUrl:'https://billing.tenant.test/pay'},{status});
    return Response.json({},{status});
  }});
  const sw=api.switcher;
  await sw.refresh('es');
  await sw.refresh('es',true);
  assert.deepEqual(paths,['/api/entitlements','/api/app-switcher']);
  assert.deepEqual(sw.state().apps.map(x=>x.id),['command-center','core','vibe']);
  assert.ok(!JSON.stringify(sw.state()).includes('https:'));
  for(status of [503,0,200]){
    await sw.refresh();
    assert.equal(sw.revision,1);
  }
  status=402;
  await sw.refresh();
  assert.equal(paths.at(-1),'/api/entitlements');
  assert.deepEqual(sw.state(),{apps:[],suspended:true,canRenew:true});
  assert.equal(await sw.open('core',{}),false);
  const billing=[];
  assert.equal(await sw.open('renew',{shell:{openExternal:url=>billing.push(url)}}),true);
  assert.deepEqual(billing,['https://billing.tenant.test/pay']);
  status=503;
  await sw.refresh();
  assert.equal(sw.state().suspended,true);
  status=200;
  await sw.refresh();
  assert.equal(sw.state().apps.length,3);
  status=402;
  await assert.rejects(api.request('GET','/home'));
  assert.equal(sw.state().suspended,true);
  await sw.refresh();
  assert.equal(paths.at(-1),'/api/home');
  assert.equal(sw.state().suspended,true);
  status=200;
  const pending=sw.refresh();
  api.disconnect();
  await pending;
  assert.deepEqual(sw.state(),{apps:[],suspended:false,canRenew:false});
  await sw.refresh();
  status=401;
  await sw.refresh();
  assert.deepEqual(sw.state().apps,[]);
});

test('revision bumps refresh immediately and principal changes invalidate the previous cache',async()=>{
  let revision=1,user='first',offline=false;
  const switcher=createSwitcher(async()=>{if(offline)throw Error();return payload(revision);},()=>{});
  await switcher.refresh();
  const handle=bridge({switcher,request:async()=>({me:{user_sub:user},entitlements_revision:revision})});
  revision++;
  await handle('GET','/home');
  assert.equal(switcher.revision,2);
  offline=true;
  user='second';
  await handle('GET','/home');
  assert.deepEqual(switcher.state().apps,[]);
});

test('both locales expose all switcher labels and the six packaged icons exist',()=>{
  const keys='aria_label menu_label sheet_title current_badge search_placeholder no_results shortcut_hint loading error retry opening_web close'.split(' ');
  for(const lang of ['en','es']){
    const labels=require('../locales/'+lang+'.json');
    assert.deepEqual(Object.keys(labels).filter(k=>k.startsWith('switcher_')),keys.map(k=>'switcher_'+k));
    assert.ok(keys.every(k=>labels['switcher_'+k]));
  }
  for(const id of ['command-center','core','vibe','pulse','bots','admin'])
    assert.match(read('src/renderer/repo-icons/'+id+'.svg'),/^<svg/);
  assert.match(read('src/renderer/index.html'),/img-src 'self'/);
  assert.match(read('electron-builder.yml'),/packaging\/icon\.icns/);
  assert.match(read('electron-builder.yml'),/packaging\/icon\.ico/);
  assert.match(read('electron-builder.yml'),/packaging\/icon\.png/);
  assert.match(read('electron-builder.yml'),/packaging\/tray\.png/);
  for(const file of ['packaging/icon.png','packaging/icon.ico','packaging/icon.icns','packaging/tray.png'])
    assert.ok(require('node:fs').statSync(file).size>0,file);
});

test('static brand, keyboard menu, modal search, focus restoration and live collapse',()=>{
  const document=new EventTarget();
  class Element {
    constructor(tag){this.tag=tag;this.value='';this.children=[];}
    setAttribute(key,value){this[key]=String(value);}
    removeAttribute(key){delete this[key];}
    append(...nodes){this.children.push(...nodes);}
    replaceChildren(...nodes){this.children=nodes;}
    remove(){root.children=root.children.filter(el=>el!==this);}
    focus(){document.activeElement=this;}
    click(){this.onclick();}
    showModal(){this.open=true;}
    close(){this.open=false;}
    scrollIntoView(){}
  }
  const root=new Element('div'),billing=new Element('section'),opened=[];
  document.createElement=tag=>new Element(tag);
  document.querySelector=s=>s==='#billing'?billing:new Element(s);
  const create=runInNewContext(read('src/renderer/switcher.js')+'\ncreateAppSwitcher',
    {document,navigator:{platform:'Linux'},AbortController});
  const render=create(root,key=>key,{openApp:async id=>opened.push(id)});
  const apps=payload().switcher.entitled_apps;
  const shortcut=()=>document.dispatchEvent(Object.assign(new Event('keydown',{cancelable:true}),{key:'k',ctrlKey:true}));
  const press=key=>root.children.at(-1).onkeydown({key,preventDefault(){},stopPropagation(){}});
  function collapsed(){
    const mark=root.children[0];
    assert.equal(mark.tag,'div');
    assert.equal(mark.onclick,undefined);
    assert.equal(mark['aria-haspopup'],undefined);
    assert.equal(mark.children.length,2);
    assert.equal(shortcut(),true);
  }
  render({apps:[]});collapsed();
  render({apps:apps.slice(0,1)});collapsed();
  render({apps});
  const trigger=root.children[0];
  trigger.click();
  const list=root.children.at(-1).children[1];
  assert.equal(list.role,'menu');
  assert.equal(list.children[0]['aria-current'],'page');
  press('ArrowUp');assert.equal(document.activeElement,list.children[2]);
  press('ArrowDown');assert.equal(document.activeElement,list.children[0]);
  press('End');press('Home');press('Enter');
  assert.equal(document.activeElement,trigger);
  assert.deepEqual(opened,[]);
  assert.equal(shortcut(),false);
  const dialog=root.children.at(-1),input=dialog.children[0].children[1];
  assert.equal(dialog['aria-modal'],'true');
  assert.equal(input.role,'combobox');
  press('Tab');assert.equal(document.activeElement,input);
  input.value='missing';input.oninput();
  assert.equal(dialog.children[2].hidden,false);
  press('Enter');assert.deepEqual(opened,[]);
  input.value='ViB';input.oninput();
  assert.equal(input['aria-activedescendant'],'jump-vibe');
  press('Enter');assert.deepEqual(opened,['vibe']);
  assert.equal(document.activeElement,trigger);
  shortcut();press('Escape');assert.equal(document.activeElement,trigger);
  shortcut();render({apps:[],suspended:true});collapsed();
  assert.equal(billing.hidden,false);
});

test('selecting a localhost Worker accepts localhost switcher apps',async()=>{
  const local='http://localhost:8787',session=randomUUID();
  const localPayload=()=>{
    const data=payload(1,['command-center','vibe']);
    for(const app of data.switcher.entitled_apps)app.web_url=local;
    return data;
  };
  const api=createApiClient({origin,session,fetchImpl:async url=>{
    if(url.pathname==='/api/entitlements')return Response.json(localPayload());
    return Response.json({},{status:404});
  }});
  await api.switcher.refresh();
  assert.deepEqual(api.switcher.state().apps,[]);
  api.setOrigin(local);
  await api.switcher.refresh();
  assert.deepEqual(api.switcher.state().apps.map(app=>app.id),['command-center','vibe']);
});
