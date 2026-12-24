'use strict';
function createAppSwitcher(root,t,center){
  const current='command-center';
  let previous,dispose=()=>{};
  function element(tag,attributes={},text=''){
    const el=document.createElement(tag);
    for(const [key,value] of Object.entries(attributes))el.setAttribute(key,value);
    el.textContent=text;
    return el;
  }
  function brand(el,id,name){
    el.append(element('img',{src:'repo-icons/'+id+'.svg',alt:'',width:20,height:20}),element('span',{},name));
    return el;
  }
  function render(state){
    const key=JSON.stringify([state,t('switcher_menu_label')]);
    if(previous===key)return;
    previous=key;
    dispose();
    const {apps,suspended,canRenew}=state;
    const multi=!suspended&&apps.length>1;
    const trigger=multi?element('button',{type:'button','aria-haspopup':'menu','aria-expanded':false,
      'aria-controls':'blasto-app-switcher-menu','aria-label':t('switcher_aria_label')}):element('div');
    trigger.className='app-brand';
    root.replaceChildren(brand(trigger,current,'Command Center'));
    const billing=document.querySelector('#billing');
    billing.hidden=!suspended;
    document.querySelector('main').hidden=Boolean(suspended);
    document.querySelector('aside').inert=Boolean(suspended);
    billing.replaceChildren();
    const error=element('div',{role:'alert',class:'switch-error'});
    root.append(error);
    async function launch(id){
      if(id!==current&&!await center.openApp(id).catch(()=>false)){
        const retry=element('button',{},t('switcher_retry'));
        retry.onclick=()=>{error.replaceChildren();launch(id);};
        error.replaceChildren(t('switcher_error'),retry);
      }
    }
    if(suspended){
      billing.append(element('h2',{},t('billingTitle')),element('p',{},t('billingBody')));
      if(canRenew){
        const renew=element('button',{},t('billingRenew'));
        renew.onclick=()=>launch('renew');
        billing.append(renew);
      }
    }
    if(!multi)return;
    const events=new AbortController();
    let popup,restore;
    dispose=()=>{events.abort();close();};
    trigger.append(element('i',{'aria-hidden':true}));
    function close(){
      if(!popup)return;
      if(popup.open)popup.close();
      popup.remove();
      popup=null;
      trigger.setAttribute('aria-expanded',false);
      restore?.focus();
    }
    function show(modal){
      close();
      error.replaceChildren();
      restore=modal?document.activeElement:trigger;
      const label=t('switcher_menu_label');
      popup=element(modal?'dialog':'div',{class:'switch-panel','aria-label':label});
      const list=element('div',{id:modal?'jump-results':'blasto-app-switcher-menu',
        role:modal?'listbox':'menu','aria-label':label});
      const input=element('input',{role:'combobox','aria-controls':list.id,'aria-expanded':true,
        'aria-autocomplete':'list','aria-label':t('switcher_search_placeholder'),placeholder:t('switcher_search_placeholder')});
      const empty=element('div',{role:'status'},t('switcher_no_results'));
      let index,rows;
      function select(next){
        if(!rows.length)return;
        index=(next+rows.length)%rows.length;
        if(!modal){rows[index].focus();return;}
        rows.forEach((row,i)=>row.setAttribute('aria-selected',i===index));
        input.setAttribute('aria-activedescendant',rows[index].id);
        rows[index].scrollIntoView({block:'nearest'});
      }
      function filter(){
        const query=input.value.trim().toLowerCase();
        rows=apps.filter(app=>app.name.toLowerCase().includes(query)).map(({id,name})=>{
          const active=id===current;
          const row=brand(element(modal?'div':'button',{id:'jump-'+id,
            role:modal?'option':'menuitemradio',class:'switch-row'}),id,name);
          if(!modal){row.tabIndex=-1;row.setAttribute('aria-checked',active);}
          if(active){
            row.setAttribute('aria-current','page');
            row.append(element('b',{'aria-label':t('switcher_current_badge')},'✓'));
          }
          row.onclick=()=>{close();launch(id);};
          return row;
        });
        list.replaceChildren(...rows);
        empty.hidden=Boolean(rows.length);
        input.removeAttribute('aria-activedescendant');
        select(0);
      }
      if(modal){
        popup.setAttribute('aria-modal',true);
        const search=element('div',{class:'jump-search'});
        search.append(element('i',{'aria-hidden':true}),input,element('kbd',{},'Esc'));
        popup.append(search,list,empty);
        input.oninput=filter;
        popup.oncancel=e=>{e.preventDefault();close();};
        popup.onclick=e=>{if(e.target===popup)close();};
      }else{
        trigger.setAttribute('aria-expanded',true);
        const footer=element('footer',{},t('switcher_shortcut_hint'));
        footer.append(element('kbd',{},navigator.platform.includes('Mac')?'⌘K':'Ctrl K'));
        popup.append(element('div',{class:'switch-title'},label),list,footer);
      }
      root.append(popup);
      if(modal){popup.showModal();input.focus();}
      filter();
      popup.onkeydown=e=>{
        const moves={ArrowDown:index+1,ArrowUp:index-1,Home:0,End:rows.length-1};
        if(Object.hasOwn(moves,e.key))select(moves[e.key]);
        else if(e.key==='Escape'||(!modal&&e.key==='Tab'))close();
        else if(e.key==='Enter'||(!modal&&e.key===' '))rows[index]?.click();
        else if(e.key==='Tab')input.focus();
        else return;
        e.preventDefault();
        e.stopPropagation();
      };
    }
    trigger.onclick=()=>popup?close():show(false);
    document.addEventListener('keydown',e=>{
      if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'){
        e.preventDefault();
        if(!popup?.open)show(true);
      }
    },{signal:events.signal});
    document.addEventListener('mousedown',e=>{
      if(popup&&!root.contains(e.target)){e.preventDefault();close();}
    },{signal:events.signal});
  }
  return render;
}
