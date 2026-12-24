(function(){
  var p='system';
  try{p=localStorage.getItem('blasto.theme_preference')||'system';}catch(e){}
  if(p!=='light'&&p!=='dark')p='system';
  document.documentElement.setAttribute('data-theme',p);
})();
