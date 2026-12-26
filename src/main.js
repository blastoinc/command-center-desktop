'use strict';
const path=require('node:path');
const fs=require('node:fs');
const {pathToFileURL}=require('node:url');
const {createApiClient}=require('./api-client');
const {createCoreSso,coreIssuer}=require('./core-sso');
const {validOrigin,incomingOrigin}=require('./switcher');
const {createSharedAccounts,normalizeBlastoUrl,allowedOrigin,accountId}=require('./shared-accounts');
const {createQrLogin}=require('./qr-login');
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
function iconPath(name,packaged,resourcesPath){
  return packaged?path.join(resourcesPath,name):path.join(__dirname,'../packaging',name);
}
function bridge({switcher,request,sso,discoverSso,coreUrl,openExternal,notify=()=>{},defaultLocale='en',
  accounts,connect,accountState,qr}){
  let locale=defaultLocale,principal,signInTurn=0,qrTicket=0;
  // The sign-in page also ends its QR code while a saved account or a browser sign-in is still opening.
  function stopQr(){
    signInTurn++;
    qrTicket=0;
    if(accountState?.cancelQr) accountState.cancelQr();
    else qr?.cancel();
  }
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
          const status=discoverSso?await discoverSso(locale):{available:true};
          const result={available:Boolean(status.available||connect),signedIn:sso.signedIn,coreUrl:status.coreUrl||coreUrl};
          if(accountState){
            const {baseUrl,unsaved}=accountState();
            result.baseUrl=baseUrl;
            if(unsaved) result.unsaved=unsaved;
          }
          return result;
        }
        case 'signIn':{
          const ticket=++signInTurn;
          // A browser sign-in replaces a QR code, even one that Core is still making.
          qr?.cancel();
          if(connect){
            const baseUrl=normalizeBlastoUrl(body.baseUrl);
            // A self-hosted sign-in must name a valid Worker. Do not keep the previous one.
            if(!baseUrl) return {ok:false,code:'invalid_url'};
            const ready=await connect(baseUrl,body.coreUrl);
            // Cancel during Worker discovery must not open the browser afterwards.
            if(ticket!==signInTurn) return {ok:false,code:'cancelled'};
            if(!ready.ok) return ready;
            return sso.signIn(ready.coreUrl,languages[locale].sso_return,ready.commit);
          }
          return sso.signIn(body.coreUrl,languages[locale].sso_return);
        }
        case 'signOut': return sso.signOut();
        case 'cancel': sso.cancel();stopQr();return {ok:true};
        case 'qrStart':{
          if(!qr||!connect) return {ok:false,code:'failed'};
          const ticket=++signInTurn;
          const baseUrl=normalizeBlastoUrl(body.baseUrl);
          if(!baseUrl) return {ok:false,code:'invalid_url'};
          // Only one sign-in may finish, so the QR code replaces a browser sign-in that is still open.
          sso.cancel();
          const ready=await connect(baseUrl,body.coreUrl);
          if(ticket!==signInTurn) return {ok:false,code:'cancelled'};
          if(!ready.ok) return ready;
          try{
            const started=await qr.start({mode:'approve',coreUrl:ready.coreUrl,baseUrl});
            // Whatever replaced this code already dropped it. Cancelling here would end the newer code.
            if(ticket!==signInTurn) return {ok:false,code:'cancelled'};
            qrTicket=ticket;
            return started;
          }catch{return {ok:false,code:'failed'};}
        }
        case 'qrPoll':{
          if(!qr) return {ok:false,code:'failed'};
          const ticket=qrTicket;
          try{
            const result=await qr.poll();
            if(result.status==='approved'){
              if(!ticket||ticket!==signInTurn) return {ok:false,code:'cancelled'};
              const completed=await accountState.completeQr(result);
              if(ticket!==signInTurn) return {ok:false,code:'cancelled'};
              return completed;
            }
            const {tokens,profile,...safe}=result;
            return safe;
          }catch{return {ok:false,code:'failed'};}
        }
        case 'qrCancel': stopQr();return {ok:true};
        default: throw Error();
      }
    }
    if(method==='accounts'){
      if(!accounts) return {schemaVersion:1,activeAccountId:null,accounts:[]};
      switch(route){
        case 'status': return accounts.snapshot();
        case 'switch': return accountState.switchTo(body.id);
        case 'add': return {ok:true,adding:true};
        case 'signOut': return accountState.signOutCurrent();
        case 'signOutAll': return accountState.signOutAll();
        case 'restore': return accountState.restore();
        case 'qrLink': return accountState.startQrLink();
        case 'qrPoll':{
          if(!qr) return {ok:false,code:'failed'};
          try{
            const result=await qr.poll();
            const {tokens,profile,...safe}=result;
            return safe;
          }catch{return {ok:false,code:'failed'};}
        }
        case 'qrCancel': qr?.cancel();return {ok:true};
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
  let origin=allowedOrigin(process.env.COMMAND_CENTER_URL)||process.env.COMMAND_CENTER_URL;
  const localFor=value=>process.env.BLASTO_LOCAL_MODE==='true'||Boolean(value&&/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(value));
  let localMode=localFor(origin);
  const routeFor=url=>deepLink(url,origin,localMode);
  const coreUrl=coreOriginForEnv(process.env);
  let sessionChanged=()=>{};
  const accounts=createSharedAccounts();
  const qr=createQrLogin({clientId:process.env.BLASTO_CORE_CLIENT_ID||undefined});
  let currentBaseUrl=origin,currentAccountId=null,applying=false,completingQr=false;
  const sharedTokens=current=>{
    // Restore updates the session before currentAccountId, so skip adoption until that account is current.
    if(applying||!currentAccountId) return;
    try{
      const account=accounts.load().store.accounts.find(item=>item.id===currentAccountId);
      if(!account?.tokens?.accessToken) return;
      // Adopt only when another app already wrote a different grant for this same account.
      if(account.tokens.accessToken===current.accessToken&&(account.tokens.refreshToken||'')===(current.refreshToken||'')) return;
      return {...account.tokens,clientId:account.clientId};
    }catch{/* Keep the in-memory session if the shared store cannot be read. */}
  };
  // A session that cannot be saved stays open without an account ID, so signing out never removes another account.
  function remember(entry,options){
    try{currentAccountId=accounts.upsert(entry,options).id;}
    catch{if(currentAccountId!==accountId(entry.baseUrl,entry.email||entry.subject)) currentAccountId=null;}
  }
  const sso=createCoreSso({openExternal:url=>e.shell.openExternal(url),
    clientId:process.env.BLASTO_CORE_CLIENT_ID||undefined,
    onChange:signedIn=>sessionChanged(signedIn),
    sharedTokens,
    onSession:snapshot=>{
      if(applying) return;
      if(!snapshot){
        if(currentAccountId){
          try{accounts.remove(currentAccountId);}catch{/* Keep going if the shared store is unavailable. */}
          currentAccountId=null;
        }
        return;
      }
      if(!currentBaseUrl) return;
      // Renewing the open account in the background must not undo an account switch made in another app.
      const renewed=currentAccountId===accountId(currentBaseUrl,snapshot.email||snapshot.subject);
      remember({
        baseUrl:currentBaseUrl,coreUrl:snapshot.coreUrl,clientId:snapshot.clientId,email:snapshot.email,subject:snapshot.subject,
        displayName:snapshot.displayName,avatarUrl:snapshot.avatarUrl,tokens:snapshot.tokens
      },{activate:!renewed});
    }});
  const api=createApiClient({origin,localMode,
    onSwitcher:state=>win?.webContents.send('switcher',state),session:process.env.COMMAND_CENTER_SESSION,sso});
  // Keep the launch credential out of child process environments.
  delete process.env.COMMAND_CENTER_SESSION;
  delete process.env.BLASTO_CORE_SESSION;
  let win,tray,quitting=false,pending,stopWatch;
  const focus=route=>{
    if(!win||win.webContents.isLoading()){pending=route;return;}
    if(win.isMinimized())win.restore();
    win.show();win.focus();win.webContents.send('navigate',route);
  };
  function useOrigin(next){
    currentBaseUrl=next;
    origin=next;
    localMode=localFor(next);
    api.setOrigin(next);
    api.disconnect();
  }
  // Runs when the next session is ready. Until then the open account keeps saving its renewed credential.
  function replaceSession(next){
    applying=true;
    useOrigin(next);
  }
  async function connect(baseUrl,coreOverride){
    const next=allowedOrigin(baseUrl);
    if(!next) return {ok:false,code:'invalid_core'};
    // Ask the new Worker without credentials. The current account keeps its own Worker until sign-in succeeds.
    const status=await createApiClient({origin:next,localMode:localFor(next)}).discoverSso('en').catch(()=>({available:false}));
    const issuer=normalizeBlastoUrl(coreOverride)||status.coreUrl||coreUrl;
    if(!issuer) return {ok:false,code:'invalid_core'};
    return {ok:true,coreUrl:issuer,available:status.available,commit:()=>useOrigin(next)};
  }
  async function applyAccount(account){
    if(!account) return {ok:false,code:'failed'};
    try{
      let subject;
      for(const token of [account.tokens.idToken,account.tokens.accessToken])try{
        subject||=JSON.parse(Buffer.from(token.split('.')[1],'base64url')).sub;
      }catch{/* Fall back to the stored identity when no token is readable. */}
      // Some Blasto apps save the email as the subject. Core never uses one as a subject.
      if(account.subject!==account.email) subject||=account.subject;
      const identity=account.id.split('|').slice(1).join('|');
      const restored=await sso.restore({
        coreUrl:account.coreUrl,clientId:account.clientId,email:account.email,displayName:account.displayName,avatarUrl:account.avatarUrl,
        subject:subject||(!account.email||identity!==account.email?identity:undefined),tokens:account.tokens
      },()=>replaceSession(allowedOrigin(account.baseUrl)||account.baseUrl));
      if(!restored.ok) return restored;
      currentAccountId=account.id;
      accounts.setActive(account.id);
      return {ok:true};
    }finally{applying=false;}
  }
  // Names an open session that the shared store does not hold, so the account menu can still sign it out.
  function unsavedAccount(){
    if(applying||currentAccountId||!sso.signedIn) return;
    const {email='',displayName='',avatarUrl=''}=sso.snapshot()||{};
    return {email,displayName,avatarUrl,baseUrl:currentBaseUrl};
  }
  const accountState=Object.assign(()=>({baseUrl:currentBaseUrl,coreUrl:sso.snapshot()?.coreUrl||coreUrl,id:currentAccountId,
    unsaved:unsavedAccount()}),{
    async restore(){
      // The store does not know this session, so another saved account must not quietly take its place.
      if(unsavedAccount()) return {ok:true,unchanged:true};
      const account=accounts.active();
      // Another app signed out of the open account. End its session even if the next account cannot open.
      const removed=Boolean(currentAccountId)&&!accounts.load().store.accounts.some(item=>item.id===currentAccountId);
      if(removed){
        currentAccountId=null;
        sso.clearLocal();
        api.disconnect();
      }
      if(!account) return removed?{ok:false,signedOut:true}:{ok:false};
      const current=sso.snapshot();
      if(currentAccountId===account.id&&current?.tokens?.accessToken===account.tokens.accessToken&&api.origin===allowedOrigin(account.baseUrl))
        return {ok:true,unchanged:true};
      return applyAccount(account);
    },
    async switchTo(id){
      const account=accounts.load().store.accounts.find(item=>item.id===id);
      if(!account) return {ok:false,code:'failed'};
      return applyAccount(account);
    },
    async signOutCurrent(){
      let id=currentAccountId,removed=true,next;
      if(!id&&!sso.signedIn) id=accounts.snapshot().activeAccountId;
      // End this session on Core before another saved account takes its place.
      const ending=sso.signOut();
      currentAccountId=null;
      try{if(id) accounts.remove(id);}catch{removed=false;}
      const result=await ending;
      // The account is still saved, so opening the next one could sign the same person in again.
      if(!removed) return {ok:false,code:'sign_out'};
      try{next=accounts.active();}catch{/* No other account can be read. */}
      if(!next) return result;
      const applied=await applyAccount(next);
      return result.ok?applied:result;
    },
    async signOutAll(){
      const id=currentAccountId;
      const others=accounts.load().store.accounts.filter(account=>!sso.signedIn||account.id!==id);
      // Sign out here first, so an unreachable Core cannot keep anyone signed in on this computer.
      const ending=sso.signOut();
      currentAccountId=null;
      accounts.clear();
      qr.cancel();
      const [result,...ended]=await Promise.all([ending,...others.map(account=>sso.endSession(account))]);
      return result.ok&&!ended.every(Boolean)?{ok:false,code:'sign_out'}:result;
    },
    cancelQr(){
      // An approved code stops before its session replaces the open one.
      if(completingQr) sso.cancel();
      qr.cancel();
    },
    async completeQr(result){
      const baseUrl=allowedOrigin(result?.baseUrl);
      if(!result?.tokens?.accessToken||!baseUrl) return {ok:false,code:'failed'};
      completingQr=true;
      try{
        const restored=await sso.restore({
          coreUrl:result.coreUrl,email:result.profile?.email,displayName:result.profile?.displayName,
          avatarUrl:result.profile?.avatarUrl,subject:result.profile?.subject,tokens:result.tokens
        },()=>replaceSession(baseUrl));
        if(!restored.ok) return restored;
        remember({
          baseUrl,coreUrl:result.coreUrl,clientId:sso.snapshot()?.clientId,email:result.profile?.email,
          subject:result.profile?.subject||(result.profile?.email?undefined:'signed-in'),
          displayName:result.profile?.displayName,avatarUrl:result.profile?.avatarUrl,tokens:result.tokens
        });
        return {ok:true,status:'approved'};
      }catch{return {ok:false,code:'failed'};}
      finally{applying=completingQr=false;}
    },
    async startQrLink(){
      const credentials=await sso.credentials().catch(()=>null);
      const issuer=credentials?.origin||sso.snapshot()?.coreUrl||coreUrl;
      if(!credentials?.token||!issuer) return {ok:false,code:'failed'};
      try{return await qr.start({mode:'link',coreUrl:issuer,baseUrl:currentBaseUrl,token:credentials.token});}
      catch{return {ok:false,code:'failed'};}
    }
  });
  app.setAsDefaultProtocolClient(protocol);
  app.on('open-url',(event,url)=>{event.preventDefault();const route=routeFor(url);if(route)focus(route);});
  app.on('second-instance',(_,args)=>{
    const route=args.map(routeFor).find(Boolean);
    if(route||!args.some(a=>a.startsWith(protocol+':')))focus(route||'home');
  });
  app.on('before-quit',()=>{quitting=true;stopWatch?.();globalShortcut.unregisterAll();});
  app.whenReady().then(async()=>{
    const defaultLocale=localeForOS(app.getLocale());
    const themeDir=app.getPath('userData');
    const cachedTheme=theme.readCache(themeDir);
    theme.applyNative(e.nativeTheme,cachedTheme);
    ipcMain.on('theme-cache',event=>{event.returnValue=theme.readCache(themeDir);});
    const windowIcon=nativeImage.createFromPath(iconPath('icon.png',app.isPackaged,process.resourcesPath));
    win=new BrowserWindow({width:1080,height:820,title:'Command Center',icon:windowIcon,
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
    const trayFile=iconPath('tray.png',app.isPackaged,process.resourcesPath);
    const trayBase=nativeImage.createFromPath(trayFile);
    const icon=count=>{
      if(!trayBase.isEmpty()&&!count) return trayBase;
      if(!trayBase.isEmpty()){
        const size=trayBase.getSize();
        const bitmap=Buffer.from(trayBase.toBitmap());
        const radius=Math.max(2,Math.round(Math.min(size.width,size.height)/6));
        const cx=size.width-radius-1,cy=radius+1;
        for(let y=0;y<size.height;y++) for(let x=0;x<size.width;x++){
          if((x-cx)**2+(y-cy)**2<=radius**2) bitmap.writeUInt32LE(0xffea580c,(y*size.width+x)*4);
        }
        return nativeImage.createFromBitmap(bitmap,size);
      }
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
    const handle=bridge({...api,sso,coreUrl,openExternal:url=>e.shell.openExternal(url),notify,defaultLocale,
      accounts,connect,accountState,qr});
    sessionChanged=signedIn=>{
      api.disconnect();
      if(signedIn){void api.switcher.refresh(streamLocale);focus('refresh');return;}
      notify([],{});
      win.webContents.send('navigate','refresh');
    };
    let streamLocale;
    const syncAccounts=async()=>{
      const result=await accountState.restore().catch(()=>({ok:false}));
      if(result?.signedOut||(result?.ok&&!result.unchanged)) focus('refresh');
      else win.webContents.send('accounts');
    };
    win.on('focus',()=>{
      if(api?.configured&&streamLocale)void api.switcher.refresh(streamLocale,true);
      void syncAccounts();
    });
    // Focus still brings in changes when the system cannot watch the folder.
    try{stopWatch=accounts.watch(()=>{void syncAccounts();});}catch{/* Continue without live updates. */}
    await accountState.restore().catch(()=>{});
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
module.exports={shortcut,bridge,badges,deepLink,launch,localeForOS,coreOriginForEnv,coreDashboard,safeExternalUrl,theme,iconPath};
if(require.main===module) launch(require('electron'));
