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
    panels:{close(){}},clearDashboard(){},$:selector=>selector==='#queue form.signin'?(formShown?{}:null):element()};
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

const part=name=>{
  const from=source.indexOf(name);
  assert.ok(from>=0,name);
  return source.slice(from,source.indexOf('\n}\n',from)+3);
};
function menuScreen(accounts=[]){
  const nodes={};
  const make=()=>({hidden:true,children:[],textContent:'',setAttribute(){},replaceChildren(...items){this.children=items;},append(...items){this.children.push(...items);}});
  const context={home:{},addingAccount:false,shownAccount:undefined,sequence:4,loginError:'',log:[],t:key=>key,
    $:selector=>nodes[selector]??=make(),node:(tag,text,onclick)=>Object.assign(make(),{textContent:text,onclick}),
    accounts:async()=>({accounts,activeAccountId:accounts[0]?.id??null}),avatarNode:account=>account,hostOf:value=>value,
    panels:{close(){context.log.push('close');}},renderLogin:async()=>{context.log.push('form');}};
  runInNewContext(['function closeAccountMenu()','async function renderAccountSwitcher(','function fillAccountMenu(','function clearDashboard()'].map(part).join('\n'),context);
  return {context,nodes};
}

test('a session that could not be saved still has a sign-out button',async()=>{
  for(const accounts of [[],[{id:'one',email:'one@example.com'}]]){
    const {context,nodes}=menuScreen(accounts);
    await context.renderAccountSwitcher({email:'sam@example.com',displayName:'Sam',baseUrl:'https://sam.example'});
    assert.equal(nodes['#account'].hidden,false);
    nodes['#account-button'].onclick({stopPropagation(){}});
    assert.ok(nodes['#account-menu'].children.some(item=>item.textContent==='sso_signOutAccount'));
    assert.equal(nodes['#account-button'].title,'Sam');
  }
  const {context,nodes}=menuScreen();
  await context.renderAccountSwitcher();
  assert.equal(nodes['#account'].hidden,true);
});

test('adding an account removes the dashboard controls before the form appears',async()=>{
  const {context,nodes}=menuScreen([{id:'one',email:'one@example.com'}]);
  await context.renderAccountSwitcher();
  nodes['#account-button'].onclick({stopPropagation(){}});
  context.$('nav').children=['bots'];
  context.$('#notice').children=['usage'];
  context.$('form').hidden=false;
  await nodes['#account-menu'].children.find(item=>item.textContent==='sso_addAccount').onclick();
  assert.deepEqual([nodes.nav.children.length,nodes['#notice'].children.length,nodes.form.hidden,nodes['#account'].hidden],[0,0,true,true]);
  assert.equal(context.sequence,5);
  assert.deepEqual(context.log,['close','form']);
});
