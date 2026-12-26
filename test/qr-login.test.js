'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {encode,svg}=require('../src/qr');
const {createQrLogin,qrPayload}=require('../src/qr-login');
const {bridge}=require('../src/main');

test('QR payloads follow the Core v1 approve and link URLs',()=>{
  assert.equal(
    qrPayload('https://core.example','approve',{challenge:'chal-1'}),
    'blasto://qr-login?v=1&core=https%3A%2F%2Fcore.example&mode=approve&challenge=chal-1'
  );
  assert.equal(
    qrPayload('https://core.example','link',{code:'link-9'}),
    'blasto://qr-login?v=1&core=https%3A%2F%2Fcore.example&mode=link&code=link-9'
  );
});

test('the QR encoder draws finder patterns for a login payload',()=>{
  const payload=qrPayload('https://core.example','approve',{challenge:'chal-1'});
  const {size,modules}=encode(payload);
  assert.ok(size>=21);
  for(const [row,col] of [[0,0],[0,size-7],[size-7,0]]){
    assert.equal(modules[row][col],1);
    assert.equal(modules[row+1][col+1],0);
    assert.equal(modules[row+3][col+3],1);
  }
  assert.match(svg(payload),/^<svg /);
});

test('QR approve creates a challenge, polls with the poll token and returns tokens only in main',async()=>{
  const calls=[];
  const qr=createQrLogin({
    fetchImpl:async(url,init)=>{
      calls.push({url:String(url),method:init.method||'GET',headers:init.headers,body:init.body&&JSON.parse(init.body)});
      if(String(url).endsWith('/api/auth/qr/create'))
        return Response.json({challengeId:'chal-1',pollToken:'poll-secret',expiresIn:120});
      return Response.json({
        status:'approved',access_token:'access-qr',refresh_token:'refresh-qr',id_token:'id-qr',
        expires_in:300,email:'sam@example.com',name:'Sam'
      });
    }
  });
  const started=await qr.start({mode:'approve',coreUrl:'https://core.example',baseUrl:'https://command.example'});
  assert.equal(started.ok,true);
  assert.equal(started.qr,'blasto://qr-login?v=1&core=https%3A%2F%2Fcore.example&mode=approve&challenge=chal-1');
  assert.equal(started.pollToken,undefined);
  assert.match(started.svg,/^<svg /);
  const pending=await qr.poll();
  assert.equal(pending.status,'approved');
  assert.equal(pending.tokens.accessToken,'access-qr');
  assert.equal(calls[0].body.mode,'approve');
  assert.equal(calls[1].headers['X-QR-Poll-Token'],'poll-secret');
  assert.match(calls[1].url,/challengeId=chal-1/);
});

test('QR link can show a code when Core omits a poll token',async()=>{
  const qr=createQrLogin({
    fetchImpl:async()=>Response.json({code:'link-9',expiresIn:90})
  });
  const started=await qr.start({mode:'link',coreUrl:'https://core.example',token:'session-secret'});
  assert.equal(started.qr,'blasto://qr-login?v=1&core=https%3A%2F%2Fcore.example&mode=link&code=link-9');
  assert.equal((await qr.poll()).status,'pending');
});

test('QR link uses the signed-in token and never returns that token',async()=>{
  const calls=[];
  const qr=createQrLogin({
    fetchImpl:async(url,init)=>{
      calls.push({url:String(url),headers:init.headers,body:init.body&&JSON.parse(init.body)});
      if(String(url).endsWith('/api/auth/qr/create'))
        return Response.json({challengeId:'chal-2',pollToken:'poll-link',code:'link-9',expiresIn:90});
      return Response.json({status:'pending'});
    }
  });
  const started=await qr.start({mode:'link',coreUrl:'https://core.example',token:'session-secret'});
  assert.equal(started.qr,'blasto://qr-login?v=1&core=https%3A%2F%2Fcore.example&mode=link&code=link-9');
  assert.equal(started.token,undefined);
  assert.equal(calls[0].headers.Authorization,'Bearer session-secret');
  assert.equal(calls[0].body.mode,'link');
  const polled=await qr.poll();
  assert.equal(polled.status,'pending');
  assert.ok(!JSON.stringify(started).includes('session-secret'));
  assert.ok(!JSON.stringify(polled).includes('poll-link'));
});

test('QR IPC starts approve login without returning poll tokens',async()=>{
  const qr=createQrLogin({
    fetchImpl:async url=>String(url).includes('/create')
      ?Response.json({challengeId:'chal-1',pollToken:'poll-secret',expiresIn:60})
      :Response.json({status:'pending'})
  });
  const handle=bridge({
    request:async()=>({}),
    sso:{signedIn:false,signIn:async()=>({ok:true}),signOut:async()=>({ok:true}),cancel(){}},
    connect:async()=>({ok:true,coreUrl:'https://core.example'}),
    qr,
    accountState:Object.assign(()=>({}),{
      completeQr:async()=>({ok:true,status:'approved'}),
      startQrLink:async()=>({ok:false,code:'failed'})
    })
  });
  const started=await handle('sso','qrStart',{baseUrl:'command.example'});
  assert.equal(started.ok,true);
  assert.equal(started.pollToken,undefined);
  assert.ok(!JSON.stringify(started).includes('poll-secret'));
  const polled=await handle('sso','qrPoll');
  assert.equal(polled.status,'pending');
});

test('the signed-out screen keeps a semantic form and QR actions',()=>{
  const app=readFileSync('src/renderer/app.js','utf8');
  const preload=readFileSync('src/preload.js','utf8');
  assert.match(app,/card\.method='post'/);
  assert.match(app,/card\.autocomplete='on'/);
  assert.match(app,/start\.type='submit'/);
  assert.match(app,/sso_qrSignIn/);
  assert.match(app,/sso_linkDevice/);
  assert.match(app,/if\(addingAccount\|\|qrActive\)return/);
  // Cancelling a code while adding an account returns to the form instead of leaving a dead code on screen.
  assert.match(app,/await stopQr\(\);\n[^\n]*\n    if\(addingAccount\)await renderLogin\(\);\n    else await refresh\(\);/);
  assert.match(app,/sso\('cancel'\)/);
  assert.match(app,/panels\.onDismiss\(\(\)=>\{if\(qrTimer===timer\)void stopQr\(\)/);
  assert.match(app,/if\(switched\?\.ok\)panels\.close\(\)/);
  assert.doesNotMatch(app,/value:state\.coreUrl/);
  assert.doesNotMatch(app,/autocomplete=['"]off['"]/);
  assert.match(preload,/qr:/);
});

test('both copies of the QR format bits match the standard',()=>{
  // Published format strings for error correction M, masks 0 to 7.
  const known=['101010000010010','101000100100101','101111001111100','101101101001011',
    '100010111111001','100000011001110','100111110010111','100101010100000'];
  for(const text of ['a','blasto://qr-login?v=1&core=https%3A%2F%2Fcore.example&mode=approve&challenge='+'a'.repeat(40)]){
    const {size,modules}=require('../src/qr').encode(text);
    const at=cells=>cells.map(([row,col])=>modules[row][col]).join('');
    const near=at([[8,0],[8,1],[8,2],[8,3],[8,4],[8,5],[8,7],[8,8],[7,8],[5,8],[4,8],[3,8],[2,8],[1,8],[0,8]]);
    const far=at([...Array.from({length:7},(_,i)=>[size-1-i,8]),...Array.from({length:8},(_,i)=>[8,size-8+i])]);
    assert.ok(known.includes(near),near);
    assert.equal(far,near);
  }
});

test('QR sign-in reads the replies that Core sends and asks for tokens of this app',async()=>{
  const access=['e30',Buffer.from(JSON.stringify({sub:'user-1',azp:'command-center-desktop'})).toString('base64url'),'x'].join('.');
  const expiresAt='2030-01-01T00:00:00Z',asked=[];
  const qr=createQrLogin({fetchImpl:async(url,init)=>{
    asked.push(new URL(url));
    if((init.method||'GET')==='GET')return Response.json({status:'approved',email:'sam@example.com',displayName:'Sam',
      tokens:{accessToken:access,refreshToken:'refresh-qr',expiresAt}});
    return Response.json(JSON.parse(init.body).mode==='link'
      ?{challengeId:'chal-2',expiresAt,qrUri:'blasto://qr-login?v=1&core=https%3A%2F%2Fcore.example&mode=link&code=link-9'}
      :{challengeId:'chal-1',pollToken:'poll-secret',expiresAt});
  }});
  const link=await qr.start({mode:'link',coreUrl:'https://core.example',token:'session-secret'});
  assert.equal(link.qr,qrPayload('https://core.example','link',{code:'link-9'}));
  assert.equal(link.expiresAt,Date.parse(expiresAt));
  await qr.start({mode:'approve',coreUrl:'https://core.example',baseUrl:'https://command.example'});
  const approved=await qr.poll();
  assert.equal(asked.at(-1).searchParams.get('clientId'),'command-center-desktop');
  assert.deepEqual(approved.tokens,{accessToken:access,refreshToken:'refresh-qr',expiresAt:Date.parse(expiresAt)});
  assert.equal(approved.profile.subject,'user-1');
});

test('a late QR poll stays with the challenge that started it',async()=>{
  let release,created=0;
  const qr=createQrLogin({
    fetchImpl:async(url,init)=>{
      if(String(url).includes('/create')){
        created++;
        return Response.json({challengeId:'chal-'+created,pollToken:'poll-'+created,expiresIn:60});
      }
      if(String(url).includes('chal-1')){
        await new Promise(resolve=>{release=resolve;});
        return Response.json({status:'approved',access_token:'old-token',expires_in:300});
      }
      return Response.json({status:'pending'});
    }
  });
  await qr.start({mode:'approve',coreUrl:'https://core.example',baseUrl:'https://command.example'});
  const first=qr.poll();
  const second=qr.poll();
  for(let i=0;i<50&&!release;i++)await new Promise(resolve=>setTimeout(resolve,0));
  await qr.start({mode:'approve',coreUrl:'https://core.example',baseUrl:'https://command.example'});
  release();
  assert.equal((await first).status,'pending');
  assert.equal((await second).status,'pending');
  assert.equal(qr.current().qr.includes('chal-2'),true);
  qr.cancel();
  assert.equal(qr.current(),null);
});

test('a QR code that was replaced or cancelled while Core made it is dropped',async()=>{
  const waiting=[];
  const qr=createQrLogin({fetchImpl:()=>new Promise((resolve,reject)=>waiting.push({
    done:id=>resolve(Response.json({challengeId:id,pollToken:'poll-'+id,expiresIn:60})),fail:()=>reject(Error('offline'))}))});
  const begin=()=>qr.start({mode:'approve',coreUrl:'https://core.example',baseUrl:'https://command.example'});
  const first=begin(),second=begin(),third=begin();
  waiting[2].done('chal-3');
  assert.equal((await third).ok,true);
  waiting[0].done('chal-1');
  waiting[1].fail();
  assert.deepEqual(await first,{ok:false,code:'cancelled'});
  assert.deepEqual(await second,{ok:false,code:'cancelled'});
  assert.match(qr.current().qr,/challenge=chal-3/);
  const last=begin();
  qr.cancel();
  waiting[3].done('chal-4');
  assert.deepEqual(await last,{ok:false,code:'cancelled'});
  assert.equal(qr.current(),null);
});

test('a slow QR request never ends the newer code, and a browser sign-in replaces it',async()=>{
  const waiting=[];
  const qr=createQrLogin({fetchImpl:()=>new Promise(resolve=>waiting.push(id=>
    resolve(Response.json({challengeId:id,pollToken:'poll-'+id,expiresIn:60}))))});
  const until=async count=>{while(waiting.length<count)await new Promise(resolve=>setImmediate(resolve));};
  const handle=bridge({request:async()=>({}),qr,connect:async()=>({ok:true,coreUrl:'https://core.example'}),
    sso:{signedIn:false,signIn:async()=>({ok:true}),cancel(){}}});
  const begin=()=>handle('sso','qrStart',{baseUrl:'command.example'});
  const first=begin();
  await until(1);
  const second=begin();
  await until(2);
  waiting[1]('chal-2');
  assert.equal((await second).ok,true);
  waiting[0]('chal-1');
  assert.deepEqual(await first,{ok:false,code:'cancelled'});
  assert.match(qr.current().qr,/challenge=chal-2/);
  const third=begin();
  await until(3);
  assert.equal((await handle('sso','signIn',{baseUrl:'command.example'})).ok,true);
  waiting[2]('chal-3');
  assert.deepEqual(await third,{ok:false,code:'cancelled'});
  assert.equal(qr.current(),null);
});
