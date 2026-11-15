(()=>{
const g=id=>document.getElementById(id),cols=[['electric','电费'],['ev','EV charge'],['gas','煤气'],['insurance','保险'],['mortgage','房屋贷款'],['rates','地税']];
let data=null;
function tab(){const h=location.hash,route=h.startsWith('#settings')?'settings':h==='#invoice-terms'?'terms':h==='#invoice-history'?'history':h==='#invoice'?'invoice':h.startsWith('#gst')?'gst':h.startsWith('#home')?'home':h==='#payroll-bonus'?'bonus':(h==='#payroll-overview'||h.startsWith('#overview'))?'overview':'cycle';const view={overview:'Overview',cycle:'Payroll',bonus:'Payroll',gst:'Gst',home:'Home',invoice:'Invoice',history:'History',terms:'Terms',settings:'Settings'}[route];for(const k of ['Overview','Payroll','Gst','Home','Invoice','History','Terms','Settings'])g('tab'+k).hidden=k!==view;const sel={PayrollOverview:route==='overview',Payroll:route==='cycle'||route==='bonus'||route==='overview',PayrollCycle:route==='cycle'||route==='bonus',Gst:route==='gst',Home:route==='home',Invoice:route==='invoice'||route==='terms'||route==='history',InvoiceHistory:route==='history'||route==='invoice',InvoiceTerms:route==='terms',Settings:route==='settings'};document.querySelectorAll('.nav a').forEach(a=>a.setAttribute('aria-selected','false'));for(const k in sel)g('nav'+k).setAttribute('aria-selected',String(sel[k]));if(route==='cycle'||route==='bonus'){window.loadPayroll('week');g('payrollSub').textContent='本周工资 · 税前奖金、Xero 过账、转账三步'}if(route==='home'){const input=h==='#home-input';g('homeInput').hidden=!input;g('homeReport').hidden=input;g('homeSub').textContent=input?'账单与条款 · 上传账单 PDF 与固定费用条款（读出的金额要你确认才会填进报表）':'费用报表 · 按财年（4 月至次年 3 月）逐月记录';g('navHomeInput').setAttribute('aria-selected',String(input));g('navHomeReport').setAttribute('aria-selected',String(!input))}if(route==='gst'){const input=h==='#gst-input';g('gstResult').hidden=input;g('gstInput').hidden=!input;g('gstName').textContent=input?'基础数据':'申报结果';g('navGstResult').setAttribute('aria-selected',String(!input));g('navGstInput').setAttribute('aria-selected',String(input))}if(route==='overview'&&window.loadOverview)window.loadOverview();if(route==='settings'){const x=h==='#settings-xero';g('setLogin').hidden=x;g('setXero').hidden=!x;g('setSub').textContent=x?'Xero 连接 · 连接状态与代理运费口径':'登入 · 指纹登入';g('navSetLogin').setAttribute('aria-selected',String(!x));g('navSetXero').setAttribute('aria-selected',String(x))}if(route==='invoice'&&window.loadInvoice)window.loadInvoice();if(route==='terms'&&window.loadTerms)window.loadTerms();if(route==='history'&&window.loadHistory)window.loadHistory();if(route==='home'&&!data)load()}
const sum=(rows,k)=>rows.reduce((a,r)=>a+(r[k]===null||r[k]===''?0:Math.round(Number(r[k])*100)),0)/100;
const fmt=v=>v.toLocaleString('en-NZ',{minimumFractionDigits:2,maximumFractionDigits:2});
function year(){return g('hoYear').value}
function link(){}
function render(){
  link();
  const rows=data.years[year()];
  g('hoTable').innerHTML='<thead><tr><th>月份</th>'+cols.map(c=>`<th class="money">${c[1]}</th>`).join('')+'<th class="money">合计</th></tr></thead><tbody>'+rows.map((r,i)=>[r,i]).reverse().map(([r,i])=>`<tr><td>${r.month}</td>`+cols.map(c=>`<td class="money"><input inputmode="decimal" data-i="${i}" data-k="${c[0]}" value="${r[c[0]]??''}" aria-label="${r.month} ${c[1]}"></td>`).join('')+`<td class="money" data-row="${i}"></td></tr>`).join('')+'</tbody><tfoot><tr><td>全年合计</td>'+cols.map(c=>`<td class="money" data-col="${c[0]}"></td>`).join('')+'<td class="money" id="hoGrand"></td></tr></tfoot>';
  g('hoTable').querySelectorAll('input').forEach(inp=>inp.oninput=()=>{rows[inp.dataset.i][inp.dataset.k]=inp.value.trim()===''?null:inp.value.trim();totals();autoSave()});
  totals();
}
function totals(){
  const rows=data.years[year()];
  rows.forEach((r,i)=>{const t=cols.reduce((a,c)=>a+(Number(r[c[0]])||0),0);g('hoTable').querySelector(`[data-row="${i}"]`).textContent=fmt(t)});
  cols.forEach(c=>g('hoTable').querySelector(`[data-col="${c[0]}"]`).textContent=fmt(sum(rows,c[0])));
  g('hoGrand').textContent=fmt(cols.reduce((a,c)=>a+sum(rows,c[0]),0));
}
async function load(){
  try{const r=await fetch('/api/home-office'),v=await r.json();if(!r.ok)throw Error(v.error);data=v;
    const p=Object.fromEntries(new Intl.DateTimeFormat('en-NZ',{timeZone:'Pacific/Auckland',year:'numeric',month:'2-digit'}).formatToParts(new Date()).map(x=>[x.type,x.value])),curEnd=String(Number(p.year)+(Number(p.month)>=4?1:0));
    const has=y=>v.years[y].some(r=>cols.some(c=>r[c[0]]!==null&&r[c[0]]!==''));
    const ys=Object.keys(v.years).filter(y=>has(y)||y===curEnd).sort();const cur=year()&&ys.includes(year())?year():(ys.includes(curEnd)?curEnd:ys[ys.length-1]);
    g('hoYear').innerHTML=ys.map(y=>`<option value="${y}">${y}</option>`).join('');g('hoYear').value=cur;
    const tabs=()=>{g('hoTabs').innerHTML=ys.map(y=>`<a href="#" data-y="${y}" role="tab" aria-selected="${y===g('hoYear').value}">${Number(y)-1}/${y.slice(-2)} 财年</a>`).join('');g('hoTabs').querySelectorAll('a').forEach(a=>a.onclick=e=>{e.preventDefault();g('hoYear').value=a.dataset.y;tabs();render()})};
    window.hoTabs=tabs;tabs();render();g('hoStatus').textContent='';termsReady.then(applyTerms)}
  catch(e){g('hoStatus').textContent=e.message||'读取失败'}
}
g('hoCopy').onclick=()=>{
  if(!data)return;const y=Number(year()),rows=data.years[year()],lines=[`家庭办公室费用 · ${y-1}/${String(y).slice(-2)} 财年（${y-1}-04 至 ${y}-03）`];
  cols.forEach(c=>lines.push(`${c[1]}：NZD ${sum(rows,c[0]).toFixed(2)}`));
  const filled=rows.filter(r=>cols.some(c=>r[c[0]]!==null&&r[c[0]]!=='')).length;
  lines.push(`全年合计：NZD ${(cols.reduce((a,c)=>a+Math.round(sum(rows,c[0])*100),0)/100).toFixed(2)}`,`（已录入 ${filled} 个月；空白月份未计入）`);
  const text=lines.join('\n'),done=ok=>{g('hoStatus').textContent=ok?'已复制全年合计，可直接粘贴给会计':'浏览器未允许复制，请手动选择'+(g('hoStatus').textContent.includes('未保存')?'（有未保存的修改，复制的是页面当前数值）':'')};
  const fallback=()=>{const t=document.createElement('textarea');t.value=text;t.style.cssText='position:fixed;opacity:0';document.body.appendChild(t);t.select();let ok=false;try{ok=document.execCommand('copy')}catch{}document.body.removeChild(t);done(ok)};
  if(navigator.clipboard&&navigator.clipboard.writeText)navigator.clipboard.writeText(text).then(()=>done(true),fallback);else fallback();
};

let saveTimer=null,saveSeq=0;
function autoSave(){
  const y=year(),rows=data.years[y];g('hoStatus').textContent='正在保存…';clearTimeout(saveTimer);
  saveTimer=setTimeout(async()=>{
    const n=++saveSeq;
    try{const r=await fetch('/api/home-office',{method:'POST',headers:{'X-CSRF-Token':CSRF,'Content-Type':'application/json'},body:JSON.stringify({year:Number(y),rows})}),v=await r.json();if(!r.ok)throw Error(v.error||'保存失败');if(n===saveSeq)g('hoStatus').textContent='已自动保存 '+new Date().toLocaleTimeString('zh-CN',{timeZone:'Pacific/Auckland'})}
    catch(e){g('hoStatus').textContent='保存失败：'+e.message}
  },700)
}
(()=>{const n=g('notice');if(n&&window.MutationObserver){let t;new MutationObserver(()=>{clearTimeout(t);if(n.textContent)t=setTimeout(()=>{n.textContent=''},7000)}).observe(n,{childList:true,characterData:true,subtree:true})}})();window.addEventListener('hashchange',tab);tab();

/* ---- 账单 PDF：拖拽上传 → NAS 存档 → 读出金额（建议值）→ 用户确认后填入表格 ---- */
const fieldNames={electric:'电费',gas:'煤气',rates:'地税'},kindFields={genesis:['electric','gas'],rates:['rates']};
const escH=v=>String(v??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const monthRow=m=>{if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(m)||!data)return null;const [y,mm]=m.split('-').map(Number),rows=data.years[String(mm>=4?y+1:y)];return rows?rows.find(x=>x.month===m):null};
// 电费 = Genesis 账单电费 − 当月 EV charge（用户 2026-11-10 确认：EV charge 从电费账单里拆出来单列）
function electricAfterEv(bill,m){const row=monthRow(m),ev=row&&row.ev!==null&&row.ev!==''?Number(row.ev):null;if(bill==null||bill==='')return {value:'',note:''};if(ev===null||!Number.isFinite(ev))return {value:String(bill),note:'该月 EV charge 还没填：填好后，电费 = 账单电费 − EV charge'};return {value:(Math.round((Number(bill)-ev)*100)/100).toFixed(2),note:'电费 = 账单电费 $'+Number(bill).toFixed(2)+' − EV charge $'+ev.toFixed(2)}}
function showBill(kind,r){
  const box=g('billResult'),fields=kindFields[kind],month=r.month||'',ea=kind==='genesis'?electricAfterEv(r.suggest.electric,month):null;
  box.hidden=false;
  box.innerHTML=`<div class="bill-result"><p class="note">来源：${escH(r.saved)}</p>${r.note?`<p class="ov-warn">${escH(r.note)}</p>`:''}<p>以下是从账单里读出的<strong>建议值</strong>，请核对账单后确认；读不准的请直接改。</p><div class="fields"><label>月份 <input type="month" id="billMonth" value="${escH(month)}"></label>${fields.map(f=>`<label>${fieldNames[f]} (NZD) <input id="bill_${f}" inputmode="decimal" value="${escH(f==='electric'&&ea?ea.value:(r.suggest[f]??''))}" placeholder="不填则不改"></label>`).join('')}</div>${ea?`<p class="note" id="billEvNote">${escH(ea.note)}</p>`:''}${r.suggest.total?`<p class="note">账单总额：$${escH(r.suggest.total)}${r.suggest.credit?`（另有抵扣 $${escH(String(r.suggest.credit).replace('-',''))}，不计入电费和煤气）`:''}</p>`:''}<div class="actions"><button id="billApply" type="button">填入表格</button><button id="billCancel" class="secondary" type="button">取消</button></div>${r.lines.length?`<details class="inner"><summary>账单中读到的金额（${r.lines.length} 行）</summary><div class="scroll"><table><tbody>${r.lines.map(l=>`<tr><td>${escH(l.label)}</td><td class="money">${l.amounts.map(a=>'$'+escH(a)).join(' / ')}</td></tr>`).join('')}</tbody></table></div></details>`:''}</div>`;
  if(ea)g('billMonth').onchange=()=>{const x=electricAfterEv(r.suggest.electric,g('billMonth').value);g('bill_electric').value=x.value;g('billEvNote').textContent=x.note};
  g('billCancel').onclick=()=>{box.hidden=true;box.innerHTML=''};
  g('billApply').onclick=()=>{
    const m=g('billMonth').value;if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(m)){g('hoStatus').textContent='请先选择账单所属月份';return}
    const [y,mm]=m.split('-').map(Number),key=String(mm>=4?y+1:y),rows=data&&data.years[key];if(!rows){g('hoStatus').textContent='表格里没有 '+key+' 财年';return}
    const row=rows.find(x=>x.month===m);if(!row){g('hoStatus').textContent='找不到 '+m+' 这一行';return}
    let n=0;for(const f of fields){const v=g('bill_'+f).value.trim().replace(/,/g,'');if(v==='')continue;if(!/^\d+(\.\d{1,2})?$/.test(v)){g('hoStatus').textContent=fieldNames[f]+' 金额格式不对';return}row[f]=v;n++}
    if(!n){g('hoStatus').textContent='没有填写任何金额';return}
    g('hoYear').value=key;if(window.hoTabs)window.hoTabs();render();autoSave();box.hidden=true;box.innerHTML='';location.hash='#home-report'
  }
}
function dropMsg(zone,text){const el=zone.querySelector('.drop-msg');el.textContent=text;el.hidden=!text;g('hoStatus').textContent=text}
async function uploadBill(kind,file,zone,fromGmail){
  const drop=zone.querySelector('.drop'),old=drop.textContent;dropMsg(zone,'');
  if(!file){dropMsg(zone,fromGmail?'浏览器没有把文件交给网页：Gmail 里的附件不能直接拖进来。请先点附件上的下载按钮存到电脑，再把下载好的 PDF 拖到这里，或点击虚线框选择文件。':'没有收到文件，请点击虚线框选择 PDF，或从电脑的文件夹把 PDF 拖进来。');return}
  if(!/\.pdf$/i.test(file.name)){dropMsg(zone,'这不是 PDF 文件：'+file.name);return}
  drop.textContent='正在上传并读取…';
  try{const fd=new FormData();fd.append('kind',kind);fd.append('file',file);
    const r=await fetch('/api/home-office/upload',{method:'POST',headers:{'X-CSRF-Token':CSRF},body:fd}),v=await r.json();
    if(!r.ok)throw Error(v.error||'上传失败');showBill(kind,v);g('hoStatus').textContent=''}
  catch(e){dropMsg(zone,'上传失败：'+e.message)}finally{drop.textContent=old}
}
['dragover','drop'].forEach(ev=>window.addEventListener(ev,e=>{if(e.dataTransfer&&[...(e.dataTransfer.types||[])].some(t=>t==='Files'||t==='DownloadURL')){e.preventDefault();if(ev==='drop'&&!e.target.closest('.drop'))g('hoStatus').textContent='请把文件拖进虚线框里'}}));
document.querySelectorAll('.bill-zone[data-kind]').forEach(zone=>{
  const kind=zone.dataset.kind,drop=zone.querySelector('.drop'),input=zone.querySelector('input[type=file]');
  drop.onclick=()=>input.click();drop.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();input.click()}};
  input.onchange=()=>{uploadBill(kind,input.files[0],zone);input.value=''};
  ['dragenter','dragover'].forEach(ev=>drop.addEventListener(ev,e=>{e.preventDefault();drop.classList.add('over')}));
  ['dragleave','drop'].forEach(ev=>drop.addEventListener(ev,e=>{e.preventDefault();drop.classList.remove('over')}));
  drop.addEventListener('drop',e=>{const dt=e.dataTransfer,f=dt&&dt.files&&dt.files[0];uploadBill(kind,f,zone,!f&&dt&&[...(dt.types||[])].includes('DownloadURL'))});
});

async function readSource(kind,name){
  try{g('hoStatus').textContent='正在读取 '+name+'…';
    const r=await fetch('/api/home-office/bills/read',{method:'POST',headers:{'X-CSRF-Token':CSRF,'Content-Type':'application/json'},body:JSON.stringify({kind,name})}),v=await r.json();
    if(!r.ok)throw Error(v.error||'读取失败');showBill(kind,v);g('hoStatus').textContent=''}
  catch(e){g('hoStatus').textContent=e.message}
}
async function loadBillSources(){
  try{const r=await fetch('/api/home-office/bills',{cache:'no-store'}),v=await r.json();
    document.querySelectorAll('.bill-zone[data-kind]').forEach(zone=>{
      const kind=zone.dataset.kind,list=(v.files||{})[kind]||[],el=zone.querySelector('.bill-files');
      el.innerHTML=list.length?`<p class="note">NAS 账单文件夹里的文件（新的在前）：</p><ul class="file-list">${list.map(f=>`<li><span>${escH(f.name)} <em>${escH(f.modified)}</em></span><button class="secondary" type="button" data-name="${escH(f.name)}">读取</button></li>`).join('')}</ul>`:'<p class="note">NAS 账单文件夹里暂时没有这类账单</p>';
      el.querySelectorAll('button').forEach(b=>b.onclick=()=>readSource(kind,b.dataset.name))});
    document.querySelectorAll('[data-terms]').forEach(zone=>{
      const kind=zone.dataset.terms,list=(v.files||{})[kind]||[],el=zone.querySelector('.terms-files');
      el.innerHTML=list.length?`<p class="note">NAS 文件夹里的最新文件：</p><ul class="file-list">${list.slice(0,3).map(f=>`<li><span>${escH(f.name)} <em>${escH(f.modified)}</em></span><button class="secondary" type="button" data-name="${escH(f.name)}">读取条款</button></li>`).join('')}</ul>`:'<p class="note">NAS 文件夹里暂时没有文件</p>';
      el.querySelectorAll('button').forEach(b=>b.onclick=()=>readTermsSource(kind,b.dataset.name))})}
  catch(e){/* 账单文件夹不可用时仍可手动上传 */}
}
loadBillSources();

/* ---- 固定费用条款（保险、房贷）：保存条款，并按条款自动补入空白月份 ---- */
let terms=null;
const blank=v=>v===null||v===undefined||v==='';
const nzMonth=()=>{const p=Object.fromEntries(new Intl.DateTimeFormat('en-NZ',{timeZone:'Pacific/Auckland',year:'numeric',month:'2-digit'}).formatToParts(new Date()).map(x=>[x.type,x.value]));return p.year+'-'+p.month};
const nzToday=()=>{const p=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Pacific/Auckland',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date()).map(x=>[x.type,x.value]));return p.year+'-'+p.month+'-'+p.day};
// 某月内有几次定期还款（从最近一次还款日按固定间隔推算，向前向后都可以）
function countPayments(anchor,every,month){
  const day=s=>Date.UTC(+s.slice(0,4),+s.slice(5,7)-1,+(s.slice(8,10)||1))/86400000,a=day(anchor),first=day(month+'-01'),[y,m]=month.split('-').map(Number),last=Date.UTC(y,m,0)/86400000;
  let k=Math.ceil((first-a)/every),n=0;for(let d=a+k*every;d<=last;d+=every)n++;return n
}
function fillTermsForm(){
  if(!terms)return;const i=terms.insurance,m=terms.mortgage;
  g('tInsMonthly').value=i.monthly;g('tInsFrom').value=i.from;g('tInsRecheck').value=i.recheck||'';
  g('tMorA').value=m.partA;g('tMorB').value=m.partB;g('tMorAnchor').value=m.anchor;g('tMorFrom').value=m.from;g('tMorRecheckA').value=m.recheckA||'';g('tMorRecheckB').value=m.recheckB||'';
  const today=nzToday(),soon=(()=>{const d=new Date(today+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+30);return d.toISOString().slice(0,10)})();
  const state=d=>!d?'':(d<=today?'（已到期，请上传最新文件或手动更新）':(d<=soon?'（30 天内到期，请准备新条款）':''));
  g('tInsNote').textContent=(i.source||'')+(i.recheck?' · 下次复查：'+i.recheck+state(i.recheck):' · 未设置复查日');
  g('tMorNote').textContent=(m.source||'')+' · 主贷款固定至 '+(m.recheckA||'未设置')+state(m.recheckA)+'；另一部分固定至 '+(m.recheckB||'未设置')+state(m.recheckB);
  const late=d=>!!d&&d<=soon;g('tInsNote').classList.toggle('ov-warn',late(i.recheck));g('tMorNote').classList.toggle('ov-warn',late(m.recheckA)||late(m.recheckB))
}
function readTermsForm(){return {insurance:{monthly:g('tInsMonthly').value,from:g('tInsFrom').value,recheck:g('tInsRecheck').value,source:terms.insurance.source},mortgage:{partA:g('tMorA').value,partB:g('tMorB').value,anchor:g('tMorAnchor').value,everyDays:terms.mortgage.everyDays,from:g('tMorFrom').value,recheckA:g('tMorRecheckA').value,recheckB:g('tMorRecheckB').value,source:terms.mortgage.source}}}
async function loadTerms(){
  try{const r=await fetch('/api/home-office/terms',{cache:'no-store'}),v=await r.json();if(!r.ok)throw Error(v.error);terms=v;fillTermsForm()}
  catch(e){g('termsStatus').textContent='条款读取失败：'+e.message}
}
g('termsSave').onclick=async()=>{
  try{g('termsSave').disabled=true;const r=await fetch('/api/home-office/terms',{method:'POST',headers:{'X-CSRF-Token':CSRF,'Content-Type':'application/json'},body:JSON.stringify(readTermsForm())}),v=await r.json();if(!r.ok)throw Error(v.error||'保存失败');terms=v;fillTermsForm();g('termsStatus').textContent='条款已保存';applyTerms()}
  catch(e){g('termsStatus').textContent=e.message}finally{g('termsSave').disabled=false}
};
// 保险、房贷：只补“已结束的月份”里的空白格，已有数字一律不动；补入的内容要用户核对后点“保存本财年”
function applyTerms(){
  if(!terms||!data)return;const cur=nzMonth(),i=terms.insurance,m=terms.mortgage,total=Number(m.partA)+Number(m.partB);let n=0;
  for(const rows of Object.values(data.years))for(const r of rows){
    if(r.month>=cur)continue;
    if(i.monthly&&r.month>=i.from&&blank(r.insurance)){r.insurance=Number(i.monthly).toFixed(2);n++}
    if(total>0&&r.month>=m.from&&blank(r.mortgage)){const c=countPayments(m.anchor,Number(m.everyDays)||14,r.month);if(c>0){r.mortgage=(c*total).toFixed(2);n++}}
  }
  if(n){render();autoSave()}
}
window.applyTerms=applyTerms;
async function readTermsSource(kind,name){
  try{g('termsStatus').textContent='正在读取 '+name+'…';
    const r=await fetch('/api/home-office/terms/read',{method:'POST',headers:{'X-CSRF-Token':CSRF,'Content-Type':'application/json'},body:JSON.stringify({kind,name})}),v=await r.json();if(!r.ok)throw Error(v.error||'读取失败');
    const s=v.suggest||{};if(!Object.keys(s).length){g('termsStatus').textContent=v.note||'没有从这份文件里读到条款，请手动输入';return}
    if(kind==='insurance'){if(s.monthly)g('tInsMonthly').value=s.monthly;if(s.from)g('tInsFrom').value=s.from;if(s.source)terms.insurance.source=s.source}
    else{if(s.partA)g('tMorA').value=s.partA;if(s.anchor)g('tMorAnchor').value=s.anchor;if(s.everyDays)terms.mortgage.everyDays=s.everyDays;if(s.source)terms.mortgage.source=s.source}
    g('termsStatus').textContent='已从文件读出：'+(s.source||'')+'。请核对（房贷“另一部分”需自己填），再点“保存条款”'}
  catch(e){g('termsStatus').textContent=e.message}
}
const termsReady=loadTerms();

// 上传与填写：5 个横向分页（电费 / 地税 / 保险 / 房贷 / EV charge）
{
  const showPane=k=>{
    g('hiTabs').querySelectorAll('a').forEach(a=>a.setAttribute('aria-selected',String(a.dataset.p===k)));
    document.querySelectorAll('#hiBody .hi-pane').forEach(el=>el.hidden=el.dataset.pane!==k);
    g('hiTermsActions').hidden=!(k==='insurance'||k==='mortgage');if(k==='ev'&&window.evDraw)evLoad().then(window.evDraw);
    g('billResult').hidden=!(k==='genesis'||k==='rates')||!g('billResult').innerHTML;
  };
  g('hiTabs').querySelectorAll('a').forEach(a=>a.onclick=e=>{e.preventDefault();showPane(a.dataset.p)});
  let evYear='';
  let evInfo=null,evErr='';
  const evLoad=async()=>{try{const r=await fetch('/api/home-office/ev',{cache:'no-store'}),v=await r.json();if(!r.ok)throw Error(v.error);evInfo=v;evErr=''}catch(e){evErr='Home Assistant 电量读取失败：'+e.message}};
  const evKeys=()=>data?Object.keys(data.years).sort():[];
  const evDraw=()=>{
    if(!data)return;const ks=evKeys();if(!ks.includes(evYear)){const n=nzToday(),y=Number(n.slice(0,4)),m=Number(n.slice(5,7)),cur=String(m>=4?y+1:y);evYear=ks.includes(cur)?cur:ks[ks.length-1]}
    g('evTabs').innerHTML=ks.map(y=>`<a href="#" data-y="${y}" role="tab" aria-selected="${y===evYear}">${Number(y)-1}/${y.slice(-2)} 财年</a>`).join('');
    g('evTabs').querySelectorAll('a').forEach(a=>a.onclick=e=>{e.preventDefault();evYear=a.dataset.y;evDraw()});
    const rows=data.years[evYear];
    const rd=(evInfo&&evInfo.readings)||{},kwh=v=>Number(v).toFixed(1);
    g('evTable').innerHTML='<thead><tr><th>月份</th><th class="money">白天 kWh</th><th class="money">夜间 kWh</th><th class="money">建议金额</th><th class="money">EV charge (NZD)</th></tr></thead><tbody>'+rows.map((r,i)=>[r,i]).reverse().map(([r,i])=>{
      const h=rd[r.month],saved=r.ev??'',fill=saved===''&&h&&h.final;
      return `<tr><td>${r.month}</td><td class="money">${h?kwh(h.dayKwh):''}</td><td class="money">${h?kwh(h.nightKwh):''}</td><td class="money">${h?h.amount+(h.final?'':'（本月至今）'):''}</td><td class="money"><input inputmode="decimal" data-i="${i}" value="${fill?h.amount:saved}" aria-label="${r.month} EV charge"></td></tr>`}).join('')+'</tbody>';
    const pending=rows.filter(r=>(r.ev??'')===''&&rd[r.month]&&rd[r.month].final).map(r=>r.month);
    if(evInfo){g('evRateDay').value=evInfo.rates.day;g('evRateNight').value=evInfo.rates.night}
    g('evNote').textContent=evErr||(pending.length?pending.join('、')+' 已按 Home Assistant 电量填好建议金额，核对后点“填入表格”':'')
  };
  window.evDraw=evDraw;
  g('evRateSave').onclick=async()=>{
    try{const r=await fetch('/api/home-office/ev/rates',{method:'POST',headers:{'X-CSRF-Token':CSRF,'Content-Type':'application/json'},body:JSON.stringify({day:g('evRateDay').value.trim(),night:g('evRateNight').value.trim()})}),v=await r.json();if(!r.ok)throw Error(v.error||'保存失败');evInfo=v;evErr='';evDraw();g('evNote').textContent='单价已保存，建议金额已重算'}
    catch(e){g('evNote').textContent=e.message}
  };
  g('evApply').onclick=()=>{
    const rows=data&&data.years[evYear];if(!rows)return;let n=0;const upd=[];
    for(const inp of g('evTable').querySelectorAll('input')){const v=inp.value.trim().replace(/,/g,'');if(v==='')continue;if(!/^\d+(\.\d{1,2})?$/.test(v)){g('evNote').textContent=rows[inp.dataset.i].month+' 金额格式不对';return}upd.push([rows[inp.dataset.i],v])}
    for(const [r,v] of upd)if(String(r.ev??'')!==v){r.ev=v;n++}
    g('hoYear').value=evYear;if(window.hoTabs)window.hoTabs();render();
    if(!n){g('evNote').textContent='没有改动';return}
    autoSave();location.hash='#home-report'
  };
  window.hiShow=showPane;
}
})();
