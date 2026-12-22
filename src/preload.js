'use strict';
const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('center',{
  request:(method,path,body)=>ipcRenderer.invoke('control',method,path,body),
  onNavigate:fn=>ipcRenderer.on('navigate',(_,route)=>fn(route))
});
