import('./app.js').catch(()=>{
  const status=document.getElementById('boot-message');
  if(status)status.textContent='工作台暂时无法加载，请检查网络连接后重试。';
});
