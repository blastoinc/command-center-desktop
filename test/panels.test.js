'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');

test('a panel reports once when it closes or gives way to another one',t=>{
  const element=()=>({append(){},prepend(){},replaceChildren(){},querySelector:()=>null});
  const before=globalThis.document;
  globalThis.document={createElement:element};
  t.after(()=>{globalThis.document=before;delete globalThis.createPanels;});
  require('../src/renderer/panels.js');
  const panels=globalThis.createPanels(element(),async()=>({}),()=>{},()=>null,key=>key);
  let ended=0;
  panels.panel('Link');
  panels.onDismiss(()=>{ended++;});
  panels.close();
  panels.close();
  assert.equal(ended,1);
  panels.panel('Link');
  panels.onDismiss(()=>{ended++;});
  panels.panel('Settings');
  assert.equal(ended,2);
});
