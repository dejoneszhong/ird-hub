const $=id=>document.getElementById(id), keys=['milk_profit','milk_cost','goods','deduction','freight'], labels=['奶粉利润','奶粉成本','麦子商品收入','钱芳扣减','代理运费'],FREIGHT_FROM='2026-12';  // 该月起运费按订单实收、无钱芳扣减
let state={},last=null,busy=false;
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const cash=v=>v==null?'待补充':'$'+v;
function notice(t){$('notice').textContent=t}
async function api(path,body,form){const opts=body!==undefined?{method:'POST',headers:{'X-CSRF-Token':CSRF,...(!form?{'Content-Type':'application/json'}:{})},body:form?body:JSON.stringify(body)}:{};let r=await fetch(path,opts),v=await r.json();if(!r.ok)throw Error(v.error||'请求失败');return v}
async function action(fn){try{notice('');await fn()}catch(e){notice(e.message)}}
// 期间选项由 setPeriod() 按当前申报期动态加入，不写死年份。
function selection(){let first=$('start').value,n=Number($('count').value),[y,m]=first.split('-').map(Number);if(n===2&&m%2!==0)throw Error('双月周期从 2、4、6、8、10、12 月开始');return Array.from({length:n},(_,i)=>`${y+Math.floor((m+i-1)/12)}-${String((m+i-1)%12+1).padStart(2,'0')}`)}
function sheets(result){let selected=selection();$('worksheets').innerHTML=selected.map(month=>{const nw=month>=FREIGHT_FROM;let row=result?.months.find(m=>m.month===month);return `<article class="worksheet" data-month="${month}"><h3>${month}</h3><div class="scroll"><table><thead><tr><th>基础数据</th><th class="money">金额</th><th>来源</th></tr></thead><tbody>${keys.map((k,i)=>{if(nw&&k==='deduction')return '';let v=row?.values[k];return `<tr><td class="row-name">${nw&&k==='freight'?'运费':labels[i]}</td><td class="money active">${cash(v?.value)}</td><td>${v?.value!=null?'自动':'待补充'}</td></tr>`}).join('')}</tbody></table></div>${row?`<div class="totals"><span>奶粉总收入<strong>${cash(row.totals.milk)}</strong></span><span>保健品相关收入<strong>${cash(row.totals.health)}</strong></span></div>${row.errors.length?`<div class="errors">${row.errors.map(esc).join('<br>')}</div>`:''}<details><summary>订单与付款依据</summary><p>${nw?'运费为订单上客户实付金额。':'钱芳单按计费重量 ×（上家价 − 钱芳价）扣减，拆成多张运单也只算一次。'}</p><div class="scroll"><table><thead><tr><th>订单号 / 客户 / 运单</th><th>商品货值</th><th>实际 / 计费 kg</th><th>运费判断</th><th>${nw?'运费':'扣减'}</th></tr></thead><tbody>${(row.details.shop?.orders||[]).map(o=>`<tr><td>${esc(o.orderNo)} · ${esc(o.name)} · ${(o.shipments||[]).map(w=>esc(w.trackingNo||'未记录')).join(' / ')}</td><td>${cash(o.subtotal)}</td><td>${esc(o.actualWeight??'—')} / ${esc(o.billableWeight??'—')}</td><td>${esc(o.excluded||o.rateDecision)}</td><td>${cash(nw?o.shippingFee:o.deduction)}</td></tr>`).join('')}</tbody></table></div>${row.details.freight?`<p>E2 付款明细：仅所选类型且科目 code 220 纳入；code 210 商品采购排除。</p><div class="scroll"><table><thead><tr><th>付款日期</th><th>类型</th><th>付款金额</th><th>科目</th><th>单据</th></tr></thead><tbody>${row.details.freight.candidates.map(p=>`<tr><td>${esc(p.date)}</td><td>${esc(p.type)}</td><td>${cash(p.amount)}</td><td>${esc((p.accountCodes||[]).join(" / "))}</td><td>${esc(p.document)}</td></tr>`).join('')}</tbody></table></div>`:''}</details>`:''}</article>`}).join('');
}
function dirty(text){$('status').textContent=text}
function accountantTable(result){const names=['January','February','March','April','May','June','July','August','September','October','November','December'];return result.accountantTable||[['月份','Sales-Milk Powder','Sales-Overseas'],...result.months.map(m=>{let [y,mo]=m.month.split('-');return [names[Number(mo)-1]+'-'+y.slice(-2),m.totals.milk??'待补充',m.totals.health??'待补充']})]}
function show(result){last=result;let table=accountantTable(result);$('accountantTable').innerHTML=table.map((row,i)=>'<tr>'+row.map(v=>`<${i?'td':'th'}>${esc(v)}</${i?'td':'th'}>`).join('')+'</tr>').join('');$('tableText').value=accountantText(result);$('copyTable').disabled=false;sheets(result);$('result').value=result.text;$('calculatedAt').textContent='计算于 '+new Date(result.at).toLocaleString('zh-CN',{timeZone:'Pacific/Auckland'})+'（新西兰）';$('status').textContent=result.complete?'已生成完整汇总':'已生成草稿，部分金额待补充'}
$('start').onchange=$('count').onchange=()=>action(async()=>{sheets(null);dirty('期间已改变，请重新计算')});
async function runCalc(){selection();$('status').textContent='正在重新读取来源，请稍候…';let result=await api('/api/calculate',{start:$('start').value,count:Number($('count').value)});state=await api('/api/state');show(result);autosave();return result}
function accountantText(result){return ['本轮GST return',...accountantTable(result).slice(1).flatMap(row=>['',row[0],'Sales-Milk Powder: '+(row[1]==='待补充'?row[1]:'NZD '+row[1]),'Sales-Overseas: '+(row[2]==='待补充'?row[2]:'NZD '+row[2])]),...(result.complete?[]:['','数据未完整，待补充项须核对后再提交。'])].join('\n')}
function selectText(target){target.focus();target.select();target.setSelectionRange(0,target.value.length);notice('文本已选中，请按 ⌘C（Windows 用 Ctrl+C）复制。')}
$('copyTable').onclick=()=>{if(last)selectText($('tableText'))};
function copyFallback(target){target.focus();target.select();target.setSelectionRange(0,target.value.length);let ok=false;try{ok=document.execCommand('copy')}catch{}return ok}
// 先用系统剪贴板接口；不行再用旧办法；都不行就把文字显示出来让人手动复制
async function copyText(text){
  try{await navigator.clipboard.writeText(text);return true}catch{}
  const target=$('tableText');target.value=text;return copyFallback(target);
}
// 进度弹窗：列出这次实际做的步骤，转圈/打勾/标红；不能中途关闭，做完点“完成”
function flow(labels){
  const box=document.createElement('div');box.className='flow-dialog';box.setAttribute('role','dialog');box.setAttribute('aria-modal','true');
  box.innerHTML='<div class="flow-box"><ul class="flow-steps"></ul><div class="flow-msg"></div><button type="button" class="flow-done" hidden>完成</button></div>';
  document.body.appendChild(box);const ul=box.querySelector('ul'),msg=box.querySelector('.flow-msg');
  const items=labels.map(t=>{const li=document.createElement('li');li.innerHTML='<span class="flow-mark"></span>'+esc(t);li.dataset.state='wait';ul.appendChild(li);return li});
  const mark=(i,state)=>{items[i].dataset.state=state;items[i].querySelector('.flow-mark').textContent={busy:'',done:'✓',fail:'✕',wait:'·'}[state]};
  mark(0,'busy');items.slice(1).forEach((_,k)=>mark(k+1,'wait'));
  return {mark,say(lines,bad){msg.innerHTML=lines.map(l=>`<p${bad?' class="flow-bad"':''}>${esc(l)}</p>`).join('')+msg.innerHTML},
    end(){const b=box.querySelector('.flow-done');b.hidden=false;b.onclick=()=>box.remove();b.focus()}};
}
// 复制文本：先复制最近一次计算的结果，再把它填进 NAS 年度原表（只填原表里还是空的明细格）
$('copy').onclick=()=>action(async()=>{
  if(!last){notice('还没有计算结果，请先点页面右下角橙色的“计算”。');return}
  const target=$('tableText');target.value=accountantText(last);
  const f=flow(['复制文本','填入年度表']);
  if(await copyText(target.value)){target.classList.add('sr-only');f.mark(0,'done')}
  else{f.mark(0,'fail');f.say(['浏览器没有允许复制，文字已显示出来，请手动复制。'],true);target.classList.remove('sr-only');target.removeAttribute('tabindex');target.rows=target.value.split('\n').length;selectText(target)}
  f.mark(1,'busy');
  try{
    const r=await api('/api/annual/fill',{id:last.id});f.mark(1,'done');
    const lines=[];
    if(r.filled.length)lines.push('已填入：'+r.filled.join('、'));
    if(r.same.length)lines.push('已有且一致：'+r.same.join('、'));
    f.say(lines.length?lines:['没有需要填的月份']);
    if(r.skipped.length)f.say(r.skipped.map(x=>x.month+' 没有填：'+x.reason),true);
  }catch(e){f.mark(1,'fail');f.say(['没有填入年度表：'+e.message],true)}
  f.end();
});
// 计算：重新读取各来源并算出本期（每次点击都重新读取，不用旧值）
$('calc').onclick=()=>action(async()=>{
  if(busy)return;busy=true;$('calc').disabled=true;$('copy').disabled=true;
  try{await runCalc();notice('已重新读取并计算；要发给会计的文字，请点上面的“复制文本”。')}
  finally{busy=false;$('calc').disabled=false;$('copy').disabled=false}
});
$('saveTypes').onclick=()=>action(async()=>{let types=[...document.querySelectorAll('#types input:checked')].map(i=>i.value);await api('/api/xero/freight-types',{types});dirty('交易类型已确认，请重新计算');await loadState()});
async function loadState(){state=await api('/api/state');document.querySelector('#xeroDetails a.button').textContent=state.xero.invoiceWrite?'重新授权':'授权开票权限';$('xeroStatus').textContent=state.xero.authorized?`已授权 · ${state.xero.tenant||'工资公司'}${state.xero.invoiceWrite?' · 开票权限已授权':' · 开票权限未授权'}`:(state.xero.error||'等待授权 Accounting 只读权限');document.querySelectorAll('#types input').forEach(i=>i.checked=state.xero.types.includes(i.value))}
function setPeriod(start){if(![...$('start').options].some(o=>o.value===start))$('start').add(new Option(start,start));$('start').value=start;$('count').value='2';const[y,m]=start.split('-').map(Number),e=m===12?`${y+1}-01`:`${y}-${String(m+1).padStart(2,'0')}`;$('gstPeriod').textContent=start.replace('-','/')+' – '+e.replace('-','/')}
function currentPeriod(){const p=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Pacific/Auckland',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date()).map(x=>[x.type,x.value]));const d=new Date(Date.UTC(+p.year,+p.month-1,+p.day));d.setUTCDate(d.getUTCDate()-28);let y=d.getUTCFullYear(),m=d.getUTCMonth()+1;if(m%2===1){m-=1;if(m<1){m=12;y-=1}}return `${y}-${String(m).padStart(2,'0')}`}
action(async()=>{await loadState();const start=currentPeriod();setPeriod(start);if(state.last&&state.last.months.length===2&&state.last.months[0].month===start){show(state.last);dirty('显示上次计算记录；请重新计算以使用当前数据')}else sheets(null)});

function nzMonthKey(){const p=new Intl.DateTimeFormat('en-NZ',{timeZone:'Pacific/Auckland',year:'numeric',month:'2-digit'}).formatToParts(new Date());return p.find(x=>x.type==='year').value+'-'+p.find(x=>x.type==='month').value}
async function loadHistory(){let h=await api('/api/history');const now=nzMonthKey(),curStart=Number(now.slice(0,4))-(Number(now.slice(5))<4?1:0);const years=[...new Set([curStart,...Object.values(h.rows).map(r=>r.financialYear)])].sort((a,b)=>b-a);let sel=0;
 function render(){const y=years[sel],all=[...Array(9)].map((_,i)=>`${y}-${String(i+4).padStart(2,'0')}`).concat([...Array(3)].map((_,i)=>`${y+1}-${String(i+1).padStart(2,'0')}`)),current=`${y}-04`<=now&&now<=`${y+1}-03`,months=(current?all.filter(m=>m<=now):all).reverse();let milk=0,health=0,filled=0;
  const names=['January','February','March','April','May','June','July','August','September','October','November','December'];
  const rows=months.map(m=>{const r=h.rows[m]||{},[yy,mm]=m.split('-');if(r.milk!=null)milk+=Number(r.milk);if(r.health!=null)health+=Number(r.health);if(r.milk!=null||r.health!=null)filled++;return `<tr><td>${names[Number(mm)-1]}-${yy.slice(-2)}</td><td class="money">${cash(r.milk)}</td><td class="money">${cash(r.health)}</td></tr>`}).join('');
  const money=v=>'$'+v.toLocaleString('en-NZ',{minimumFractionDigits:2,maximumFractionDigits:2});
  $('yearReports').innerHTML=`<nav class="subtabs" role="tablist" aria-label="财年">${years.map((v,i)=>`<a href="#" data-i="${i}" role="tab" aria-selected="${i===sel}">${v}/${String(v+1).slice(-2)} 财年</a>`).join('')}</nav><div class="scroll"><table class="grid"><thead><tr><th>月份</th><th class="money">Sales-Milk Powder</th><th class="money">Sales-Overseas</th></tr></thead><tbody>${rows}</tbody><tfoot><tr><td>合计（已录入 ${filled} 个月）</td><td class="money">${money(milk)}</td><td class="money">${money(health)}</td></tr></tfoot></table></div><p class="note" id="autosaveNote"></p>`;
  if(window.__autosave)$('autosaveNote').textContent=window.__autosave;
  document.querySelectorAll('#yearReports .subtabs a').forEach(a=>a.onclick=e=>{e.preventDefault();sel=Number(a.dataset.i);render()})}
 render();autosave()}
async function autosave(){try{const r=await api('/api/export/autosave',{});const t=r.dir?`年度 Excel 已自动保存到 ${r.dir}：`+r.files.map(f=>f.name+'（'+f.status+'）').join('；'):'年度 Excel 自动保存未启用';window.__autosave=t;const n=$('autosaveNote');if(n)n.textContent=t}catch(e){window.__autosave='年度 Excel 自动保存失败：'+e.message;const n=$('autosaveNote');if(n)n.textContent=window.__autosave}}
action(loadHistory);

