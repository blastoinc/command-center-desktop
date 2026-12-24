'use strict';
const $=s=>document.querySelector(s);
const {request,sso,onNavigate}=window.center;
let locale=localStorage.getItem('locale'),settings,home,sequence=0;
const t=key=>settings?.labels[key]??key;
const renderApps=createAppSwitcher($('#switcher'),t,window.center);
window.center.onSwitcher(state=>{if(settings)renderApps(state);});
const panels=createPanels($('aside'),request,refresh,()=>home,t);
function node(tag,text,onclick){
  return Object.assign(document.createElement(tag),{textContent:text,onclick});
}
function help(){
  panels.panel(t('help'),node('pre',settings.help),node('button',t('chief'),()=>$('#prompt').focus()));
}
function signIn(coreUrl){
  const url=Object.assign(node('input'),{type:'url',placeholder:'https://',
    value:coreUrl||localStorage.getItem('coreUrl')||''});
  const field=node('label',t('sso_coreUrl')),message=node('p');
  message.setAttribute('role','status');
  field.append(url);
  const start=node('button',t('sso_signIn'),async()=>{
    start.disabled=true;message.textContent=t('sso_waiting');
    const result=await sso('signIn',url.value.trim()).catch(()=>({code:'failed'}));
    start.disabled=false;
    if(!result.ok){message.textContent=t('sso_error_'+result.code);return;}
    localStorage.setItem('coreUrl',url.value.trim());
    panels.close();
    account();
  });
  panels.panel(t('sso_signIn'),field,start,node('button',t('cancel'),()=>{sso('cancel');panels.close();}),message);
}
async function signOut(){
  const result=await sso('signOut').catch(()=>({code:'sign_out'}));
  await refresh();
  if(!result.ok)panels.panel(t('sso_signOut'),node('p',t('sso_error_'+result.code)));
}
async function account(){
  const state=await sso('status').catch(()=>({})),button=$('#account');
  button.hidden=!state.available&&!state.signedIn;
  button.textContent=t(state.signedIn?'sso_signOut':'sso_signIn');
  button.onclick=state.signedIn?signOut:()=>signIn(state.coreUrl);
}
async function configure(role){
  settings=await request('settings',locale,{role});
  locale=settings.locale;
  renderApps(await request('switcher','state'));
  panels.close();
  document.documentElement.lang=locale;
  for(const key of ['send','history','help'])$('#'+key).textContent=t(key);
  $('#voice').title=t('voice');
  $('#prompt').placeholder=t('ask');
  $('#language').textContent=locale==='es'?'English':'Español';
  $('#roles').hidden=!settings.roles.length;
  $('#roles').title=t('preview');
  $('#roles').replaceChildren(...settings.roles.map(value=>new Option(t(value),value,false,value===settings.role)));
  account();
  await refresh();
}
async function refresh(){
  const id=++sequence;
  let h;
  try{h=await request('GET','/home');}catch{
    if(id!==sequence)return;
    // Keep the sign-in panel open while there is no session.
    if(home)panels.close();
    home=null;$('#identity').textContent='';account();
    panels.trust.mount($('nav'),{});$('nav').replaceChildren();$('#notice').replaceChildren();
    $('form').hidden=true;$('#queue').replaceChildren(node('button',t('retry'),refresh));return;
  }
  if(id!==sequence)return;
  if(JSON.stringify([home?.me,home?.modules])!==JSON.stringify([h.me,h.modules]))panels.close();
  home=h;
  $('#identity').textContent=[t(h.me.role),...h.me.store_ids,...h.me.team_ids].join(' · ');
  $('form').hidden=!h.modules.chief;
  const nav=$('nav'),queue=$('#queue'),notice=$('#notice');
  nav.replaceChildren();queue.replaceChildren();notice.replaceChildren();
  if(h.activated.length)notice.append(node('button',t('activated')+' · '+h.activated.map(t).join(', ')+' ×',
    ()=>panels.run('/entitlements/dismiss')));
  if(h.warnings.length)notice.append(node('p',t('usage')+' · '+h.warnings.at(-1)+'%'));
  const count=status=>h.bots.filter(b=>b.status===status).length;
  if(h.modules.bots)nav.append(node('button',t('bots')+' · '+count('active')+' '+t('active')+' · '+count('blocked')+' '+t('blocked'),panels.roster));
  for(const x of h.modules.standards)
    nav.append(node('button',t(x)+' · '+(h.summary[x].compliant??'–')+'% · '+h.summary[x].hard_drift+' '+t('drift'),()=>panels.standards(x)));
  request('trust','discover').catch(()=>({})).then(flags=>{
    if(id===sequence) panels.trust.mount(nav,flags);
  });
  if(!h.me.permissions.includes('attention:read'))return;
  queue.append(node('h2',t('attention')));
  for(const item of h.attention){
    const row=node('button',item.title+' '+(item.target_id||''),()=>panels.item(item));
    row.className='row';row.append(node('small',t(item.reason)+' →'));queue.append(row);
  }
  if(!h.attention.length)queue.append(Object.assign(node('p','✓　'+t('clear')),{className:'clear'}));
}
$('form').onsubmit=e=>{
  e.preventDefault();panels.run('/chief-of-staff/turn',{prompt:$('#prompt').value});$('#prompt').value='';
};
$('#language').onclick=()=>{locale=locale==='es'?'en':'es';localStorage.setItem('locale',locale);configure();};
$('#roles').onchange=e=>configure(e.target.value);
$('#help').onclick=help;
$('#history').onclick=panels.history;
$('#voice').onclick=()=>panels.voice(locale);
document.onkeydown=e=>{
  if(e.key==='Escape')panels.close();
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
setInterval(refresh,30000);
