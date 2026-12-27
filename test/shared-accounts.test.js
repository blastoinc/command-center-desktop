'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createSharedAccounts,normalizeBlastoUrl,sharedDir,accountsPath,encrypt,decrypt,accountId}=require('../src/shared-accounts');
const {createCoreSso,coreIssuer}=require('../src/core-sso');
const {createApiClient}=require('../src/api-client');
const {bridge}=require('../src/main');

function tempStore(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cc-accounts-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'shared-accounts.json');
  return {dir,file,store:createSharedAccounts({env:{BLASTO_SHARED_ACCOUNTS_PATH:file}})};
}

test('Blasto URLs normalize bare hosts to HTTPS and allow loopback HTTP',()=>{
  assert.equal(normalizeBlastoUrl('command.example'),'https://command.example');
  assert.equal(normalizeBlastoUrl('command.example:8443'),'https://command.example:8443');
  assert.equal(normalizeBlastoUrl('command.example:8443/team'),'https://command.example:8443/team');
  assert.equal(normalizeBlastoUrl('ftp://command.example'),undefined);
  assert.equal(normalizeBlastoUrl('javascript:alert(1)'),undefined);
  assert.equal(normalizeBlastoUrl('https://command.example/'),'https://command.example');
  assert.equal(normalizeBlastoUrl('http://localhost:8787'),'http://localhost:8787');
  assert.equal(normalizeBlastoUrl('http://127.0.0.1:8787/'),'http://127.0.0.1:8787');
  assert.equal(normalizeBlastoUrl('command.example:8443'),'https://command.example:8443');
  assert.equal(normalizeBlastoUrl('https://command.example:8443'),'https://command.example:8443');
  for(const value of ['','http://command.example','https://user:pass@command.example','ftp://command.example'])
    assert.equal(normalizeBlastoUrl(value),undefined,value);
});

test('shared account paths follow the OS Blasto directory and the test override',()=>{
  assert.equal(sharedDir({platform:'darwin',homedir:'/Users/chris',env:{}}),'/Users/chris/Library/Application Support/Blasto');
  assert.equal(sharedDir({platform:'win32',homedir:'C:\\Users\\chris',env:{APPDATA:'C:\\Users\\chris\\AppData\\Roaming'}}),
    path.join('C:\\Users\\chris\\AppData\\Roaming','Blasto'));
  assert.equal(sharedDir({platform:'linux',homedir:'/home/chris',env:{}}),path.join('/home/chris/.config','Blasto'));
  assert.equal(sharedDir({platform:'linux',homedir:'/home/chris',env:{XDG_CONFIG_HOME:'/tmp/xdg'}}),path.join('/tmp/xdg','Blasto'));
  const override=path.join(os.tmpdir(),'custom-accounts.json');
  assert.equal(accountsPath({env:{BLASTO_SHARED_ACCOUNTS_PATH:override}}),path.resolve(override));
});

test('the shared store encrypts tokens, writes atomically and restores the active account',t=>{
  const {dir,file,store}=tempStore(t);
  const saved=store.upsert({
    baseUrl:'command.example',coreUrl:'https://core.example',email:'sam@example.com',subject:'sam',
    displayName:'Sam',avatarUrl:'https://cdn.example/sam.png',
    tokens:{accessToken:'access-1',refreshToken:'refresh-1',expiresAt:50,idToken:'id-1'}
  });
  assert.equal(saved.id,accountId('https://command.example','sam@example.com'));
  const raw=JSON.parse(fs.readFileSync(file,'utf8'));
  assert.equal(raw.schemaVersion,1);
  assert.equal(raw.activeAccountId,saved.id);
  assert.match(raw.accounts[0].tokens.accessToken,/^enc:v1:/);
  assert.match(raw.accounts[0].tokens.refreshToken,/^enc:v1:/);
  assert.match(raw.accounts[0].tokens.idToken,/^enc:v1:/);
  assert.equal(raw.accounts[0].tokens.expiresAt,50);
  assert.ok(!JSON.stringify(raw).includes('access-1'));
  const key=fs.readFileSync(path.join(dir,'shared-accounts.key'));
  assert.equal(key.length,32);
  assert.equal(decrypt(raw.accounts[0].tokens.accessToken,key),'access-1');
  if(process.platform!=='win32'){
    assert.equal(fs.statSync(dir).mode&0o777,0o700);
    assert.equal(fs.statSync(file).mode&0o777,0o600);
    assert.equal(fs.statSync(path.join(dir,'shared-accounts.key')).mode&0o777,0o600);
  }
  const active=store.active();
  assert.equal(active.tokens.accessToken,'access-1');
  assert.equal(active.subject,'sam');
  const snap=store.snapshot();
  assert.equal(snap.accounts[0].email,'sam@example.com');
  assert.equal(snap.accounts[0].tokens,undefined);
  store.upsert({
    baseUrl:'https://other.example',coreUrl:'https://core.example',email:'rita@example.com',
    tokens:{accessToken:'access-2',refreshToken:'refresh-2',expiresAt:80}
  });
  assert.equal(store.snapshot().accounts.length,2);
  store.setActive(saved.id);
  assert.equal(store.active().email,'sam@example.com');
  store.remove(saved.id);
  assert.equal(store.active().email,'rita@example.com');
  store.clear();
  assert.deepEqual(store.snapshot(),{schemaVersion:1,activeAccountId:null,accounts:[]});
});

test('renewing an account keeps the one that another app made active',t=>{
  const {store}=tempStore(t);
  const entry=(name,token)=>({baseUrl:'https://command.example',coreUrl:'https://core.example',email:name,
    tokens:{accessToken:token,refreshToken:token+'-refresh',expiresAt:50}});
  const sam=store.upsert(entry('sam@example.com','one'),{activate:false});
  // The first account becomes active either way.
  assert.equal(store.snapshot().activeAccountId,sam.id);
  const rita=store.upsert(entry('rita@example.com','two'));
  store.upsert(entry('sam@example.com','three'),{activate:false});
  assert.equal(store.snapshot().activeAccountId,rita.id);
  assert.equal(store.load().store.accounts.find(account=>account.id===sam.id).tokens.accessToken,'three');
  assert.match(fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8'),/\{activate:!renewed\}/);
});
test('a failed account watcher does not throw',t=>{
  const {store}=tempStore(t);
  const original=fs.watch;
  fs.watch=()=>{throw Object.assign(new Error('ENOSPC'),{code:'ENOSPC'});};
  t.after(()=>{fs.watch=original;});
  const stop=store.watch(()=>{});
  assert.equal(typeof stop,'function');
  stop();
});

test('reading the shared store does not retrigger the account watcher',async t=>{
  const {store}=tempStore(t);
  store.upsert({
    baseUrl:'https://command.example',coreUrl:'https://core.example',email:'sam@example.com',
    tokens:{accessToken:'access-1',refreshToken:'refresh-1',expiresAt:50}
  });
  let notes=0;
  const stop=store.watch(()=>{notes++;});
  t.after(stop);
  store.snapshot();
  store.active();
  await new Promise(resolve=>setTimeout(resolve,200));
  const afterRead=notes;
  store.upsert({
    baseUrl:'https://other.example',coreUrl:'https://core.example',email:'rita@example.com',
    tokens:{accessToken:'access-2',refreshToken:'refresh-2',expiresAt:80}
  });
  await new Promise(resolve=>setTimeout(resolve,200));
  assert.ok(notes>afterRead);
  const settled=notes;
  store.snapshot();
  await new Promise(resolve=>setTimeout(resolve,200));
  assert.equal(notes,settled);
});

test('AES-256-GCM tokens round-trip and reject a different key',()=>{
  const key=Buffer.alloc(32,7),other=Buffer.alloc(32,9);
  const token=encrypt('secret-token',key);
  assert.match(token,/^enc:v1:[^:]+:[^:]+:[^:]+$/);
  assert.equal(decrypt(token,key),'secret-token');
  assert.throws(()=>decrypt(token,other));
});

test('localhost Core issuers are accepted and remote HTTP is rejected',()=>{
  assert.equal(coreIssuer('http://127.0.0.1:8443/'),'http://127.0.0.1:8443');
  assert.equal(coreIssuer('http://localhost:8443'),'http://localhost:8443');
  assert.throws(()=>coreIssuer('http://core.example'),{code:'invalid_core'});
});

test('the Worker client accepts loopback HTTP and can change origin',async()=>{
  const calls=[];
  const api=createApiClient({origin:'http://127.0.0.1:8787',session:'session',fetchImpl:async url=>{
    calls.push(url.href);return Response.json({ok:true});
  }});
  assert.equal(api.configured,true);
  await api.request('GET','/home');
  api.setOrigin('https://command.example');
  await api.request('GET','/home');
  assert.deepEqual(calls,['http://127.0.0.1:8787/api/home','https://command.example/api/home']);
});

test('account IPC never returns tokens',async t=>{
  const {store}=tempStore(t);
  store.upsert({
    baseUrl:'https://command.example',coreUrl:'https://core.example',email:'sam@example.com',
    tokens:{accessToken:'secret-access',refreshToken:'secret-refresh',expiresAt:1}
  });
  const handle=bridge({request:async()=>({}),accounts:store,accountState:Object.assign(()=>({}),{
    switchTo:async()=>({ok:true}),signOutCurrent:async()=>({ok:true}),signOutAll:async()=>({ok:true}),restore:async()=>({ok:true})
  })});
  const status=await handle('accounts','status');
  assert.equal(status.accounts[0].email,'sam@example.com');
  assert.ok(!JSON.stringify(status).includes('secret-access'));
  assert.ok(!JSON.stringify(status).includes('secret-refresh'));
});

test('Core restore rebuilds a session from stored tokens',async()=>{
  const core='https://core.example';
  const metadata={
    issuer:core,authorization_endpoint:core+'/authorize',token_endpoint:core+'/token',
    end_session_endpoint:core+'/logout',userinfo_endpoint:core+'/userinfo',
    jwks_uri:core+'/.well-known/jwks.json',code_challenge_methods_supported:['S256']
  };
  const sso=createCoreSso({
    openExternal:async()=>{},
    fetchImpl:async()=>Response.json(metadata)
  });
  assert.deepEqual(await sso.restore({
    coreUrl:core,subject:'sam',email:'sam@example.com',displayName:'Sam',
    tokens:{accessToken:'access-restored',refreshToken:'refresh-restored',expiresAt:Date.now()+60000}
  }),{ok:true});
  assert.equal(sso.signedIn,true);
  assert.deepEqual(await sso.credentials(),{origin:core,token:'access-restored'});
});

test('signing out cancels an account restore that is still discovering Core',async()=>{
  const core='https://core.example';
  const metadata={
    issuer:core,authorization_endpoint:core+'/authorize',token_endpoint:core+'/token',
    end_session_endpoint:core+'/logout',userinfo_endpoint:core+'/userinfo',
    jwks_uri:core+'/.well-known/jwks.json',code_challenge_methods_supported:['S256']
  };
  let release,started;
  const waiting=new Promise(resolve=>{started=resolve;});
  const sso=createCoreSso({
    openExternal:async()=>{},
    fetchImpl:()=>new Promise(resolve=>{started();release=()=>resolve(Response.json(metadata));})
  });
  const restoring=sso.restore({
    coreUrl:core,subject:'sam',email:'sam@example.com',
    tokens:{accessToken:'access-restored',refreshToken:'refresh-restored',expiresAt:Date.now()+60000}
  });
  await waiting;
  sso.clearLocal();
  release();
  assert.deepEqual(await restoring,{ok:false,code:'cancelled'});
  assert.equal(sso.signedIn,false);
});

test('a key file that another app is still writing is waited for, but not one it abandoned', t => {
  const dir = path.dirname(tempStore(t).file)
  const file = path.join(dir, 'shared-accounts.json'), keyFile = path.join(dir, 'shared-accounts.key')
  const open = () => createSharedAccounts({env: {BLASTO_SHARED_ACCOUNTS_PATH: file}})
  const account = {
    baseUrl: 'https://one.example.test', coreUrl: 'https://core.example.test', email: 'ada@example.test', sub: 'ada',
    subject: 'ada', id: 'https://one.example.test|ada@example.test', tokens: { accessToken: 'one', refreshToken: 'two', expiresAt: Date.now() }
  }
  const key = require('node:crypto').randomBytes(32)
  fs.writeFileSync(keyFile, '')
  const writer = require('node:child_process').spawn(process.execPath,
    ['-e', "setTimeout(() => require('node:fs').writeFileSync(process.argv[1], Buffer.from(process.argv[2], 'hex')), 100)",
      keyFile, key.toString('hex')])
  t.after(() => writer.kill())
  open().upsert(account)
  assert.deepEqual(fs.readFileSync(keyFile), key)
  assert.equal(open().active().tokens.accessToken, 'one')
  fs.writeFileSync(keyFile, '')
  const old = new Date(Date.now() - 60000)
  fs.utimesSync(keyFile, old, old)
  const started = Date.now()
  assert.throws(() => open().upsert(account))
  assert.ok(Date.now() - started < 4000)
})
