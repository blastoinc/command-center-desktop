'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {createSharedAccounts,accountId}=require('../src/shared-accounts');
const {launch}=require('../src/main');

const anything=()=>new Proxy(function(){},{get:(_,key)=>key==='then'?undefined:anything(),apply:()=>anything(),construct:()=>anything()});
const idToken=(core,sub,aud='command-center-desktop')=>['e30',Buffer.from(JSON.stringify({iss:core,aud,sub,exp:Date.now()/1000+300})).toString('base64url'),'x'].join('.');

// Runs the real main process with a stand-in for Electron and for the servers.
async function start(t,{down=[],expired=false,hold}={}){
  const clients={'one-refresh':'pulse-desktop','two-refresh':'command-center-desktop'};
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cc-flow-'));
  const file=path.join(dir,'shared-accounts.json');
  const before={...process.env};
  Object.assign(process.env,{BLASTO_SHARED_ACCOUNTS_PATH:file});
  for(const name of ['COMMAND_CENTER_URL','CORE_URL','BLASTO_CORE_URL','COMMAND_CENTER_SESSION'])delete process.env[name];
  const store=createSharedAccounts({env:{BLASTO_SHARED_ACCOUNTS_PATH:file}});
  const save=name=>store.upsert({baseUrl:`https://${name}.example`,coreUrl:`https://core-${name}.example`,
    email:name+'@example.com',tokens:{accessToken:name+'-token',refreshToken:name+'-refresh',expiresAt:Date.now()+(expired?-1000:3600000),
      idToken:idToken(`https://core-${name}.example`,name,clients[name+'-refresh'])}});
  save('two');save('one');
  const calls=[],listeners={};
  t.mock.method(globalThis,'fetch',async(input,init={})=>{
    const url=new URL(input);
    calls.push({url,body:init.body,token:new Headers(init.headers).get('authorization')});
    if(down.includes(url.host)&&['/logout','/.well-known/openid-configuration'].includes(url.pathname))throw Error('down');
    if(url.pathname==='/.well-known/openid-configuration'){
      const core=url.origin;
      if(hold?.host===url.host) await new Promise(resolve=>{hold.release=resolve;});
      return Response.json({issuer:core,authorization_endpoint:core+'/authorize',token_endpoint:core+'/token',
        end_session_endpoint:core+'/logout',userinfo_endpoint:core+'/userinfo',jwks_uri:core+'/jwks'});
    }
    if(url.pathname==='/api/auth/qr/create')return Response.json({challengeId:'challenge-1',pollToken:'poll-1',expiresIn:60});
    if(url.pathname==='/api/auth/qr/status')return Response.json({status:'approved',accessToken:'three-token',
      email:'three@example.com',subject:'user-3',expiresIn:3600});
    if(url.pathname==='/token'){
      const fields=Object.fromEntries(init.body);
      if(hold?.renewal===url.host) await new Promise(resolve=>{hold.release=resolve;});
      // Core refuses a refresh token that another client received.
      if(fields.client_id!==clients[fields.refresh_token])return Response.json({error:'invalid_grant'},{status:400});
      const name=fields.refresh_token.split('-')[0];
      return Response.json({access_token:name+'-token-2',refresh_token:name+'-refresh-2',token_type:'Bearer',expires_in:3600,
        id_token:idToken(url.origin,name,fields.client_id)});
    }
    if(url.pathname==='/api/home')return Response.json({me:{},modules:{},attention:[]});
    return Response.json({ok:true});
  });
  const page=pathToFileURL(path.join(__dirname,'../src/renderer/index.html')).href;
  const frame={url:page};
  const emitter=()=>({on(){},once(){}});
  const contents={...emitter(),mainFrame:frame,isLoading:()=>false,send(){},setWindowOpenHandler(){}};
  let control;
  launch({
    app:{...emitter(),on:(name,run)=>{listeners[name]=run;},requestSingleInstanceLock:()=>true,setAsDefaultProtocolClient(){},
      whenReady:()=>Promise.resolve(),getLocale:()=>'en',getPath:()=>dir,setBadgeCount(){},quit(){}},
    BrowserWindow:function(){return {...emitter(),webContents:contents,show(){},focus(){},isMinimized:()=>false,
      loadFile(){},setBackgroundColor(){}};},
    ipcMain:{on(){},handle:(_,run)=>{control=(...args)=>run({senderFrame:frame},...args);}},
    globalShortcut:{register(){},unregisterAll(){}},Notification:{isSupported:()=>false},
    Tray:function(){return {on(){},setContextMenu(){},setImage(){},setToolTip(){},setTitle(){}};},
    Menu:anything(),nativeImage:{createFromPath:()=>({isEmpty:()=>true}),createFromBitmap:()=>({})},
    nativeTheme:{shouldUseDarkColors:false},shell:{openExternal:async()=>{}}
  });
  t.after(()=>{
    listeners['before-quit']?.();
    for(const name of Object.keys(process.env))if(!(name in before))delete process.env[name];
    Object.assign(process.env,before);
    fs.rmSync(dir,{recursive:true,force:true});
  });
  for(let i=0;i<200&&!control;i++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.ok(control);
  const logouts=()=>calls.filter(({url})=>url.pathname==='/logout').map(({url})=>url.host).sort();
  return {control,store,calls,logouts};
}
const mismatched=calls=>calls.filter(({url,token})=>token&&!url.host.includes(token.slice(7).split('-')[0]));

test('adding an account never sends the current token to the new Worker',async t=>{
  const {control,store,calls}=await start(t);
  await control('GET','/home');
  const started=await control('sso','qrStart',{baseUrl:'three.example',coreUrl:'https://core-three.example'});
  assert.equal(started.ok,true);
  // The renderer keeps refreshing the current account while the code is on screen.
  await control('GET','/home');
  const homes=calls.filter(({url})=>url.pathname==='/api/home');
  assert.deepEqual(homes.map(({url})=>url.host),['one.example','one.example']);
  assert.equal((await control('sso','qrPoll')).status,'approved');
  await control('GET','/home');
  assert.equal(calls.filter(({url})=>url.pathname==='/api/home').at(-1).url.host,'three.example');
  assert.equal(store.active().id,accountId('https://three.example','three@example.com'));
  assert.deepEqual(mismatched(calls),[]);
});

test('switching accounts keeps each token on its own Worker',async t=>{
  const {control,store,calls}=await start(t);
  assert.deepEqual(await control('accounts','switch',{id:accountId('https://two.example','two@example.com')}),{ok:true});
  await control('GET','/home');
  assert.equal(store.active().email,'two@example.com');
  assert.deepEqual(mismatched(calls),[]);
});

test('sign-out ends the Core session and restores the next account',async t=>{
  const {control,store,logouts}=await start(t);
  assert.deepEqual(await control('accounts','signOut'),{ok:true});
  assert.deepEqual(logouts(),['core-one.example']);
  assert.deepEqual(store.snapshot().accounts.map(account=>account.email),['two@example.com']);
  assert.equal((await control('sso','status')).signedIn,true);
});

test('sign-out of all accounts ends every saved Core session',async t=>{
  const {control,store,logouts}=await start(t);
  assert.deepEqual(await control('accounts','signOutAll'),{ok:true});
  assert.deepEqual(logouts(),['core-one.example','core-two.example']);
  assert.deepEqual(store.snapshot().accounts,[]);
  assert.equal((await control('sso','status')).signedIn,false);
});

test('sign-out of all accounts reports a Core that did not confirm',async t=>{
  const {control,store}=await start(t,{down:['core-two.example']});
  assert.deepEqual(await control('accounts','signOutAll'),{ok:false,code:'sign_out'});
  assert.deepEqual(store.snapshot().accounts,[]);
});

test('an account from another Blasto app renews with the client that owns its tokens',async t=>{
  const {control,store,calls}=await start(t,{expired:true});
  await control('GET','/home');
  assert.equal(calls.filter(({url})=>url.pathname==='/api/home').at(-1).token,'Bearer one-token-2');
  const saved=store.active();
  assert.equal(saved.email,'one@example.com');
  assert.equal(saved.clientId,'pulse-desktop');
  assert.equal(saved.tokens.refreshToken,'one-refresh-2');
});

test('rewriting the shared file keeps fields from other Blasto apps',async t=>{
  const {store}=await start(t);
  const raw=JSON.parse(fs.readFileSync(store.file,'utf8'));
  Object.assign(raw.accounts[0],{clientId:'vibe-desktop',subject:'user-2',lastUsedAt:1});
  fs.writeFileSync(store.file,JSON.stringify(raw));
  store.setActive(raw.accounts[1].id);
  const kept=JSON.parse(fs.readFileSync(store.file,'utf8')).accounts[0];
  assert.equal(kept.clientId,'vibe-desktop');
  assert.equal(kept.subject,'user-2');
});

test('an account from a QR code signs out without an ID token',async t=>{
  const {control,store,calls}=await start(t);
  await control('sso','qrStart',{baseUrl:'three.example',coreUrl:'https://core-three.example'});
  assert.equal((await control('sso','qrPoll')).status,'approved');
  assert.equal(store.active().subject,'user-3');
  const revoked=()=>calls.filter(({url})=>url.pathname==='/revoke').map(({url,body})=>[url.host,body.get('token')]);
  assert.deepEqual(await control('accounts','signOut'),{ok:true});
  assert.deepEqual(revoked(),[['core-three.example','three-token']]);
  assert.equal(store.snapshot().accounts.length,2);
  await control('sso','qrStart',{baseUrl:'three.example',coreUrl:'https://core-three.example'});
  await control('sso','qrPoll');
  await control('accounts','switch',{id:accountId('https://two.example','two@example.com')});
  assert.deepEqual(await control('accounts','signOutAll'),{ok:true});
  assert.equal(revoked().length,2);
});

test('the window opens when the system cannot watch the shared accounts',async t=>{
  t.mock.method(fs,'watch',()=>{throw Object.assign(Error('full'),{code:'ENOSPC'});});
  const {control}=await start(t);
  assert.equal((await control('sso','status')).signedIn,true);
});

test('an invalid Blasto URL does not sign in against the current Worker',async t=>{
  const {control,store,calls}=await start(t);
  assert.deepEqual(await control('sso','signIn',{baseUrl:'http://worker.example',coreUrl:'https://core-one.example'}),{ok:false,code:'invalid_url'});
  await control('GET','/home');
  assert.equal(calls.filter(({url})=>url.pathname==='/api/home').at(-1).url.host,'one.example');
  assert.equal(store.active().email,'one@example.com');
});

test('cancelling QR sign-in during restore keeps the current account',async t=>{
  const hold={host:'core-three.example'};
  const {control,store}=await start(t,{hold});
  await control('sso','qrStart',{baseUrl:'three.example',coreUrl:'https://core-three.example'});
  const poll=control('sso','qrPoll');
  for(let i=0;i<200&&!hold.release;i++) await new Promise(resolve=>setTimeout(resolve,10));
  assert.ok(hold.release);
  await control('sso','qrCancel');
  hold.release();
  assert.deepEqual(await poll,{ok:false,code:'cancelled'});
  assert.equal(store.active().email,'one@example.com');
  assert.equal((await control('sso','status')).signedIn,true);
});

test('an account restores the subject from its token, never an email saved as one',async t=>{
  const {control,store}=await start(t);
  const save=(name,subject,accessToken)=>store.upsert({baseUrl:`https://${name}.example`,coreUrl:`https://core-${name}.example`,
    email:name+'@example.com',subject,tokens:{accessToken,refreshToken:name+'-refresh',expiresAt:Date.now()-1000}}).id;
  const id=save('two','two@example.com',idToken('https://core-two.example','two','command-center-desktop'));
  assert.equal((await control('accounts','switch',{id})).ok,true);
  await control('GET','/home');
  assert.equal(store.active().tokens.accessToken,'two-token-2');
});

test('the sign-in page does not stop a saved account that is still opening',async t=>{
  const hold={host:'core-two.example'};
  const {control,store}=await start(t,{hold});
  const switching=control('accounts','switch',{id:accountId('https://two.example','two@example.com')});
  for(let i=0;i<200&&!hold.release;i++) await new Promise(resolve=>setTimeout(resolve,10));
  assert.ok(hold.release);
  await control('sso','qrCancel');
  hold.release();
  assert.deepEqual(await switching,{ok:true});
  assert.equal(store.active().email,'two@example.com');
});

test('the open account saves its renewed credential while another account is opening',async t=>{
  const saved=store=>store.load().store.accounts.find(account=>account.email==='one@example.com').tokens.refreshToken;
  const ready=async hold=>{
    for(let i=0;i<200&&!hold.release;i++) await new Promise(resolve=>setTimeout(resolve,10));
    assert.ok(hold.release);
  };
  const two={id:accountId('https://two.example','two@example.com')};
  await t.test('and the switch is cancelled',async t=>{
    const hold={host:'core-two.example'};
    const {control,store}=await start(t,{hold,expired:true});
    const switching=control('accounts','switch',two);
    await ready(hold);
    await control('GET','/home');
    assert.equal(saved(store),'one-refresh-2');
    await control('sso','cancel');
    hold.release();
    assert.deepEqual(await switching,{ok:false,code:'cancelled'});
    assert.equal(store.active().email,'one@example.com');
  });
  await t.test('and the switch finishes first',async t=>{
    const hold={renewal:'core-one.example'};
    const {control,store}=await start(t,{hold,expired:true});
    const home=control('GET','/home').catch(()=>{});
    await ready(hold);
    const switching=control('accounts','switch',two);
    await new Promise(resolve=>setTimeout(resolve,50));
    hold.release();
    assert.deepEqual(await switching,{ok:true});
    await home;
    assert.equal(saved(store),'one-refresh-2');
    assert.equal(store.active().email,'two@example.com');
  });
});

test('an account removed in another app closes even when the next one cannot open',async t=>{
  const down=[];
  const {control,store,calls}=await start(t,{down});
  await control('GET','/home');
  down.push('core-two.example');
  store.remove(accountId('https://one.example','one@example.com'));
  assert.equal((await control('accounts','restore')).ok,false);
  assert.equal((await control('sso','status')).signedIn,false);
  const count=calls.length;
  await control('GET','/home').catch(()=>{});
  assert.deepEqual(calls.slice(count).filter(({token})=>token),[]);
  assert.equal(store.snapshot().accounts.length,1);
  down.pop();
  assert.equal((await control('accounts','restore')).ok,true);
  assert.equal((await control('sso','status')).signedIn,true);
});

test('an account that cannot be saved stays open and signs out without touching the saved ones',async t=>{
  const {control,store}=await start(t);
  const ids=()=>store.snapshot().accounts.map(account=>account.id).sort();
  const saved=ids();
  assert.equal((await control('sso','status')).unsaved,undefined);
  assert.equal((await control('sso','qrStart',{baseUrl:'three.example',coreUrl:'https://core-three.example'})).ok,true);
  const disk=t.mock.method(fs,'renameSync',()=>{throw Error('disk full');});
  assert.equal((await control('sso','qrPoll')).status,'approved');
  const status=await control('sso','status');
  assert.equal(status.signedIn,true);
  assert.equal(status.unsaved.email,'three@example.com');
  assert.equal(status.unsaved.baseUrl,'https://three.example');
  assert.ok(!JSON.stringify(status).includes('three-token'));
  // Focusing the window restores the shared account, which must not replace this session.
  await control('accounts','restore');
  assert.equal((await control('sso','status')).unsaved.email,'three@example.com');
  disk.mock.restore();
  assert.equal((await control('accounts','signOut')).ok,true);
  assert.deepEqual(ids(),saved);
  assert.equal((await control('sso','status')).unsaved,undefined);
});

test('signing out reports an account that could not be removed from this computer',async t=>{
  const {control,store}=await start(t);
  const disk=t.mock.method(fs,'renameSync',()=>{throw Error('disk full');});
  assert.deepEqual(await control('accounts','signOut'),{ok:false,code:'sign_out'});
  assert.equal((await control('sso','status')).signedIn,false);
  disk.mock.restore();
  assert.equal(store.snapshot().accounts.length,2);
});
