'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const source=readFileSync('src/renderer/app.js','utf8');
const start=source.indexOf('async function refresh(background)');
const refresh=source.slice(start,source.indexOf('\n}\n',start)+3);

function screen(formShown){
  const element=()=>({replaceChildren(){},textContent:'',hidden:false});
  const context={drawn:0,sequence:0,home:null,loginError:'',addingAccount:false,qrActive:false,
    request:async()=>{throw Error('401');},account:async()=>({signedIn:false}),accounts:async()=>({accounts:[]}),
    panels:{close(){}},$:selector=>selector==='#queue form.signin'?(formShown?{}:null):element()};
  context.renderLogin=async()=>{context.drawn++;};
  runInNewContext(refresh,context);
  return context;
}

test('the refresh timer leaves an open sign-in form alone, and other refreshes rebuild it',async()=>{
  const open=screen(true);
  await open.refresh(true);
  assert.equal(open.drawn,0);
  await open.refresh();
  assert.equal(open.drawn,1);
  const first=screen(false);
  await first.refresh(true);
  assert.equal(first.drawn,1);
  const expired=screen(true);
  expired.home={};
  await expired.refresh(true);
  assert.equal(expired.drawn,1);
  assert.match(source,/setInterval\(\(\)=>refresh\(true\),30000\)/);
});
