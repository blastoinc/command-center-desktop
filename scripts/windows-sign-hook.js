'use strict';
const fs=require('node:fs');
const path=require('node:path');

// electron-builder creates these two executables inside the NSIS build, where the Azure action cannot
// reach them. The prepare stage copies them out for signing and the package stage puts them back.
const embedded=[[/__uninstaller\.exe$/,'uninstaller.exe'],[/^elevate\.exe$/,'elevate.exe']];

module.exports=async function sign({path:file},packager,{
  stage=process.env.WINDOWS_SIGN_STAGE,
  folder=path.join(__dirname,'../dist/signing')
}={}){
  const name=embedded.find(([pattern])=>pattern.test(path.basename(file)))?.[1];
  if(!name) return;
  const copy=path.join(folder,name);
  if(stage==='prepare'){
    fs.mkdirSync(folder,{recursive:true});
    fs.copyFileSync(file,copy);
  }else if(stage==='package') fs.copyFileSync(copy,file);
  else throw new Error('WINDOWS_SIGN_STAGE must be prepare or package.');
};
