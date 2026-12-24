'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {bridge,preview,badges,shortcut,deepLink,localeForOS,coreOriginForEnv}=require('../src/main');
test('Core prefers CORE_URL and falls back to BLASTO_CORE_URL',()=>{
  const current='https://core.example',legacy='https://legacy.example';
  assert.equal(coreOriginForEnv({CORE_URL:current}),current);
  assert.equal(coreOriginForEnv({CORE_URL:current,BLASTO_CORE_URL:legacy}),current);
  assert.equal(coreOriginForEnv({BLASTO_CORE_URL:legacy}),legacy);
  assert.equal(coreOriginForEnv({CORE_URL:'',BLASTO_CORE_URL:legacy}),legacy);
  assert.equal(coreOriginForEnv({}),undefined);
});
test('theme preference defaults to system and caches light or dark',()=>{
  const {theme}=require('../src/main');
  const fs=require('node:fs');
  const os=require('node:os');
  const path=require('node:path');
  assert.equal(theme.normalize('sepia'),'system');
  assert.equal(theme.resolve('system',true),'dark');
  assert.equal(theme.resolve('light',true),'light');
  assert.equal(theme.background('dark'),'#141318');
  assert.equal(theme.background('light'),'#F8F7FC');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cc-theme-'));
  assert.equal(theme.readCache(dir),'system');
  assert.equal(theme.writeCache(dir,'dark'),'dark');
  assert.equal(theme.readCache(dir),'dark');
  fs.rmSync(dir,{recursive:true,force:true});
});
test('OS locale maps Spanish variants to es and falls back to en',()=>{
  for(const value of ['es','es-MX','ES-419','es_ES']) assert.equal(localeForOS(value),'es');
  for(const value of ['en-GB','fr-FR','',undefined]) assert.equal(localeForOS(value),'en');
});
test('settings use the OS language unless a saved preference overrides it',async()=>{
  const handle=bridge({defaultLocale:'es',request:async(method,path,body,locale)=>locale});
  const initial=await handle('settings',null);
  assert.equal(initial.locale,'es');
  assert.match(initial.help,/Revise/);
  assert.equal(await handle('GET','/bots'),'es');
  assert.equal((await handle('settings','en')).locale,'en');
  assert.equal(await handle('GET','/bots'),'en');
  await assert.rejects(handle('settings','fr'));
  assert.equal((await handle('settings')).locale,'es');
});
test('shortcut, tray count, persistent notification deduplication and deep links',()=>{
  assert.equal(shortcut,'CommandOrControl+Shift+Space');
  assert.equal(deepLink('blasto-command-center://chief'),'chief');
  assert.equal(deepLink('blasto-command-center://home/../other'),undefined);
  const counts=[],notes=[];
  const update=badges(n=>counts.push(n),s=>notes.push(s));
  const items=['parked','blocked','hard_drift','error'].map(reason=>({id:reason,title:'QA',reason}));
  update(items,{});update(items,{});update([],{});
  assert.deepEqual(counts,[4,4,0]);assert.equal(notes.length,4);
});
test('IPC scopes, EN/ES parity and preview',async()=>{
  const handle=bridge({plane:preview()});
  const en=await handle('settings','en');
  assert.equal((await handle('GET','/home')).attention.length,1);
  const es=await handle('settings','es',{role:'viewer'});
  assert.deepEqual(Object.keys(en.labels),Object.keys(es.labels));
  assert.match(es.help,/Revise/);
  await assert.rejects(handle('POST','/bots/qa/action',{action:'approve'}),{status:403});
  await handle('settings','en',{role:'team_lead'});
  assert.equal((await handle('GET','/home')).attention.length,0);
  await assert.rejects(handle('POST','/bots/qa/action',{action:'pause'}),{status:403});
  const remote=bridge({request:async()=>({})});
  await assert.rejects(remote('settings','en',{role:'owner'}));
  await assert.rejects(remote('GET','//external'));
});
