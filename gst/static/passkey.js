(()=>{
const g=id=>document.getElementById(id),esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let st=null;const say=t=>{g('pkStatus').textContent=t};
function render(){
  const n=st.credentials.length;
  g('pkState').textContent=st.emergencyOff?'紧急开关已关闭登入':(st.active?'已启用':'未启用');
  g('pkList').innerHTML=n?'<thead><tr><th>名称</th><th>添加日期</th><th></th></tr></thead><tbody>'+st.credentials.map(c=>`<tr><td>${esc(c.name)}</td><td>${esc(c.created)}</td><td><button class="secondary" type="button" data-del="${esc(c.id)}">删除</button></td></tr>`).join('')+'</tbody>':'';
  g('pkList').querySelectorAll('[data-del]').forEach(b=>b.onclick=async()=>{
    if(b.dataset.arm!=='1'){b.dataset.arm='1';b.textContent='再点一次确认';setTimeout(()=>{b.dataset.arm='';b.textContent='删除'},4000);return}
    try{await wa.post('/api/auth/delete',{id:b.dataset.del});await load();say('已删除')}catch(e){say(e.message)}
  });
  const t=g('pkToggle');t.hidden=!n;t.textContent=st.enabled?'关闭指纹登入':'启用指纹登入（之后打开网站要先验证）';
  g('pkLogout').hidden=!st.active;
  g('pkAdd').disabled=!wa.supported();
  if(!wa.supported())say('这个浏览器或当前地址不支持指纹（需要 https 地址）');
}
async function load(){try{st=await (await fetch('/api/auth/status')).json();render()}catch(e){say('读取失败')}}
g('pkAdd').onclick=async()=>{
  try{g('pkAdd').disabled=true;say('请按提示验证指纹…');
    const o=await wa.post('/api/auth/register/options'),cred=await wa.create(o);
    await wa.post('/api/auth/register/verify',{credential:cred,name:g('pkName').value});g('pkName').value='';await load();say('指纹已添加。点“启用指纹登入”后才会要求登入')
  }catch(e){say(e.name==='NotAllowedError'?'已取消或超时':(e.name==='InvalidStateError'?'这个设备已经登记过了':e.message))}finally{g('pkAdd').disabled=!wa.supported()}
};
g('pkToggle').onclick=async()=>{try{await wa.post('/api/auth/enable',{enabled:!st.enabled});await load();say(st.enabled?'指纹登入已启用':'指纹登入已关闭')}catch(e){say(e.message)}};
g('pkLogout').onclick=async()=>{try{await wa.post('/api/auth/logout');location.replace('/login')}catch(e){say(e.message)}};
load();
})();
