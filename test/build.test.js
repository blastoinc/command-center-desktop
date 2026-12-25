'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const hook=require('../scripts/windows-sign-hook');
const build=import('../scripts/build.mjs');
const temp=t=>{
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'cc-build-'));
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  return folder;
};
const complete=names=>Object.fromEntries(names.map(name=>[name,'value']));
const mac=names=>({
  ...complete(names),
  APPLE_API_KEY_P8:'-----BEGIN PRIVATE KEY-----\nvalue\n-----END PRIVATE KEY-----',
  APPLE_API_KEY_ID:'ABCD123456',
  APPLE_API_ISSUER_ID:'00000000-0000-4000-8000-000000000000',
  APPLE_TEAM_ID:'ABCD123456'
});

test('signing is off unless requested',async()=>{
  const {parseArgs}=await build;
  for(const platform of ['darwin','linux','win32']) assert.deepEqual(parseArgs([],platform),{sign:false});
  assert.deepEqual(parseArgs(['--sign'],'darwin'),{sign:true});
  assert.deepEqual(parseArgs(['--sign','prepare'],'win32'),{sign:true,stage:'prepare'});
  assert.throws(()=>parseArgs(['--sign'],'win32'));
  assert.throws(()=>parseArgs(['--sign','prepare'],'linux'));
  assert.throws(()=>parseArgs(['--signed'],'linux'));
});
test('signing fails when any credential is missing or blank',async()=>{
  const {checkCredentials,credentials}=await build;
  for(const [platform,names] of Object.entries(credentials)) for(const name of names) for(const value of [undefined,' ']) {
    assert.throws(()=>checkCredentials(platform,{...complete(names),[name]:value}),new RegExp(name));
  }
  assert.doesNotThrow(()=>checkCredentials('darwin',mac(credentials.darwin)));
});
test('signing rejects malformed Azure, Apple and GPG settings and other branches',async()=>{
  const {checkCredentials,credentials}=await build;
  const id='00000000-0000-4000-8000-000000000000';
  const azure={...complete(credentials.win32),AZURE_SIGNING_ENDPOINT:'https://eus.codesigning.azure.net',
    AZURE_CLIENT_ID:id,AZURE_TENANT_ID:id,AZURE_SUBSCRIPTION_ID:id};
  assert.doesNotThrow(()=>checkCredentials('win32',azure));
  assert.throws(()=>checkCredentials('win32',{...azure,AZURE_SIGNING_ENDPOINT:'https://example.com'}),/ENDPOINT/);
  assert.throws(()=>checkCredentials('win32',{...azure,AZURE_TENANT_ID:'tenant'}),/AZURE_TENANT_ID/);
  assert.throws(()=>checkCredentials('linux',{...complete(credentials.linux),LINUX_GPG_FINGERPRINT:'ABCD1234'}),/full fingerprint/);
  assert.throws(()=>checkCredentials('darwin',{...mac(credentials.darwin),APPLE_API_KEY_ID:'short'}),/APPLE_API_KEY_ID/);
  assert.throws(()=>checkCredentials('darwin',{...mac(credentials.darwin),APPLE_API_ISSUER_ID:'issuer'}),/APPLE_API_ISSUER_ID/);
  assert.throws(()=>checkCredentials('darwin',{...mac(credentials.darwin),APPLE_API_KEY_P8:'not-a-key'}),/APPLE_API_KEY_P8/);
  assert.throws(()=>checkCredentials('darwin',{...mac(credentials.darwin),APPLE_TEAM_ID:'short'}),/APPLE_TEAM_ID/);
  const signed={...mac(credentials.darwin),GITHUB_ACTIONS:'true'};
  assert.throws(()=>checkCredentials('darwin',{...signed,GITHUB_REF:'refs/heads/topic'}),/main or a v\* tag/);
  assert.doesNotThrow(()=>checkCredentials('darwin',{...signed,GITHUB_REF:'refs/heads/main'}));
  assert.doesNotThrow(()=>checkCredentials('darwin',{...signed,GITHUB_REF:'refs/tags/v1.0.0'}));
});
test('builds do not pass signing credentials through',async()=>{
  const {credentials,withoutCredentials}=await build;
  const env={...complete(Object.values(credentials).flat()),AZURE_SIGNER_NAME:'x',CSC_LINK:'x',WIN_CSC_LINK:'x',
    APPLE_API_KEY:'x',MAC_CERTIFICATE:'x',PATH:'/bin'};
  assert.deepEqual(withoutCredentials(env),{PATH:'/bin'});
});
test('Windows hook swaps in the signed uninstaller and elevation helper',async t=>{
  const root=temp(t),folder=path.join(root,'signing');
  const uninstaller=path.join(root,'Command Center Setup 1.0.0.__uninstaller.exe'),installer=path.join(root,'Command Center Setup 1.0.0.exe');
  fs.writeFileSync(uninstaller,'unsigned');fs.writeFileSync(installer,'installer');
  await assert.rejects(hook({path:uninstaller},null,{stage:'package',folder}));
  await hook({path:uninstaller},null,{stage:'prepare',folder});
  await hook({path:installer},null,{stage:'prepare',folder});
  assert.deepEqual(fs.readdirSync(folder),['uninstaller.exe']);
  fs.writeFileSync(path.join(folder,'uninstaller.exe'),'signed');
  await hook({path:uninstaller},null,{stage:'package',folder});
  assert.equal(fs.readFileSync(uninstaller,'utf8'),'signed');
  await assert.rejects(hook({path:uninstaller},null,{stage:undefined,folder}));
});
test('Linux packages get verifiable GPG signatures',{skip:spawnSync('gpg',['--version']).status!==0&&'gpg is not installed'},async t=>{
  const {signLinux}=await build;
  const home=temp(t),dist=temp(t),passphrase='test only';
  const gpg=(...args)=>{
    const result=spawnSync('gpg',['--homedir',home,'--batch','--pinentry-mode','loopback','--passphrase',passphrase,...args],{encoding:'utf8',cwd:dist});
    assert.equal(result.status,0,result.stderr);
    return result.stdout;
  };
  t.after(()=>spawnSync('gpgconf',['--homedir',home,'--kill','gpg-agent']));
  gpg('--quick-generate-key','Signing test <test@example.com>','ed25519','sign','1d');
  const fingerprint=gpg('--with-colons','--list-keys').match(/^fpr:+([0-9A-F]+):/m)[1];
  const env={PATH:process.env.PATH,LINUX_GPG_PRIVATE_KEY:gpg('--armor','--export-secret-keys'),
    LINUX_GPG_PASSPHRASE:passphrase,LINUX_GPG_FINGERPRINT:fingerprint};
  const packages=['Command Center-1.0.0.AppImage','command-center-desktop_1.0.0_amd64.deb'];
  fs.writeFileSync(path.join(dist,packages[0]),'appimage');
  assert.throws(()=>signLinux(dist,env),/No \.deb/);
  fs.writeFileSync(path.join(dist,packages[1]),'deb');
  assert.throws(()=>signLinux(dist,{...env,LINUX_GPG_FINGERPRINT:'0'.repeat(40)}));
  assert.throws(()=>signLinux(dist,{...env,LINUX_GPG_PASSPHRASE:'wrong'}));
  signLinux(dist,env);
  for(const name of [...packages,'SHA256SUMS']) gpg('--verify',name+'.asc',name);
  assert.match(fs.readFileSync(path.join(dist,'blasto-release-key.asc'),'utf8'),/BEGIN PGP PUBLIC KEY BLOCK/);
  const sums=fs.readFileSync(path.join(dist,'SHA256SUMS'),'utf8').trim().split('\n');
  assert.deepEqual(sums.map(line=>line.slice(66)),packages);
});
