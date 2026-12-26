'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const verifier=import('../scripts/verify-compiled.mjs');
const main='dist-app/main.js';
const good=()=>({[main]:'main','dist-app/renderer/switcher.js':'switcher',
  ...Object.fromEntries(['command-center','core','vibe','pulse','bots','admin'].map(id=>['dist-app/renderer/repo-icons/'+id+'.svg','svg'])),'dist-app/preload.js':'preload','dist-app/renderer/index.html':'html',
  'dist-app/renderer/styles.css':'css','dist-app/renderer/markdown.js':'markdown',
  'dist-app/renderer/panels.js':'panels',
  'dist-app/renderer/app.js':'app','dist-app/renderer/theme-head.js':'theme',
  'dist-app/renderer/brand/blasto-ui.css':'kitcss','dist-app/renderer/brand/blasto-ui.js':'kitjs',
  'docs/en.md':'help','docs/es.md':'ayuda',LICENSE:'license',
  'package.json':JSON.stringify({main})});
function pack(files){
  const root={files:{}},contents=[];
  let offset=0;
  for(const [name,text] of Object.entries(files)){
    const parts=name.split('/'),last=parts.pop(),content=Buffer.from(text);
    let directory=root;
    for(const part of parts) directory=directory.files[part]??={files:{}};
    directory.files[last]={size:content.length,offset:String(offset)};
    offset+=content.length;contents.push(content);
  }
  const json=Buffer.from(JSON.stringify(root)),padded=Math.ceil(json.length/4)*4,head=Buffer.alloc(16+padded);
  [4,padded+8,padded+4,json.length].forEach((value,i)=>head.writeUInt32LE(value,i*4));
  json.copy(head,16);
  return Buffer.concat([head,...contents]);
}

test('compiled-only check reads the ASAR and rejects anything but the bundle',async t=>{
  const {readAsar,findArchives,problems}=await verifier;
  const dist=fs.mkdtempSync(path.join(os.tmpdir(),'cc-asar-'));
  t.after(()=>fs.rmSync(dist,{recursive:true,force:true}));
  const resources=path.join(dist,'linux-unpacked/resources'),file=path.join(resources,'app.asar');
  fs.mkdirSync(resources,{recursive:true});
  assert.deepEqual(findArchives(dist),[]);
  const check=files=>{fs.writeFileSync(file,pack(files));return problems(readAsar(file),true);};
  assert.deepEqual(check(good()),[]);
  assert.deepEqual(findArchives(dist),[file]);
  assert.equal(readAsar(file).get('docs/es.md').toString(),'ayuda');
  for(const name of ['src/main.js','locales/en.json','test/a.js','spec/service.blastospec','scripts/build.mjs',
    'dist-app/main.js.map','dist-app/main.ts','dist-app/view.tsx','dist-app/tool.py','contracts/api-v1.json'])
    assert.equal(check({...good(),[name]:'x'}).length,1,name);
  assert.match(check({...good(),[main]:'//# sourceMappingURL=main.js.map'})[0],/source map/);
  assert.match(check({...good(),'package.json':'{"main":"src/main.js"}'})[0],/does not start/);
  const {[main]:_,...missing}=good();
  assert.match(check(missing)[0],/main\.js is missing/);
  fs.writeFileSync(file,'not an archive at all');
  assert.throws(()=>readAsar(file),/not an ASAR/);
});
