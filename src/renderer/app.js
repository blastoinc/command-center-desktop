'use strict';
const $=s=>document.querySelector(s);
const {request,sso,onNavigate,theme,accounts,qr}=window.center;
let locale=localStorage.getItem('locale'),settings,home,sequence=0,themeReady=false,loginError='',addingAccount=false,qrActive=false,qrTimer=0,shownAccount;
const t=key=>settings?.labels[key]??key;
const kit=()=>window.BlastoUI;
const renderApps=createAppSwitcher($('#switcher'),t,window.center);
window.center.onSwitcher(state=>{if(settings)renderApps(state);});
window.center.onAccounts?.(()=>{if(settings)void refresh();});
const panels=createPanels($('aside'),request,refresh,()=>home,t);
function node(tag,text,onclick){
  return Object.assign(document.createElement(tag),{textContent:text,onclick});
}
function markdown(text){
  return typeof markdownView==='function'?markdownView(text):node('p',text);
}
function help(){
  panels.panel(t('help'),markdown(settings.help),node('button',t('chief'),()=>$('#prompt').focus()));
}
function applyTheme(preference){
  const pref=preference==='light'||preference==='dark'?preference:'system';
  try{localStorage.setItem('blasto.theme_preference',pref);}catch{}
  document.documentElement.setAttribute('data-theme',pref);
  kit()?.applyTheme(pref);
}
function appearance(){
  const box=node('div');
  box.className='appearance';
  const caption=node('span',t('appearance'));
  caption.className='eyebrow';
  const control=node('div');
  control.setAttribute('data-blasto-theme-control','');
  control.setAttribute('role','group');
  control.setAttribute('aria-label',t('theme'));
  box.append(caption,node('strong',t('theme')),control);
  return box;
}
function settingsPanel(){
  const status=node('p');
  status.setAttribute('role','status');
  const language=node('button',locale==='es'?'English':'Español',()=>{
    locale=locale==='es'?'en':'es';localStorage.setItem('locale',locale);configure();
  });
  language.className='btn btn-secondary';
  const languageGroup=node('div');
  languageGroup.append(node('strong',t('language')),language);
  panels.panel(t('settings'),appearance(),languageGroup,status);
  kit()?.syncThemeControls();
}
async function persistTheme(preference){
  applyTheme(preference);
  const result=await theme('set',preference).catch(()=>({theme_preference:preference,synced:false}));
  applyTheme(result.theme_preference);
  kit()?.toast(t(result.synced?'theme_saved':'theme_local'),{kind:result.synced?'success':'info'});
}
function bindTheme(){
  if(themeReady||!kit())return;
  themeReady=true;
  kit().initTheme({onChange:preference=>{void persistTheme(preference);}});
}
async function syncTheme(){
  const remote=await theme('sync').catch(()=>null);
  if(remote?.theme_preference){
    applyTheme(remote.theme_preference);
    kit()?.setPreference(remote.theme_preference,{notify:false});
  }
}
function hostOf(value){
  try{return new URL(value).host;}catch{return value||'';}
}
function initials(account){
  const source=(account?.displayName||account?.email||'?').trim();
  const parts=source.split(/[\s@._-]+/).filter(Boolean);
  return ((parts[0]?.[0]||'?')+(parts[1]?.[0]||'')).toUpperCase();
}
function avatarNode(account){
  if(account?.avatarUrl){
    const img=document.createElement('img');
    img.src=account.avatarUrl;
    img.alt='';
    img.referrerPolicy='no-referrer';
    return img;
  }
  return node('span',initials(account));
}
function closeAccountMenu(){
  const menu=$('#account-menu'),button=$('#account-button');
  if(!menu||!button)return;
  menu.hidden=true;
  button.setAttribute('aria-expanded','false');
}
// The unsaved account is an open session that could not be written to the shared store.
async function renderAccountSwitcher(unsaved){
  const root=$('#account'),button=$('#account-button'),menu=$('#account-menu');
  const state=await accounts?.('status').catch(()=>({accounts:[]}))||{accounts:[]};
  const signedIn=Boolean(home)||(state.accounts.length>0||Boolean(unsaved))&&!addingAccount;
  const active=unsaved||state.accounts.find(account=>account.id===state.activeAccountId)||state.accounts[0];
  // Panels keep the previous Worker's records. Close them when the open account changes.
  if(shownAccount&&state.activeAccountId&&shownAccount!==state.activeAccountId)panels.close();
  if(state.activeAccountId)shownAccount=state.activeAccountId;
  else if(!signedIn)shownAccount=undefined;
  root.hidden=!signedIn||!active;
  if(root.hidden){closeAccountMenu();return state;}
  button.replaceChildren(avatarNode(active));
  button.title=active.displayName||active.email||t('sso_accounts');
  button.setAttribute('aria-label',t('sso_accounts'));
  button.onclick=event=>{
    event.stopPropagation();
    const open=menu.hidden;
    menu.hidden=!open;
    button.setAttribute('aria-expanded',String(open));
    if(open)fillAccountMenu(state,active);
  };
  if(!menu.hidden)fillAccountMenu(state,active);
  return state;
}
async function showSignOut(result){
  addingAccount=false;
  // Close the old account's panels first, so the message below stays open.
  panels.close();
  shownAccount=undefined;
  const failed=result?.code==='sign_out'?t('sso_error_sign_out'):'';
  if(failed)loginError=failed;
  await refresh();
  if(failed&&home)panels.panel(t('sso_accounts'),node('p',failed));
}
function fillAccountMenu(state,active){
  const menu=$('#account-menu');
  const header=node('div');
  header.className='account-current';
  header.append(avatarNode(active),node('strong',active.displayName||active.email||t('sso_accounts')),
    node('small',active.email||''),node('small',hostOf(active.baseUrl)));
  menu.replaceChildren(header);
  for(const account of state.accounts){
    if(account.id===active.id)continue;
    const row=node('button','');
    row.className='account-row';
    row.setAttribute('role','menuitem');
    row.append(avatarNode(account),node('span',account.displayName||account.email),node('small',hostOf(account.baseUrl)));
    row.onclick=async()=>{
      closeAccountMenu();
      const switched=await accounts('switch',account.id);
      if(switched?.ok)panels.close();
      addingAccount=false;
      await refresh();
    };
    menu.append(row);
  }
  const link=node('button',t('sso_linkDevice'),async()=>{
    closeAccountMenu();
    await showLinkQr();
  });
  link.className='account-row';
  link.setAttribute('role','menuitem');
  const add=node('button',t('sso_addAccount'),async()=>{
    closeAccountMenu();
    addingAccount=true;
    // The dashboard buttons need the records that are cleared here, so remove them and drop a refresh still drawing them.
    sequence++;
    home=null;
    loginError='';
    panels.close();
    clearDashboard();
    await renderAccountSwitcher();
    await renderLogin();
  });
  add.className='account-row';
  add.setAttribute('role','menuitem');
  const out=node('button',t('sso_signOutAccount'),async()=>{
    closeAccountMenu();
    await showSignOut(await accounts('signOut'));
  });
  out.className='account-row';
  out.setAttribute('role','menuitem');
  menu.append(link,add,out);
  if(state.accounts.length>1){
    const all=node('button',t('sso_signOutAll'),async()=>{
      closeAccountMenu();
      await showSignOut(await accounts('signOutAll'));
    });
    all.className='account-row';
    all.setAttribute('role','menuitem');
    menu.append(all);
  }
}
async function startSignIn(baseUrl,coreUrl,message,button){
  const task=async()=>{
    if(!baseUrl){
      loginError=t('sso_error_invalid_url');
      message.setAttribute('role','alert');
      message.textContent=loginError;
      throw Error(loginError);
    }
    message.setAttribute('role','status');
    message.textContent=t('sso_waiting');
    const result=await sso('signIn',coreUrl,baseUrl).catch(()=>({code:'failed'}));
    if(!result.ok){
      loginError=t('sso_error_'+(result.code||'failed'));
      message.setAttribute('role','alert');
      message.textContent=loginError;
      const card=message.parentElement;
      if(card&&!card.querySelector('[data-retry]')){
        const again=node('button',t('retry'),()=>{loginError='';refresh();});
        again.className='btn btn-secondary';
        again.setAttribute('data-retry','');
        card.append(again);
      }
      throw Error(loginError);
    }
    try{localStorage.setItem('blastoUrl',baseUrl);}catch{}
    addingAccount=false;
    loginError='';
    panels.close();
    await configure();
    await syncTheme();
  };
  if(kit()?.runAction)await kit().runAction(button,task,{pendingLabel:t('sso_waiting'),successLabel:t('sso_signIn')});
  else{
    button.disabled=true;
    try{await task();}catch{}
    button.disabled=false;
  }
}
function haltQr(){
  qrActive=false;
  if(qrTimer){clearInterval(qrTimer);qrTimer=0;}
}
async function stopQr(){
  haltQr();
  await qr?.('sso','qrCancel').catch(()=>{});
}
function paintQr(card,session,hint){
  const image=node('div');
  image.className='signin-qr';
  image.innerHTML=session.svg||'';
  const countdown=node('p');
  countdown.className='signin-countdown';
  const tick=()=>{
    const left=Math.max(0,Math.ceil((session.expiresAt-Date.now())/1000));
    countdown.textContent=t('sso_qrExpires').replace('{seconds}',String(left));
    return left;
  };
  tick();
  card.append(image,node('p',hint),countdown);
  return {countdown,tick};
}
async function startQrLogin(baseUrl,coreUrl,message){
  haltQr();
  if(!baseUrl){
    loginError=t('sso_error_invalid_url');
    message.setAttribute('role','alert');
    message.textContent=loginError;
    return;
  }
  try{localStorage.setItem('blastoUrl',baseUrl);}catch{}
  const started=await qr('sso','qrStart',{baseUrl,coreUrl}).catch(()=>({code:'failed'}));
  if(started.code==='cancelled')return;
  if(!started.ok){
    loginError=t('sso_error_'+(started.code||'failed'));
    await renderLogin(true);
    return;
  }
  qrActive=true;
  const queue=$('#queue');
  const card=node('section');
  card.className='signin';
  const {tick}=paintQr(card,started,t('sso_qrHint'));
  const refreshQr=node('button',t('sso_qrRefresh'),()=>startQrLogin(baseUrl,coreUrl,message));
  refreshQr.className='btn btn-secondary';
  refreshQr.type='button';
  const cancel=node('button',t('cancel'),async()=>{
    await stopQr();
    // Refresh leaves the screen alone while an account is being added, so go back to its form.
    if(addingAccount)await renderLogin();
    else await refresh();
  });
  cancel.className='btn btn-secondary';
  cancel.type='button';
  card.append(refreshQr,cancel);
  queue.replaceChildren(card);
  watchQr(tick,()=>qr('sso','qrPoll').catch(()=>({code:'failed'})),async status=>{
    if(status.status==='pending')return;
    if(status.ok&&status.status==='approved'){
      haltQr();
      addingAccount=false;
      loginError='';
      await configure();
      await syncTheme();
      return;
    }
    await stopQr();
    loginError=t('sso_error_'+(status.code||'failed'));
    await renderLogin(true);
  });
}
// Polls one code at a time. A refreshed or cancelled code no longer decides what the screen shows.
function watchQr(tick,ask,settle){
  if(qrTimer)clearInterval(qrTimer);
  let polling=false;
  const timer=qrTimer=setInterval(async()=>{
    if(!qrActive)return;
    const live=tick();
    if(polling)return;
    polling=true;
    const status=live?await ask():{ok:false,status:'expired',code:'timeout'};
    if(qrTimer!==timer)return;
    await settle(status);
    polling=false;
  },1000);
}
async function showLinkQr(){
  haltQr();
  const started=await qr('accounts','qrLink').catch(()=>({code:'failed'}));
  if(started.code==='cancelled')return;
  if(!started.ok){
    panels.panel(t('sso_linkDevice'),node('p',t('sso_error_'+(started.code||'failed'))));
    return;
  }
  qrActive=true;
  const box=node('div');
  box.className='signin';
  const {tick}=paintQr(box,started,t('sso_linkHint'));
  const refreshQr=node('button',t('sso_qrRefresh'),()=>{void showLinkQr();});
  refreshQr.className='btn btn-secondary';
  refreshQr.type='button';
  box.append(refreshQr);
  panels.panel(t('sso_linkDevice'),box);
  watchQr(tick,()=>qr('accounts','qrPoll').catch(()=>({status:'pending'})),async status=>{
    if(status.status==='expired')await stopQr();
    else if(status.status==='linked'||status.status==='approved'){
      haltQr();
      panels.close();
    }
  });
  // Closing the panel ends this code and lets the dashboard refresh again.
  const timer=qrTimer;
  panels.onDismiss(()=>{if(qrTimer===timer)void stopQr().then(refresh);});
}
async function renderLogin(retry){
  await stopQr();
  const queue=$('#queue');
  const card=node('form');
  card.method='post';
  card.autocomplete='on';
  card.className='signin';
  card.setAttribute('action','');
  const logo=document.createElement('img');
  logo.src='repo-icons/command-center.svg';
  logo.alt='';
  logo.className='signin-logo';
  const saved=(()=>{try{return localStorage.getItem('blastoUrl')||'';}catch{return '';}})();
  const state=await sso('status').catch(()=>({}));
  const url=Object.assign(node('input'),{type:'text',name:'url',placeholder:'https://',
    value:saved||state.baseUrl||'',autocomplete:'url',spellcheck:false});
  url.setAttribute('aria-label',t('sso_blastoUrl'));
  const field=node('label',t('sso_blastoUrl'));
  field.append(url);
  const message=node('p',loginError);
  message.setAttribute('role',loginError?'alert':'status');
  const start=node('button',t('sso_signIn'));
  start.className='btn btn-primary';
  start.type='submit';
  const qrButton=node('button',t('sso_qrSignIn'));
  qrButton.className='btn btn-secondary';
  qrButton.type='button';
  const more=node('details');
  more.className='signin-more';
  const summary=node('summary',t('sso_more'));
  const core=Object.assign(node('input'),{type:'text',name:'core',placeholder:'https://',
    value:'',autocomplete:'url',spellcheck:false});
  const coreField=node('label',t('sso_coreUrl'));
  coreField.append(core);
  more.append(summary,coreField);
  card.onsubmit=event=>{
    event.preventDefault();
    try{localStorage.setItem('blastoUrl',url.value.trim());}catch{}
    startSignIn(url.value.trim(),core.value.trim(),message,start);
  };
  qrButton.onclick=()=>startQrLogin(url.value.trim(),core.value.trim(),message);
  card.append(logo,node('h2','Command Center'),field,start,qrButton,more,message);
  if(retry||loginError){
    const again=node('button',t('retry'),()=>{loginError='';refresh();});
    again.className='btn btn-secondary';
    again.type='button';
    card.append(again);
  }
  if(addingAccount){
    const cancel=node('button',t('cancel'),async()=>{
      // A browser sign-in that is still open must not add the account later.
      await sso('cancel').catch(()=>{});
      addingAccount=false;
      loginError='';
      await refresh();
    });
    cancel.className='btn btn-secondary';
    cancel.type='button';
    card.append(cancel);
  }
  queue.replaceChildren(card);
  url.focus();
}
function clearDashboard(){
  $('#identity').textContent='';
  $('nav').replaceChildren();$('#notice').replaceChildren();
  $('form').hidden=true;
}
async function account(){
  const state=await sso('status').catch(()=>({}));
  await renderAccountSwitcher(state.unsaved);
  return state;
}
async function configure(){
  settings=await request('settings',locale);
  locale=settings.locale;
  renderApps(await request('switcher','state'));
  panels.close();
  document.documentElement.lang=locale;
  for(const key of ['send','history','help','settings'])$('#'+key).textContent=t(key);
  $('#voice').title=t('voice');
  $('#prompt').placeholder=t('ask');
  bindTheme();
  kit()?.setStrings({theme:t('theme'),system:t('theme_system'),light:t('theme_light'),dark:t('theme_dark')});
  const cached=await theme('get').catch(()=>({theme_preference:'system'}));
  applyTheme(cached.theme_preference);
  account();
  await refresh();
}
// The timer passes background, so it never replaces a sign-in form that someone is filling in.
async function refresh(background){
  const id=++sequence;
  let h;
  try{h=await request('GET','/home');}catch{
    if(id!==sequence)return;
    if(background===true&&!home&&$('#queue form.signin'))return;
    if(home)panels.close();
    home=null;
    clearDashboard();
    const state=await account();
    if(qrActive)return;
    if(addingAccount||!state?.signedIn){
      const saved=await accounts?.('status').catch(()=>({accounts:[]}));
      await renderLogin(Boolean(loginError)||(!addingAccount&&saved?.accounts?.length>0));
      return;
    }
    loginError=t('invalid');
    const retry=node('button',t('retry'),refresh);
    retry.className='btn btn-secondary';
    $('#queue').replaceChildren(node('p',loginError),retry);
    return;
  }
  if(id!==sequence)return;
  if(addingAccount||qrActive)return;
  addingAccount=false;
  loginError='';
  if(!qrActive&&JSON.stringify([home?.me,home?.modules])!==JSON.stringify([h.me,h.modules]))panels.close();
  const signedIn=!home;
  home=h;
  if(signedIn)void syncTheme();
  $('#identity').textContent=[t(h.me.role),...h.me.store_ids,...h.me.team_ids].join(' · ');
  $('form').hidden=!h.modules.chief;
  const nav=$('nav'),queue=$('#queue'),notice=$('#notice');
  nav.replaceChildren();queue.replaceChildren();notice.replaceChildren();
  if(h.activated.length)notice.append(node('button',t('activated')+' · '+h.activated.map(t).join(', ')+' ×',
    ()=>panels.run('/entitlements/dismiss')));
  if(h.warnings.length)notice.append(Object.assign(node('p',t('usage')+' · '+h.warnings.at(-1)+'%'),{className:'pill pill-warning'}));
  const count=status=>h.bots.filter(b=>b.status===status).length;
  if(h.modules.bots)nav.append(node('button',t('bots')+' · '+count('active')+' '+t('active')+' · '+count('blocked')+' '+t('blocked'),panels.roster));
  for(const x of h.modules.standards)
    nav.append(node('button',t(x)+' · '+(h.summary[x].compliant??'–')+'% · '+h.summary[x].hard_drift+' '+t('drift'),()=>panels.standards(x)));
  const state=await account();
  if(id!==sequence)return;
  if(settings.coreUrl||state?.coreUrl)nav.append(node('button',t('trust_title'),panels.trust));
  if(!h.me.permissions.includes('attention:read'))return;
  queue.append(node('h2',t('attention')));
  for(const item of h.attention){
    const row=node('button',item.title+' '+(item.target_id||''),()=>panels.item(item));
    row.className='row';row.append(node('small',t(item.reason)+' →'));queue.append(row);
  }
  if(!h.attention.length)queue.append(Object.assign(node('p','✓　'+t('clear')),{className:'clear'}));
}
$('form').onsubmit=e=>{
  e.preventDefault();
  const button=$('#send');
  const task=async()=>{
    await panels.run('/chief-of-staff/turn',{prompt:$('#prompt').value});
    $('#prompt').value='';
  };
  if(kit()?.runAction)void kit().runAction(button,task,{pendingLabel:t('send')});
  else void task();
};
$('#help').onclick=help;
$('#settings').onclick=settingsPanel;
$('#history').onclick=panels.history;
$('#voice').onclick=()=>panels.voice(locale);
document.addEventListener('click',event=>{
  if(!$('#account')?.contains(event.target))closeAccountMenu();
});
document.onkeydown=e=>{
  if(e.key==='Escape'){if(qrActive&&home)void stopQr();panels.close();closeAccountMenu();}
  if(e.altKey&&e.code==='KeyA'){
    const item=home?.attention.find(i=>i.reason==='needs_approval');
    if(item)panels.item(item);
  }
};
onNavigate(route=>{
  if(route==='chief')$('#prompt').focus();
  else if(route==='help'&&settings)help();
  else if(settings)refresh();
});
configure();
setInterval(()=>refresh(true),30000);
