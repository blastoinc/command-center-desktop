'use strict';
const {contextBridge,ipcRenderer}=require('electron');
try{
  const pref=ipcRenderer.sendSync('theme-cache');
  if(pref==='light'||pref==='dark'||pref==='system')localStorage.setItem('blasto.theme_preference',pref);
}catch{}
contextBridge.exposeInMainWorld('center',{
  request:(method,path,body)=>ipcRenderer.invoke('control',method,path,body),
  sso:(action,coreUrl,baseUrl)=>ipcRenderer.invoke('control','sso',action,{coreUrl,baseUrl}),
  accounts:(action,id)=>ipcRenderer.invoke('control','accounts',action,{id}),
  qr:(scope,action,body)=>ipcRenderer.invoke('control',scope,action,body||{}),
  theme:(action,theme_preference)=>ipcRenderer.invoke('control','theme',action,{theme_preference}),
  onSwitcher:fn=>ipcRenderer.on('switcher',(_,state)=>fn(state)),
  onAccounts:fn=>ipcRenderer.on('accounts',()=>fn()),
  openApp:id=>ipcRenderer.invoke('control','switcher','open',id),
  onNavigate:fn=>ipcRenderer.on('navigate',(_,route)=>fn(route))
});
