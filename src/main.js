'use strict';
const path=require('node:path');
const fs=require('node:fs');
const {pathToFileURL}=require('node:url');
const {ControlPlane}=require('../preview/control-plane');
const {createApiClient}=require('./api-client');
const {createCoreSso}=require('./core-sso');
const {validOrigin,incomingOrigin}=require('./switcher');
const theme=require('./theme');
const shortcut='CommandOrControl+Shift+Space';
const page=path.join(__dirname,'renderer/index.html');
const protocol='blasto-command-center';
const languages={en:require('../preview/locales/en.json'),es:require('../preview/locales/es.json')};
const roles=['owner','admin','store_manager','team_lead','operator','viewer'];
function localeForOS(value){
  return /^es/i.test(value)?'es':'en';
}
function coreOriginForEnv(env){
  return env.CORE_URL||env.BLASTO_CORE_URL;
}
function deepLink(value,origin,localMode){
  // Never move a launch or Core session to an origin supplied by another process.
  const tenant=incomingOrigin(value,localMode);
  if(tenant)return tenant===validOrigin(origin,localMode)?'home':undefined;
  return /^blasto-command-center:\/\/(home|chief|attention|help)\/?$/.exec(value)?.[1];
}
function preview(){
  const plane=new ControlPlane({manifest:{tenant_id:'preview',products:['pulse','vibe'],bots:['qa'],
    standards:['vibe','pulse'],revision:1,package_tier:'preview',policy:'fair_use_pause',monthly_allowance:10,rpm:10,tpm:20000}});
  plane.ingest({tenant_id:'preview',bot_id:'qa',role_category:'qa',display_name:'QA',store_ids:['4'],
    product_scope:['vibe'],status:'needs_approval',pending_approvals:1,current_objective:'QA',last_heartbeat_at:new Date().toISOString()});
  return plane;
}
function bridge({plane,switcher,request,sso,discoverSso,coreUrl,trust,clearTrust,saveAudit,notify=()=>{},defaultLocale='en'}){
  let locale=defaultLocale,role='owner',principal;
  return async function handle(method,route,body={}){
    if(method==='settings'){
      const selected=route??defaultLocale;
      if(typeof selected!=='string'||!Object.hasOwn(languages,selected)) throw Error();
      if(body.role!==undefined){
        if(!plane||!roles.includes(body.role)) throw Error();
        role=body.role;
      }
      locale=selected;
      return {locale,labels:languages[locale],roles:plane?roles:[],role,
        help:fs.readFileSync(path.join(__dirname,'../docs',locale+'.md'),'utf8')};
    }
    if(method==='sso'){
      if(plane||!sso) return {available:false,signedIn:false};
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
      if(plane||!trust) return route==='discover'?{}:{ok:false,code:'unavailable'};
      const result=await trust(route,body,locale);
      if(route!=='export'||!result.ok) return result;
      try{
        const content=body.format==='csv'?result.csv:JSON.stringify(result,null,2);
        return {ok:true,saved:await saveAudit(body.format,content)};
      }catch{return {ok:false,code:'unavailable'};}
    }
    if(!['GET','POST','PATCH','PUT'].includes(method)||!/^\/[a-zA-Z0-9_./-]+$/.test(route)
      ||route.includes('..')||route.includes('//')||route==='/sync/stream') throw Error();
    const result=plane?await plane.session({role,user_id:'preview',tenant_id:'preview',
      store_ids:role==='store_manager'?['4']:[],team_ids:role==='team_lead'?['qa']:[]},{locale,surface:'desktop'})(method,route,body)
      :await request(method,route,body,locale);
    if(route==='/home'){
      const key=JSON.stringify([result.me,result.modules]);
      if(principal!==undefined&&principal!==key){
        clearTrust?.();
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
  const local=!app.isPackaged&&process.env.COMMAND_CENTER_PREVIEW==='1';
  const origin=process.env.COMMAND_CENTER_URL;
  const localMode=process.env.BLASTO_LOCAL_MODE==='true';
  const routeFor=url=>deepLink(url,origin,localMode);
  const coreUrl=coreOriginForEnv(process.env);
  let sessionChanged=()=>{};
  const sso=local?null:createCoreSso({openExternal:url=>e.shell.openExternal(url),
    clientId:process.env.BLASTO_CORE_CLIENT_ID||undefined,onChange:signedIn=>sessionChanged(signedIn)});
  const api=local?null:createApiClient({origin,localMode,
    onSwitcher:state=>win?.webContents.send('switcher',state),session:process.env.COMMAND_CENTER_SESSION,
    coreOrigin:coreUrl,coreSession:process.env.BLASTO_CORE_SESSION,sso});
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
    win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    win.webContents.on('will-navigate',event=>event.preventDefault());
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
    const saveAudit=async(format,content)=>{
      const {canceled,filePath}=await e.dialog.showSaveDialog(win,{defaultPath:'audit.'+format});
      if(canceled) return false;
      await fs.promises.writeFile(filePath,content,{mode:0o600});
      return true;
    };
    const handle=bridge({plane:local?preview():null,...api,sso,coreUrl,saveAudit,notify,defaultLocale});
    sessionChanged=signedIn=>{
      api.clearTrust();api.disconnect();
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
          if(!local&&api?.configured){
            try{
              const saved=await api.request('PUT','/profile/theme',{theme_preference:preference},streamLocale||defaultLocale);
              synced=saved?.synced===true;
            }catch{synced=false;}
          }
          return {theme_preference:preference,synced};
        }
        if(action==='sync'){
          if(local||!api?.configured) return {theme_preference:theme.readCache(themeDir),synced:false};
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
module.exports={shortcut,bridge,badges,preview,deepLink,launch,localeForOS,coreOriginForEnv,theme};
if(require.main===module) launch(require('electron'));
