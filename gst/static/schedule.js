/* 定时发送选择器：日期点开日历选（周一排第一列），时间手动输入 HH:mm；新西兰时间 */
(()=>{
const WD=['一','二','三','四','五','六','日'];
const pad=n=>String(n).padStart(2,'0');
const nzToday=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Pacific/Auckland'}).format(new Date());
function parseDate(v){
  const m=/^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(v.trim());if(!m)return null;
  const y=+m[1],mo=+m[2],d=+m[3],t=new Date(Date.UTC(y,mo-1,d));
  return t.getUTCFullYear()===y&&t.getUTCMonth()===mo-1&&t.getUTCDate()===d?`${y}-${pad(mo)}-${pad(d)}`:null;
}
function build(root){
  root.classList.add('sp');
  root.innerHTML='<input type="text" class="sp-date" inputmode="numeric" placeholder="日期 2026-11-20" maxlength="10" autocomplete="off" aria-label="定时发送日期"><input type="text" class="sp-time" inputmode="numeric" placeholder="时间 09:30" maxlength="5" autocomplete="off" aria-label="定时发送时间（24 小时制）"><div class="sp-pop" hidden></div>';
  const di=root.querySelector('.sp-date'),pop=root.querySelector('.sp-pop');
  let y,m;
  function draw(){
    const first=new Date(Date.UTC(y,m,1)),lead=(first.getUTCDay()+6)%7,days=new Date(Date.UTC(y,m+1,0)).getUTCDate();
    const sel=parseDate(di.value),today=nzToday();
    let h=`<div class="sp-head"><button type="button" class="secondary mini" data-n="-1" aria-label="上个月">‹</button><strong>${y} 年 ${m+1} 月</strong><button type="button" class="secondary mini" data-n="1" aria-label="下个月">›</button></div><div class="sp-grid">`+WD.map(w=>`<span class="sp-wd">${w}</span>`).join('');
    for(let i=0;i<lead;i++)h+='<span></span>';
    for(let d=1;d<=days;d++){const s=`${y}-${pad(m+1)}-${pad(d)}`;h+=`<button type="button" class="sp-day${s===sel?' on':''}${s===today?' today':''}" data-d="${s}">${d}</button>`}
    pop.innerHTML=h+'</div>';
  }
  function open(){const s=parseDate(di.value)||nzToday();[y,m]=[+s.slice(0,4),+s.slice(5,7)-1];draw();pop.hidden=false}
  di.addEventListener('focus',open);di.addEventListener('click',open);
  di.addEventListener('input',()=>{if(!pop.hidden){const s=parseDate(di.value);if(s){[y,m]=[+s.slice(0,4),+s.slice(5,7)-1]}draw()}});
  pop.addEventListener('mousedown',e=>e.preventDefault());
  pop.addEventListener('click',e=>{
    const b=e.target.closest('button');if(!b)return;
    if(b.dataset.n){m+=+b.dataset.n;if(m<0){m=11;y--}if(m>11){m=0;y++}draw();return}
    if(b.dataset.d){di.value=b.dataset.d;pop.hidden=true;root.querySelector('.sp-time').focus()}
  });
  document.addEventListener('mousedown',e=>{if(!root.contains(e.target))pop.hidden=true});
  document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!pop.hidden){pop.hidden=true;e.stopImmediatePropagation()}},true);
}
document.querySelectorAll('[data-sp]').forEach(build);
const el=id=>document.getElementById(id);
/* 返回 ''（没填）或 'YYYY-MM-DDTHH:mm'；填了一半或格式不对就抛错 */
window.spGet=id=>{
  const r=el(id),dv=r.querySelector('.sp-date').value.trim(),tv=r.querySelector('.sp-time').value.trim();
  if(!dv&&!tv)return '';
  const d=parseDate(dv);if(!d)throw Error('定时发送的日期不对：点日期框从日历里选，或按 2026-11-20 输入');
  const m=/^(\d{1,2}):(\d{2})$/.exec(tv.replace('：',':'));
  if(!m||+m[1]>23||+m[2]>59)throw Error('定时发送的时间不对：请手动输入 24 小时制，如 09:30（新西兰时间）');
  return `${d}T${pad(+m[1])}:${m[2]}`;
};
window.spSet=(id,v)=>{const r=el(id),m=/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/.exec(v||'');r.querySelector('.sp-date').value=m?m[1]:'';r.querySelector('.sp-time').value=m?m[2]:'';r.querySelector('.sp-pop').hidden=true};
window.spClear=id=>{const r=el(id);r.querySelector('.sp-date').value='';r.querySelector('.sp-time').value='';r.querySelector('.sp-pop').hidden=true};
})();
