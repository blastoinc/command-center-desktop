'use strict';
const path=require('node:path');
const fs=require('node:fs');
const {pathToFileURL}=require('node:url');
const {createApiClient}=require('./api-client');
const {createCoreSso,coreIssuer}=require('./core-sso');
const {validOrigin,incomingOrigin}=require('./switcher');
const theme=require('./theme');
const shortcut='CommandOrControl+Shift+Space';
const page=path.join(__dirname,'renderer/index.html');
const protocol='blasto-command-center';
const languages={en:require('../locales/en.json'),es:require('../locales/es.json')};
function localeForOS(value){
  return /^es/i.test(value)?'es':'en';
}
function coreOriginForEnv(env){
  return env.CORE_URL||env.BLASTO_CORE_URL;
}
function coreDashboard(value){
  try{return coreIssuer(value)+'/';}catch{return;}
}
function safeExternalUrl(value){
  try{
    const url=new URL(value);
    if(url.protocol==='mailto:') return url.href;
    if((url.protocol==='http:'||url.protocol==='https:')&&!url.username&&!url.password) return url.href;
  }catch{}
}
function deepLink(value,origin,localMode){
  // Never move a launch or Core session to an origin supplied by another process.
  const workspace=incomingOrigin(value,localMode);
  if(workspace)return workspace===validOrigin(origin,localMode)?'home':undefined;
  return /^blasto-command-center:\/\/(home|chief|attention|help)\/?$/.exec(value)?.[1];
}
function bridge({switcher,request,sso,discoverSso,coreUrl,openExternal,notify=()=>{},defaultLocale='en'}){
  let locale=defaultLocale,principal;
  async function coreOrigin(){
    if(sso?.active){
      const credentials=await sso.credentials().catch(()=>null);
      if(credentials?.origin) return credentials.origin;
    }
    if(coreUrl) return coreUrl;
    if(discoverSso){
      const status=await discoverSso(locale).catch(()=>null);
      if(status?.coreUrl) return status.coreUrl;
    }
  }
  return async function handle(method,route,body={}){
    if(method==='settings'){
      const selected=route??defaultLocale;
      if(typeof selected!=='string'||!Object.hasOwn(languages,selected)||body.role!==undefined) throw Error();
      locale=selected;
      let origin=coreUrl;
      if(sso?.active){
        const credentials=await sso.credentials().catch(()=>null);
        if(credentials?.origin) origin=credentials.origin;
      }
      return {locale,labels:languages[locale],roles:[],
        help:fs.readFileSync(path.join(__dirname,'../docs',locale+'.md'),'utf8'),
        coreUrl:coreDashboard(origin)};
    }
    if(method==='sso'){
      if(!sso) return {available:false,signedIn:false};
      switch(route){
        case 'status':{
          const status=await discoverSso(locale);
          return {available:status.available,signedIn:sso.signedIn,coreUrl:status.coreUrl||coreUrl};
        }
        case 'signIn': return sso.signIn(body.coreUrl,languages[locale].sso_return);
        case 'signOut': return sso.signOut();
        case 'cancel': sso.cancel();return {ok:true};
        default: throw Error();
      }
    }
    if(method==='trust'){
      if(route!=='open'||!openExternal) return {ok:false,code:'unavailable'};
      const dashboard=coreDashboard(await coreOrigin());
      if(!dashboard) return {ok:false,code:'unavailable'};
      try{await openExternal(dashboard);return {ok:true};}
      catch{return {ok:false,code:'unavailable'};}
    }
    if(!['GET','POST','PATCH','PUT'].includes(method)||!/^\/[a-zA-Z0-9_./-]+$/.test(route)
      ||route.includes('..')||route.includes('//')||route==='/sync/stream') throw Error();
    const result=await request(method,route,body,locale);
    if(route==='/home'){
      const key=JSON.stringify([result.me,result.modules]);
      if(principal!==undefined&&principal!==key){
        if(!switcher?.state().suspended)switcher?.clear();
        void switcher?.refresh(locale);
      }
      principal=key;
      notify(result.attention,languages[locale]);
    }
    const revision=result?.switcher?.revision??result?.entitlements?.revision??result?.entitlements_revision
      ??(route==='/entitlements'?result?.revision:undefined);
    if(switcher&&(route==='/entitlements/sync'||revision>(switcher.revision??-1)))void switcher.refresh(locale);
    return result;
  };
}
function badges(update,notify){
  let seen=new Set();
  return (items,t)=>{
    update(items.length);
    for(const i of items) if(!seen.has(i.id)&&['error','blocked','needs_approval','hard_drift','parked'].includes(i.reason))
      notify(i.title+' · '+t[i.reason]);
    seen=new Set(items.map(i=>i.id));
  };
}
function launch(e){
  const {app,BrowserWindow,ipcMain,globalShortcut,Notification,Tray,Menu,nativeImage}=e;
  if(!app.requestSingleInstanceLock()){app.quit();return;}
  const origin=process.env.COMMAND_CENTER_URL;
  const localMode=process.env.BLASTO_LOCAL_MODE==='true';
  const routeFor=url=>deepLink(url,origin,localMode);
  const coreUrl=coreOriginForEnv(process.env);
  let sessionChanged=()=>{};
  const sso=createCoreSso({openExternal:url=>e.shell.openExternal(url),
    clientId:process.env.BLASTO_CORE_CLIENT_ID||undefined,onChange:signedIn=>sessionChanged(signedIn)});
  const api=createApiClient({origin,localMode,
    onSwitcher:state=>win?.webContents.send('switcher',state),session:process.env.COMMAND_CENTER_SESSION,sso});
  // Keep the launch credential out of child process environments.
  delete process.env.COMMAND_CENTER_SESSION;
  delete process.env.BLASTO_CORE_SESSION;
  let win,tray,quitting=false,pending;
  const focus=route=>{
    if(!win||win.webContents.isLoading()){pending=route;return;}
    if(win.isMinimized())win.restore();
    win.show();win.focus();win.webContents.send('navigate',route);
  };
  app.setAsDefaultProtocolClient(protocol);
  app.on('open-url',(event,url)=>{event.preventDefault();const route=routeFor(url);if(route)focus(route);});
  app.on('second-instance',(_,args)=>{
    const route=args.map(routeFor).find(Boolean);
    if(route||!args.some(a=>a.startsWith(protocol+':')))focus(route||'home');
  });
  app.on('before-quit',()=>{quitting=true;globalShortcut.unregisterAll();});
  app.whenReady().then(()=>{
    const defaultLocale=localeForOS(app.getLocale());
    const themeDir=app.getPath('userData');
    const cachedTheme=theme.readCache(themeDir);
    theme.applyNative(e.nativeTheme,cachedTheme);
    ipcMain.on('theme-cache',event=>{event.returnValue=theme.readCache(themeDir);});
    win=new BrowserWindow({width:1080,height:820,title:'Command Center',
      backgroundColor:theme.background(theme.resolve(cachedTheme,e.nativeTheme.shouldUseDarkColors)),
      webPreferences:{
      preload:path.join(__dirname,'preload.js'),sandbox:true,contextIsolation:true,nodeIntegration:false}});
    win.webContents.setWindowOpenHandler(({url})=>{
      const safe=safeExternalUrl(url);
      if(safe) void e.shell.openExternal(safe);
      return {action:'deny'};
    });
    win.webContents.on('will-navigate',(event,url)=>{
      event.preventDefault();
      const safe=safeExternalUrl(url);
      if(safe) void e.shell.openExternal(safe);
    });
    win.on('close',event=>{if(!quitting){event.preventDefault();win.hide();}});
    win.webContents.once('did-finish-load',()=>focus(pending||process.argv.map(routeFor).find(Boolean)||'home'));
    const icon=count=>{
      const bitmap=Buffer.alloc(16*16*4);
      for(let i=0;i<256;i++){
        const x=i%16,y=i>>4;
        if((x-7)**2+(y-8)**2<48) bitmap.writeUInt32LE(0xffec4899,i*4);
        if(count&&(x-12)**2+(y-3)**2<14) bitmap.writeUInt32LE(0xffea580c,i*4);
      }
      return nativeImage.createFromBitmap(bitmap,{width:16,height:16});
    };
    tray=new Tray(icon(0));
    tray.on('click',()=>focus('home'));
    const menu=t=>tray.setContextMenu(Menu.buildFromTemplate([
      {label:'Command Center',click:()=>focus('home')},{label:t.chief,click:()=>focus('chief')},
      {label:t.quit,click:()=>app.quit()}]));
    menu(languages[defaultLocale]);
    const notify=badges(n=>{
      app.setBadgeCount(n);tray.setImage(icon(n));tray.setToolTip('Command Center · '+n);
      if(process.platform==='darwin')tray.setTitle(n?String(n):'');
    },body=>{
      if(Notification.isSupported()){
        const note=new Notification({title:'Command Center',body,timeoutType:'never'});
        note.on('click',()=>focus('attention'));note.show();
      }
    });
    const handle=bridge({...api,sso,coreUrl,openExternal:url=>e.shell.openExternal(url),notify,defaultLocale});
    sessionChanged=signedIn=>{
      api.disconnect();
      if(signedIn){void api.switcher.refresh(streamLocale);focus('refresh');return;}
      notify([],{});
      win.webContents.send('navigate','refresh');
    };
    let streamLocale;
    win.on('focus',()=>{if(api?.configured&&streamLocale)void api.switcher.refresh(streamLocale,true);});
    const stream=async()=>{
      if(api.configured)try{
        await api.stream(streamLocale,()=>{
          void api.switcher.refresh(streamLocale);
          win.webContents.send('navigate','refresh');
        });
      }catch{/* Reconnect after sleep or network loss. */}
      if(!quitting)setTimeout(stream,1200);
    };
    ipcMain.handle('control',async(event,...args)=>{
      if(event.senderFrame!==win.webContents.mainFrame||event.senderFrame.url!==pathToFileURL(page).href) throw Error();
      if(args[0]==='theme'){
        const action=args[1],body=args[2]||{};
        if(action==='get') return {theme_preference:theme.readCache(themeDir)};
        if(action==='set'){
          const preference=theme.writeCache(themeDir,body.theme_preference);
          theme.applyNative(e.nativeTheme,preference);
          win.setBackgroundColor(theme.background(theme.resolve(preference,e.nativeTheme.shouldUseDarkColors)));
          let synced=false;
          if(api?.configured){
            try{
              const saved=await api.request('PUT','/profile/theme',{theme_preference:preference},streamLocale||defaultLocale);
              synced=saved?.synced===true;
            }catch{synced=false;}
          }
          return {theme_preference:preference,synced};
        }
        if(action==='sync'){
          if(!api?.configured) return {theme_preference:theme.readCache(themeDir),synced:false};
          try{
            const remote=await api.request('GET','/profile/theme',{},streamLocale||defaultLocale);
            if(theme.VALUES.includes(remote?.theme_preference)){
              const preference=theme.writeCache(themeDir,remote.theme_preference);
              theme.applyNative(e.nativeTheme,preference);
              win.setBackgroundColor(theme.background(theme.resolve(preference,e.nativeTheme.shouldUseDarkColors)));
              return {theme_preference:preference,synced:true};
            }
          }catch{/* Keep the device cache when Core is unavailable. */}
          return {theme_preference:theme.readCache(themeDir),synced:false};
        }
        throw Error();
      }
      if(args[0]==='switcher'){
        if(args[1]==='state')return api?.switcher.state()??{apps:[]};
        if(args[1]==='open'&&api)return api.switcher.open(args[2],e).catch(()=>false);
        return false;
      }
      const result=await handle(...args);
      if(args[0]==='settings'){
        const firstSettings=streamLocale===undefined;
        streamLocale=result.locale;
        menu(result.labels);
        if(firstSettings&&api){
          if(api.configured)void api.switcher.refresh(streamLocale);
          void stream();
        }
      }
      return result;
    });
    globalShortcut.register(shortcut,()=>focus('chief'));
    win.loadFile(page);
  });
}
module.exports={shortcut,bridge,badges,deepLink,launch,localeForOS,coreOriginForEnv,coreDashboard,safeExternalUrl,theme};
if(require.main===module) launch(require('electron'));
