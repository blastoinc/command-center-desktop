'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const theme=require('../src/theme');
const read=file=>fs.readFileSync(path.join(__dirname,'..',file),'utf8');

test('locked 06 light and 03 dark tokens ship with the desktop shell',()=>{
  const html=read('src/renderer/index.html');
  const tokens=read('src/renderer/brand/blasto-ui.css');
  const styles=read('src/renderer/styles.css');
  assert.match(html,/data-module="command-center"/);
  assert.match(html,/theme-head\.js/);
  assert.match(html,/data-blasto-theme-control|id="settings"/);
  for(const value of ['#F8F7FC','#F0EEF9','#FFFFFF','#161529','#5B587A','#E3E0F2','#CDC8E8','#7C3AED',
    '#141318','#1B1A22','#1E1D24','#262530','#F6F5FA','#A4A1B5','#2E2C3A','#3F3C50','#FF785A',
    '#0D9488','#EA580C','#E11D48','#38BDF8','#8B5CF6','#34D399','#FBBF24','#FB7185','#60A5FA','#C084FC'])
    assert.match(tokens,new RegExp(value));
  assert.match(tokens,/Outfit/);
  assert.match(tokens,/Geist/);
  assert.match(tokens,/border-radius: var\(--blasto-radius-md\)/);
  assert.doesNotMatch(styles,/#086459|#f4f6f4|#172d31|#ad4828|#fffefa|#249f90/);
  assert.match(read('src/renderer/theme-head.js'),/blasto\.theme_preference/);
  assert.match(read('src/renderer/app.js'),/theme_preference|persistTheme|settingsPanel/);
});

test('theme helpers reject unknown values and resolve system from the OS',()=>{
  assert.deepEqual(theme.VALUES,['system','light','dark']);
  assert.equal(theme.normalize(undefined),'system');
  assert.equal(theme.resolve('dark',false),'dark');
  assert.equal(theme.resolve('system',false),'light');
});
