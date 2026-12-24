'use strict';
const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('center',{
  request:(method,path,body)=>ipcRenderer.invoke('control',method,path,body),
  sso:(action,coreUrl)=>ipcRenderer.invoke('control','sso',action,{coreUrl}),
  onSwitcher:fn=>ipcRenderer.on('switcher',(_,state)=>fn(state)),
  openApp:id=>ipcRenderer.invoke('control','switcher','open',id),
  onNavigate:fn=>ipcRenderer.on('navigate',(_,route)=>fn(route))
});
