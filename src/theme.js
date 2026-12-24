'use strict';
const fs=require('node:fs');
const path=require('node:path');

const VALUES=['system','light','dark'];
const KEY='blasto.theme_preference';
const LIGHT_BG='#F8F7FC';
const DARK_BG='#141318';

function normalize(value){
  return value==='light'||value==='dark'?value:'system';
}
function cacheFile(directory){
  return path.join(directory,KEY);
}
function readCache(directory){
  try{return normalize(JSON.parse(fs.readFileSync(cacheFile(directory),'utf8')).theme_preference);}
  catch{return 'system';}
}
function writeCache(directory,preference){
  const theme_preference=normalize(preference);
  fs.mkdirSync(directory,{recursive:true});
  fs.writeFileSync(cacheFile(directory),JSON.stringify({theme_preference}),{mode:0o600});
  return theme_preference;
}
function resolve(preference,dark){
  const theme_preference=normalize(preference);
  return theme_preference==='system'?(dark?'dark':'light'):theme_preference;
}
function background(resolved){
  return resolved==='dark'?DARK_BG:LIGHT_BG;
}
function applyNative(nativeTheme,preference){
  nativeTheme.themeSource=normalize(preference);
}

module.exports={VALUES,KEY,LIGHT_BG,DARK_BG,normalize,cacheFile,readCache,writeCache,resolve,background,applyNative};
