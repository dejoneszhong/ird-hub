(()=>{
const g=id=>document.getElementById(id);
const esc=v=>String(v??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const num=v=>Number(v);
const fmt=v=>'$'+num(v).toLocaleString('en-NZ',{minimumFractionDigits:2,maximumFractionDigits:2});
const cents=v=>fmt(num(v)/100);
const monthName=m=>{const[y,mm]=m.split('-');return `${y} 年 ${Number(mm)} 月`};
const dash='<span class="muted-cell">—</span>';
const kpi=(label,value,cls='')=>`<div class="kpi ${cls}"><span>${esc(label)}</span><strong>${value}</strong></div>`;
const body=(id,html,state='ready')=>{const el=document.querySelector('#'+id+' .ov-body');el.dataset.state=state;el.innerHTML=html};
const fail=(id,msg)=>body(id,`<p class="ov-error">${esc(msg)}</p>`,'error');
async function get(url){const r=await fetch(url,{cache:'no-store'});const d=await r.json().catch(()=>({}));if(!r.ok)throw Error(d.error||'读取失败');return d}

// 新西兰当前年月：当前财年不显示尚未到来的月份
function nzMonthKey(){const p=new Intl.DateTimeFormat('en-NZ',{timeZone:'Pacific/Auckland',year:'numeric',month:'2-digit'}).formatToParts(new Date());return p.find(x=>x.type==='year').value+'-'+p.find(x=>x.type==='month').value}
// 财年内的月份，新的在上
function monthsDesc(start){
  const all=[...Array(9)].map((_,i)=>`${start}-${String(i+4).padStart(2,'0')}`).concat([...Array(3)].map((_,i)=>`${start+1}-${String(i+1).padStart(2,'0')}`));
  const now=nzMonthKey(),current=`${start}-04`<=now&&now<=`${start+1}-03`;
  return (current?all.filter(m=>m<=now):all).reverse();
}

// 财年分页：升序排列，默认选中最新一年
const state={};
const tabsHtml=(years,sel)=>`<nav class="subtabs" role="tablist" aria-label="财年">${years.map((y,i)=>`<a href="#" data-i="${i}" role="tab" aria-selected="${i===sel}">${esc(y.fyLabel)} 财年</a>`).join('')}</nav>`;
const bindTabs=(id,key,render)=>document.querySelectorAll('#'+id+' .subtabs a').forEach(a=>a.onclick=e=>{e.preventDefault();state[key].sel=Number(a.dataset.i);render()});
const setYears=(key,years)=>{const prev=state[key];state[key]={years,sel:prev&&prev.sel<years.length?prev.sel:years.length-1}};

/* ---------- 工资 ---------- */
let fyTimer=0,fyPolls=0,fyPaused=false;
function renderFy(){
  const {years,sel}=state.pay;const d=years[sel];if(!d)return;const t=d.totals,start=Number(d.fyStart.slice(0,4));
  g('ovFyPayMeta').textContent=`${d.runs} 个已过账周期${fyPaused?' · 上次读取 '+String(d.asOf).slice(0,10)+'（暂停中）':''}`;
  const by=Object.fromEntries(d.months.map(m=>[m.month,m]));
  const rows=monthsDesc(start).map(k=>{const m=by[k];return m?`<tr><td>${monthName(k)}</td><td class="money">${m.runs}</td><td class="money">${cents(m.grossCents)}</td><td class="money">${cents(m.taxCents)}</td><td class="money">${cents(m.kiwisaverCents)}</td><td class="money active">${cents(m.netCents)}</td></tr>`:`<tr><td>${monthName(k)}</td><td class="money">${dash}</td><td class="money">${dash}</td><td class="money">${dash}</td><td class="money">${dash}</td><td class="money">${dash}</td></tr>`}).join('');
  body('ovFyPay',`${tabsHtml(years,sel)}<div class="kpis">${kpi('税前收入',cents(t.grossCents))}${kpi('税（PAYE）',cents(t.taxCents))}${kpi('KiwiSaver',cents(t.kiwisaverCents))}${t.otherCents?kpi('其他扣款',cents(t.otherCents)):''}${kpi('税后收入',cents(t.netCents),'main')}</div>${d.unreconciledCents?`<p class="ov-warn">有 ${cents(d.unreconciledCents)} 对不上，请在 Xero 核对。</p>`:''}<h3 class="sub-h">每月明细</h3><div class="scroll"><table class="grid"><thead><tr><th>付款月</th><th class="money">周期数</th><th class="money">税前</th><th class="money">税</th><th class="money">KiwiSaver</th><th class="money">税后</th></tr></thead><tbody>${rows}</tbody><tfoot><tr><td>合计</td><td class="money">${t.runs}</td><td class="money">${cents(t.grossCents)}</td><td class="money">${cents(t.taxCents)}</td><td class="money">${cents(t.kiwisaverCents)}</td><td class="money">${cents(t.netCents)}</td></tr></tfoot></table></div>`);
  bindTabs('ovFyPay','pay',renderFy);
}
async function fy(refresh){
  clearTimeout(fyTimer);
  try{const d=await get('/api/overview/fy'+(refresh?'?refresh=1':''));
    fyPaused=!!d.paused;
    if(d.years&&d.years.length){setYears('pay',[...d.years].sort((a,b)=>a.fyStart.localeCompare(b.fyStart)));renderFy();if(d.pending&&fyPolls++<150)fyTimer=setTimeout(()=>fy(false),5000);else fyPolls=0;return}
    if(d.paused){g('ovFyPayMeta').textContent='';body('ovFyPay','<p class="ov-body" data-state="loading">建设期间已暂停读取 Xero，完工后恢复。</p>','loading');return}
    if(d.pending){const n=++fyPolls;g('ovFyPayMeta').textContent='';body('ovFyPay',`<p class="ov-body" data-state="loading">正在从 Xero 读取工资明细 ${d.done||0}/${d.total||'…'}（首次需要几分钟，Xero 限速）${d.message?'；上次错误：'+esc(d.message):''}</p>`,'loading');if(n<150)fyTimer=setTimeout(()=>fy(false),5000);return}
    fail('ovFyPay','暂无工资数据')
  }catch(e){fail('ovFyPay',e.message)}
}

let loadedAt=0;
window.loadOverview=(force)=>{
  if(!force&&Date.now()-loadedAt<60000)return;loadedAt=Date.now();
  fy(force);
};
g('ovFy').textContent='按财年（4 月至次年 3 月），新月份在上';
g('ovRefresh').onclick=()=>window.loadOverview(true);
})();
