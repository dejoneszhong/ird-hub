(()=>{
const g=id=>document.getElementById(id);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=n=>n.toLocaleString('en-NZ',{minimumFractionDigits:2,maximumFractionDigits:2});
const nzToday=()=>{const p=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Pacific/Auckland',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date()).map(x=>[x.type,x.value]));return p.year+'-'+p.month+'-'+p.day};
const addDays=(d,n)=>{const x=new Date(d+'T00:00:00Z');x.setUTCDate(x.getUTCDate()+n);return x.toISOString().slice(0,10)};
const r2=v=>Math.round((v+Number.EPSILON)*100)/100;
let state=null,cur='',lines=[],busy=false,seq=0,editing='',editNo='',ready=null;
const contact=()=>state&&state.contacts.find(c=>c.id===cur)||null;
const typed=()=>g('invSearch').value.replace(/\s+/g,' ').trim();
const exact=()=>state&&state.contacts.find(c=>c.name.toLowerCase()===typed().toLowerCase())||null;
const blank=()=>({description:'',code:(contact()&&contact().codes[0])||'',quantity:'1',unitAmount:'',discount:'',gst:true});
const status=t=>{const e=g('invStatus');e.textContent=t;e.classList.remove('inv-bad')};
// 开票前的校验提示：红色醒目显示并滚到可见处（原先只是按钮旁边的灰色小字，容易看漏）
const warn=t=>{status(t);const e=g('invStatus');e.classList.add('inv-bad');e.scrollIntoView({block:'center',behavior:'smooth'})};
const taxSel=g('invTax');   // 整张发票含税/不含税：显示在明细表“税率”标题后面
const mode=()=>taxSel.value;

async function api(url,body){
  const r=await fetch(url,body===undefined?{}:{method:'POST',headers:{'X-CSRF-Token':CSRF,'Content-Type':'application/json'},body:JSON.stringify(body)});
  const v=await r.json();if(!r.ok)throw Error(v.error||'操作失败');return v;
}
async function reload(){state=await api('/api/invoice');renderAll()}

/* ---------- 金额：和服务端、Xero 同一套规则 ---------- */
function calc(l){
  const q=invExpr(l.quantity),p=invExpr(l.unitAmount),d=invExpr(l.discount);
  const base=Number.isFinite(q)&&Number.isFinite(p)&&Number.isFinite(d)?q*p*(100-d)/100:0;
  if(mode()==='NoTax'||!l.gst){const net=r2(base);return {net,tax:0,gross:net}}
  if(mode()==='Inclusive'){const gross=r2(base),tax=r2(gross*15/115);return {net:r2(gross-tax),tax,gross}}
  const net=r2(base),tax=r2(net*0.15);return {net,tax,gross:r2(net+tax)};
}
function totals(){
  let net=0,tax=0,gross=0;for(const l of lines){const a=calc(l);net+=a.net;tax+=a.tax;gross+=a.gross}
  const m=mode();
  g('invTotals').innerHTML=m==='Inclusive'?`<dt>小计</dt><dd>${money(gross)}</dd><dt>含 GST</dt><dd>${money(tax)}</dd>`
    :m==='Exclusive'?`<dt>小计</dt><dd>${money(net)}</dd><dt>GST 15%</dt><dd>${money(tax)}</dd>`
    :`<dt>小计</dt><dd>${money(net)}</dd>`;
  g('invTotals').innerHTML+=`<dt class="tot">合计</dt><dd class="tot">${money(gross)}</dd>`;
  return {net,tax,gross};
}

/* ---------- 联系人：直接填；模糊搜索选已有的；没有的保存为新联系人 ---------- */
let matches=[],active=-1;
function search(q){
  const tokens=q.toLowerCase().split(/\s+/).filter(Boolean);
  const hit=(state?state.contacts:[]).filter(c=>{const hay=(c.name+' '+c.email).toLowerCase();return tokens.every(t=>hay.includes(t))});
  const first=tokens[0]||'';
  return hit.sort((a,b)=>Number(b.name.toLowerCase().startsWith(first))-Number(a.name.toLowerCase().startsWith(first))||a.name.localeCompare(b.name)).slice(0,50);
}
function openList(){
  matches=search(g('invSearch').value);active=matches.length?0:-1;
  g('invList').innerHTML=matches.length?matches.map((m,i)=>`<li role="option" id="invOpt${i}" data-i="${i}" aria-selected="${i===active}"><span>${esc(m.name)}</span><small>${esc(m.email)}</small></li>`).join(''):`<li class="none" role="option" aria-disabled="true">${typed()?'系统里没有这个联系人，开票时会保存为新联系人':'还没有联系人，直接输入名称即可'}</li>`;
  g('invList').hidden=false;g('invSearch').setAttribute('aria-expanded','true');
  g('invList').querySelectorAll('li[data-i]').forEach(li=>li.onmousedown=e=>{e.preventDefault();pick(matches[Number(li.dataset.i)].id)});
}
function closeList(){g('invList').hidden=true;g('invSearch').setAttribute('aria-expanded','false')}
function mark(i){
  active=i;g('invList').querySelectorAll('li[data-i]').forEach(li=>li.setAttribute('aria-selected',String(Number(li.dataset.i)===i)));
  const el=g('invOpt'+i);if(el){el.scrollIntoView({block:'nearest'});g('invSearch').setAttribute('aria-activedescendant','invOpt'+i)}
}
g('invSearch').oninput=()=>{
  const c=contact();
  if(c&&typed().toLowerCase()!==c.name.toLowerCase()){cur='';g('invEmail').value='';g('invNumNote').textContent='';renderChips()}  // 改了名字 = 另一个付款人
  openList();
};
g('invSearch').onfocus=()=>{if(state)openList()};
g('invSearch').onblur=()=>{closeList();const e=exact();if(!cur&&e)pick(e.id)};
g('invSearch').onkeydown=e=>{
  if(g('invList').hidden&&['ArrowDown','ArrowUp'].includes(e.key)){openList();return}
  if(e.key==='ArrowDown'&&matches.length){e.preventDefault();mark((active+1)%matches.length)}
  else if(e.key==='ArrowUp'&&matches.length){e.preventDefault();mark((active-1+matches.length)%matches.length)}
  else if(e.key==='Enter'&&active>=0&&!g('invList').hidden){e.preventDefault();pick(matches[active].id)}
  else if(e.key==='Escape'){closeList()}
};

function renderChips(){
  const c=contact()||exact();
  g('invChipHint').hidden=!(c&&c.templates.length);
  g('invChips').innerHTML=c&&c.templates.length?c.templates.map((t,i)=>`<span class="chip"><button class="chipb" type="button" data-i="${i}" style="all:unset;cursor:pointer">${esc(t.description)}${t.unitAmount?' · $'+esc(t.unitAmount):''}${t.code?' · '+esc(t.code):''}</button><button class="x" type="button" data-del="${i}" aria-label="删除 ${esc(t.description)}">×</button></span>`).join(''):(c?'<span class="note">还没有这个联系人之前开过的内容；开过一张后会自动记住每一行。</span>':'');
  g('invChips').querySelectorAll('.chipb').forEach(b=>{b.tabIndex=0;b.onclick=()=>{const t=c.templates[Number(b.dataset.i)];addLine({description:t.description,code:t.code,quantity:t.quantity||'1',unitAmount:t.unitAmount,discount:'',gst:true})}});
  g('invChips').querySelectorAll('[data-del]').forEach(b=>b.onclick=async()=>{
    try{const templates=c.templates.filter((_,i)=>i!==Number(b.dataset.del));await api('/api/invoice/contact',{id:c.id,name:c.name,email:c.email,lastInvoice:c.lastInvoice,templates});const i=state.contacts.findIndex(x=>x.id===c.id);state=await api('/api/invoice');renderChips();status('已删除这条内容')}catch(e){status(e.message)}
  });
}

/* ---------- 明细表（Xero 新建发票的列：内容、数量、单价、折扣、科目、税率、税额、金额） ---------- */
function flagNum(inp){
  if(!['quantity','unitAmount','discount'].includes(inp.dataset.k))return;
  const v=invExpr(inp.value),bad=!Number.isFinite(v);
  const ev=inp.parentElement.querySelector('.ev');if(ev)ev.textContent=!bad&&/[-+*/()]/.test(inp.value.replace(/^-/,''))?'= '+money(v):'';
  inp.setAttribute('aria-invalid',String(bad));inp.title=bad?'这里只能填数字或算式，例如 88.86+61.04':(/[-+*/()]/.test(inp.value.replace(/^-/,''))?'= '+money(v):'');
}
function grow(t){t.style.height='auto';t.style.height=Math.max(36,t.scrollHeight+1)+'px'}   // 内容框随行数增高（+1 是下边线）
// 页面隐藏时量不到高度（从“继续编辑”进来就是这种情况），所以表格一显示出来或宽度变化时重新撑高一次
if(window.ResizeObserver){let w=-1;new ResizeObserver(es=>{const n=Math.round(es[0].contentRect.width);if(n&&n!==w){w=n;g('invLines').querySelectorAll('textarea.d').forEach(grow)}else if(!n)w=-1}).observe(g('invLines'))}
function renderLines(){
  const inc=mode()==='Inclusive',nt=mode()==='NoTax';
  const rows=lines.map((l,i)=>{const a=calc(l);return `<tr data-i="${i}"><td><textarea class="d" data-k="description" rows="1" aria-label="内容 ${i+1}">${esc(l.description)}</textarea></td><td><input class="n" data-k="quantity" inputmode="decimal" value="${esc(l.quantity)}" aria-label="数量 ${i+1}"></td><td><input class="p" data-k="unitAmount" inputmode="decimal" value="${esc(l.unitAmount)}" aria-label="单价 ${i+1}"></td><td><input class="z" data-k="discount" inputmode="decimal" value="${esc(l.discount)}" placeholder="0" aria-label="折扣 ${i+1}"></td><td><input class="c" data-k="code" list="invCodes" value="${esc(l.code)}" aria-label="科目 code ${i+1}"></td><td><div class="tax-cell"><select class="g" data-k="gst" ${nt?'disabled':''} aria-label="税率 ${i+1}"><option value="1"${l.gst&&!nt?' selected':''}>15% GST</option><option value="0"${!l.gst||nt?' selected':''}>无 GST</option></select><select class="m" data-mode aria-label="金额是否含税（整张发票统一）" title="金额是否含税，整张发票统一">${[['Inclusive','Include'],['Exclusive','Exclude'],['NoTax','No Tax']].map(([v,t])=>`<option value="${v}"${mode()===v?' selected':''}>${t}</option>`).join('')}</select></div></td><td class="money" data-tax>${money(a.tax)}</td><td class="money" data-amt>${money(inc?a.gross:a.net)}</td><td><button class="x" type="button" data-rm="${i}" aria-label="删除第 ${i+1} 行" style="all:unset;cursor:pointer;padding:6px 10px">×</button></td></tr>`}).join('');
  g('invLines').innerHTML='<colgroup><col><col style="width:92px"><col style="width:132px"><col style="width:92px"><col style="width:112px"><col style="width:230px"><col style="width:104px"><col style="width:124px"><col style="width:48px"></colgroup><thead><tr><th>内容</th><th>数量</th><th>单价</th><th>折扣 %</th><th>科目</th><th>税率</th><th class="money">税额</th><th class="money">金额</th><th></th></tr></thead><tbody>'+rows+'</tbody>';
  // 含税方式整张发票统一：任意一行改了，全部跟着变
  g('invLines').querySelectorAll('select[data-mode]').forEach(m=>m.onchange=()=>{taxSel.value=m.value;renderLines()});
  g('invLines').querySelectorAll('tbody input,tbody select:not([data-mode]),tbody textarea').forEach(inp=>{const tr=inp.closest('tr'),i=Number(tr.dataset.i);const h=()=>{lines[i][inp.dataset.k]=inp.dataset.k==='gst'?inp.value==='1':inp.value;if(inp.tagName==='TEXTAREA')grow(inp);flagNum(inp);const a=calc(lines[i]);tr.querySelector('[data-tax]').textContent=money(a.tax);tr.querySelector('[data-amt]').textContent=money(inc?a.gross:a.net);totals()};inp.oninput=h;inp.onchange=h;
    // 数量/单价/折扣可以填算式（如 88.86+61.04）：按回车或离开这一格，就换成算出来的结果
    if(inp.matches('input.n,input.p,input.z')){const solve=()=>{const raw=inp.value.trim();if(!/[-+*/()]/.test(raw.replace(/^-/,'')))return;const v=invExpr(raw);if(!Number.isFinite(v))return;inp.value=String(Number(v.toFixed(4)));h()};
      inp.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();solve()}};inp.onblur=solve}});
  g('invLines').querySelectorAll('input.n,input.p,input.z').forEach(flagNum);
  g('invLines').querySelectorAll('textarea.d').forEach(grow);
  g('invLines').querySelectorAll('[data-rm]').forEach(b=>b.onclick=()=>{lines.splice(Number(b.dataset.rm),1);if(!lines.length)lines.push(blank());renderLines()});
  totals();
}
function addLine(l){
  // 末尾是空白行（先点了“加一行”或表单初始的空行）就直接填进去，不再在中间留一行空的
  const last=lines[lines.length-1];
  if(last&&!last.description&&!last.unitAmount)lines[lines.length-1]=l;else lines.push(l);renderLines();
}
function setDue(days){const d=g('invDate').value||nzToday();g('invDue').value=addDays(d,days)}
taxSel.onchange=renderLines;
g('invAddLine').onclick=()=>{lines.push(blank());renderLines()};
document.querySelectorAll('[data-due]').forEach(b=>b.onclick=()=>setDue(Number(b.dataset.due)));

function resetForm(){
  mf=null;g('mfOut').hidden=true;
  editing='';editNo='';renderEditUi();cur='';g('invSearch').value='';g('invEmail').value='';g('invRef').value='';spClear('invSchedule');g('invDate').value=nzToday();setDue(14);
  g('invNumber').value=state&&state.nextOrg||'';g('invNumNote').textContent='';g('invCodes').innerHTML='';
  lines=[blank()];renderChips();renderLines();
}
/* ---------- 发票页下方：只列本地保存的草稿（开票成功的不在这里，去“历史发票”看） ---------- */
function renderDrafts(){}   // 草稿列表已移到“开票”列表页的“本地保存”
async function refreshDrafts(){try{state.drafts=(await api('/api/invoice')).drafts||[];renderDrafts()}catch(e){}}
function renderAll(){
  renderDrafts();terms=state.terms||[];closeTerms();g('invXeroNote').textContent=state.xero.note;g('invIssue').disabled=!state.xero.draft;
}

/* ---------- 选联系人：带出邮箱，再从 Xero 续号和带回之前开过的内容 ---------- */
async function pick(id){
  const c0=state.contacts.find(c=>c.id===id);if(!c0)return;
  cur=id;closeList();g('invSearch').value=c0.name;g('invEmail').value=c0.email;
  g('invCodes').innerHTML=c0.codes.map(x=>`<option value="${esc(x)}">`).join('');
  if(lines.length===1&&!lines[0].description&&!lines[0].unitAmount){lines=[blank()];renderLines()}
  renderChips();status('');g('invNumNote').textContent='正在从 Xero 读取发票号和之前开过的内容…';
  const my=++seq;
  try{
    const r=await api('/api/invoice/xero/lookup',{contactId:id});if(my!==seq||cur!==id)return;
    const i=state.contacts.findIndex(c=>c.id===id);if(i>=0&&r.contact)state.contacts[i]=r.contact;
    if(r.next)g('invNumber').value=r.next;
    g('invCodes').innerHTML=(r.contact?r.contact.codes:[]).map(x=>`<option value="${esc(x)}">`).join('');
    if(lines.length===1&&!lines[0].description&&!lines[0].unitAmount){lines=[blank()];renderLines()}
    renderChips();
    g('invNumNote').textContent=(r.next?'发票号已按 Xero 续号':'')+(r.last?(r.next?'；':'')+'这个联系人最近一张是 '+r.last:'')||r.note||'';
  }catch(e){if(my===seq&&cur===id)g('invNumNote').textContent='没能连上 Xero，发票号用本地记录：'+e.message}
}

/* ---------- 关联词：主菜单点选；二级、三级是可多选的下拉框，选中的词连成一条开票内容 ---------- */
let terms=[],tmain='',sel2=[],sel3=[],openLv=0,lastIdx=-1,pickDate='';
const wordOf=n=>n.description||n.name;
const byId=(list,id)=>list.find(x=>x.id===id);
function chosen(){
  const main=byId(terms,tmain);if(!main)return null;
  const l2=main.children.filter(x=>sel2.includes(x.id));
  const l3=l2.flatMap(x=>x.children).filter(x=>sel3.includes(x.id));
  return {main,l2,l3};
}
function options3(){const main=byId(terms,tmain);return main?main.children.filter(x=>sel2.includes(x.id)).flatMap(x=>x.children.map(c=>({...c,parent:x.name}))):[]}
const isPick=n=>n.suffix==='pickweek'||n.suffix==='pickdate'||n.suffix==='pickday';
const MON=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const fmtDay=d=>String(Number(d.slice(8,10)))+' '+MON[Number(d.slice(5,7))-1];   // 3 Nov
let pickDates={};
const fmtDate=d=>d.slice(8,10)+'/'+d.slice(5,7)+'/'+d.slice(0,4);
// 内容后面自动加的部分：上周周号 / 所选日期的周号 / 所选日期（日/月/年）
function suffixText(nodes){
  const has=k=>nodes.some(n=>n.suffix===k),parts=[];
  if(has('pickweek')&&pickDate)parts.push(String(invWeek(pickDate)));else if(has('lastweek'))parts.push(String(invWeek(addDays(nzToday(),-7))));
  if(has('pickdate')&&pickDate)parts.push(fmtDate(pickDate));
  if(has('pickday')&&pickDate)parts.push(fmtDay(pickDate));
  return parts.join(' ');
}
function ensureDate(nodes){if(nodes.some(isPick)&&!pickDate)pickDate=nodes.some(n=>n.suffix==='pickweek')?addDays(nzToday(),-7):nzToday()}
// “每项一行”：标题一行，选中的二级（有选中三级的用三级）各占一行；数量 = 选了几项
function itemsOf(c){
  const out=[];
  for(const x of c.l2){
    const kids=x.children.filter(k=>sel3.includes(k.id));
    if(kids.length)kids.forEach(k=>out.push({...k,text:wordOf(x)+' '+wordOf(k)}));else out.push({...x,text:wordOf(x)});
  }
  return out;
}
function itemDate(it){return pickDates[it.id]||(it.suffix==='pickweek'?addDays(nzToday(),-7):nzToday())}
function itemText(it){
  const d=itemDate(it),base=it.text;
  if(it.suffix==='pickday')return fmtDay(d)+' - '+base;
  if(it.suffix==='pickdate')return base+' '+fmtDate(d);
  if(it.suffix==='pickweek')return base+' '+invWeek(d);
  if(it.suffix==='lastweek')return base+' '+invWeek(addDays(nzToday(),-7));
  return base;
}
function linesLine(c){
  const items=itemsOf(c),pool=[...items,c.main];
  const first=k=>{const n=pool.find(x=>x[k]!==undefined&&x[k]!==''&&x[k]!==null);return n?n[k]:''};
  const gstNode=[...items].reverse().concat([c.main]).find(x=>x.gst!==undefined);
  return {description:[wordOf(c.main),...items.map(itemText)].join('\n'),code:first('code')||(contact()&&contact().codes[0])||'',quantity:String(items.length||1),unitAmount:first('unitAmount')||'',discount:'',gst:gstNode?gstNode.gst!==false:true};
}
function addTermLines(c){
  if(!itemsOf(c).length){status('先在二级菜单里选至少一项');return}
  addLine(linesLine(c));lastIdx=lines.length-1;closeTerms();focusLast();
  status('已加入：数量是选了几项，单价和日期可以直接改');
}
function termLine(nodes){
  // nodes：主菜单、二级(多个)、三级(多个)；内容 = 它们的词按顺序连起来；code/单价/数量/GST 取最深一层里第一个填了的
  const words=nodes.map(wordOf),deep=[...nodes].reverse();
  const first=k=>{const n=deep.find(x=>x[k]!==undefined&&x[k]!==''&&x[k]!==null);return n?n[k]:''};
  const gstNode=deep.find(x=>x.gst!==undefined);
  return {description:words.join(' ')+' '+suffixText(nodes),code:first('code')||(contact()&&contact().codes[0])||'',quantity:first('quantity')||'1',unitAmount:first('unitAmount')||'',discount:'',gst:gstNode?gstNode.gst!==false:true};
}
function focusLast(){
  const el=lastIdx>=0&&g('invLines').querySelector(`tr[data-i="${lastIdx}"] .d`);
  if(el){el.focus();el.setSelectionRange(el.value.length,el.value.length)}  // 光标停在末尾，接着补数字
}
function closeTerms(){tmain='';sel2=[];sel3=[];openLv=0;pickDate='';pickDates={};renderTerms()}
function addTerm(nodes){
  addLine(termLine(nodes));lastIdx=lines.length-1;closeTerms();focusLast();
  status(nodes.some(isPick)?'已加入，用的是所选日期；可以直接在内容里改':nodes.some(n=>n.suffix==='lastweek')?'已加入，周号用的是上周；可以直接在内容里改':'已加入，接着在内容后面补上数字');
}
function msHtml(lv,label,opts,sel){
  const summary=opts.filter(o=>sel.includes(o.id)).map(o=>o.name).join('、')||'点这里选择（可多选）';
  return `<div class="tm-field"><span class="note">${label}</span><div class="ms"><button type="button" class="secondary ms-btn" data-ms="${lv}" aria-haspopup="listbox" aria-expanded="${openLv===lv}">${esc(summary)} ▾</button><ul class="ms-list" role="listbox" aria-multiselectable="true" aria-label="${label}" ${openLv===lv?'':'hidden'}>${opts.map(o=>`<li role="option"><label><input type="checkbox" data-ms-opt="${lv}" value="${esc(o.id)}"${sel.includes(o.id)?' checked':''}> <span>${esc(o.name)}</span>${o.parent?` <small>${esc(o.parent)}</small>`:''}</label></li>`).join('')}</ul></div></div>`;
}
function renderTerms(){
  g('invTermsBar').hidden=!terms.length;
  g('invTermsMain').innerHTML=terms.map(n=>`<button class="secondary" type="button" data-id="${esc(n.id)}" aria-expanded="${tmain===n.id}">${esc(n.name)}${n.children.length?' ▾':''}</button>`).join('');
  g('invTermsMain').querySelectorAll('button').forEach(b=>b.onclick=e=>{
    e.stopPropagation();const n=byId(terms,b.dataset.id);
    if(!n.children.length&&!isPick(n)){closeTerms();addTerm([n]);return}   // 没有下级的主菜单：点一下就加一行（要选日期的除外）
    if(tmain===n.id){closeTerms();return}
    tmain=n.id;sel2=[];sel3=[];pickDate='';pickDates={};openLv=n.children.length?2:0;renderTerms();
  });
  const c=chosen();
  g('invTermsPanel').hidden=!c;
  if(!c){g('invTermsPanel').innerHTML='';return}
  const o3=options3();sel3=sel3.filter(id=>o3.some(x=>x.id===id));
  const lm=c.main.join==='lines',items=lm?itemsOf(c):[],picked=[c.main,...c.l2,...c.l3];
  if(!lm)ensureDate(picked);
  const preview=lm?(items.length?linesLine(c).description:'（先在二级菜单里选择）'):termLine(picked).description.trim();
  g('invTermsPanel').innerHTML=(c.main.children.length?msHtml(2,'二级菜单',c.main.children,sel2):'')+(o3.length?msHtml(3,'三级菜单',o3,sel3):'')
    +(lm?items.filter(isPick).map(it=>`<div class="tm-field"><label class="note" for="pd${esc(it.id)}">${esc(it.text)} 日期</label><input type="date" id="pd${esc(it.id)}" data-pd="${esc(it.id)}" value="${esc(itemDate(it))}"></div>`).join(''):picked.some(isPick)?`<div class="tm-field"><label class="note" for="invTermDate">日期</label><input type="date" id="invTermDate" value="${esc(pickDate)}"></div>`:'')
    +`<div class="tm-field tm-grow"><span class="note">将加入的内容</span><span class="tm-preview">${esc(preview)}</span></div><div class="tm-acts"><button class="mini" type="button" data-add>加入</button><button class="secondary mini" type="button" data-cancel>取消</button></div>`;
  g('invTermsPanel').querySelectorAll('[data-pd]').forEach(el=>el.oninput=()=>{
    if(el.value)pickDates[el.dataset.pd]=el.value;const cc=chosen();if(cc)g('invTermsPanel').querySelector('.tm-preview').textContent=linesLine(cc).description;
  });
  const dateEl=g('invTermDate');
  if(dateEl)dateEl.oninput=()=>{pickDate=dateEl.value;const cc=chosen();if(cc)g('invTermsPanel').querySelector('.tm-preview').textContent=termLine([cc.main,...cc.l2,...cc.l3]).description.trim()};
  g('invTermsPanel').querySelectorAll('[data-ms]').forEach(b=>b.onclick=e=>{e.stopPropagation();openLv=openLv===Number(b.dataset.ms)?0:Number(b.dataset.ms);renderTerms()});
  g('invTermsPanel').querySelectorAll('[data-ms-opt]').forEach(i=>i.onchange=()=>{
    const arr=Number(i.dataset.msOpt)===2?sel2:sel3;const at=arr.indexOf(i.value);
    if(i.checked&&at<0)arr.push(i.value);if(!i.checked&&at>=0)arr.splice(at,1);
    renderTerms();
  });
  g('invTermsPanel').querySelector('[data-add]').onclick=e=>{e.stopPropagation();const cc=chosen();if(!cc)return;if(cc.main.join==='lines')addTermLines(cc);else addTerm([cc.main,...cc.l2,...cc.l3])};
  g('invTermsPanel').querySelector('[data-cancel]').onclick=e=>{e.stopPropagation();closeTerms()};
}
document.addEventListener('click',e=>{
  if(!tmain)return;
  if(!g('invTermsBar').contains(e.target))closeTerms();
  else if(openLv&&!e.target.closest('.ms')&&!e.target.closest('input[type=date]')){openLv=0;renderTerms()}
});
document.addEventListener('keydown',e=>{
  if(e.key!=='Escape'||!tmain)return;
  if(openLv){openLv=0;renderTerms()}else closeTerms();
});

/* ---------- 设置页：从 Xero 下载联系人 ---------- */
g('invXeroContacts').onclick=async()=>{
  const b=g('invXeroContacts'),m=g('invContactsMsg');b.disabled=true;m.textContent='正在从 Xero 下载联系人…';
  try{const r=await api('/api/invoice/xero/contacts',{});m.textContent='已从 Xero 读到 '+r.downloaded+' 个联系人：新增 '+r.added+'，补全 '+r.updated;if(state)state=await api('/api/invoice')}
  catch(e){m.textContent=e.message}finally{b.disabled=false}
};

/* ---------- 保存草稿 / 继续编辑 ---------- */
function bumpNo(s){const m=/^(.*?)(\d+)$/.exec(String(s||'').trim());return m?m[1]+String(Number(m[2])+1).padStart(m[2].length,'0'):''}
function renderEditUi(){
  g('invEditNote').hidden=g('invDelDraft').hidden=!editing;
  g('invEditNote').textContent=editing?'正在编辑草稿'+(editNo?' '+editNo:''):'';
  renderDrafts();   // 列表里“正在编辑”的标记跟着编辑状态走
}
function formValues(){
  const t=totals();
  return {contactId:(contact()||exact()||{}).id||'',contactName:typed(),email:g('invEmail').value.trim(),number:g('invNumber').value.trim(),date:g('invDate').value,due:g('invDue').value,reference:g('invRef').value,taxMode:mode(),total:t.gross.toFixed(2),lines:lines.map(l=>({...l})),scheduleAt:(()=>{try{return sched()}catch(e){return ''}})()};
}
g('invSave').onclick=async()=>{
  const b=g('invSave');b.disabled=true;
  try{
    const r=await api('/api/invoice/draft',{id:editing,...formValues()});
    const saved=r.draft;
    // 草稿不占 Xero 的号：如果存的正是当前准备用的号，下一张表单的号顺延一个，免得两张撞号
    if(state&&saved.number&&saved.number===state.nextOrg)state.nextOrg=bumpNo(saved.number);
    await refreshDrafts();resetForm();
    if(r.job)goList(`${saved.number||saved.contactName} 已定时：${r.job.atNz}（新西兰时间）到点直接发送`);
    else goList('草稿 '+(saved.number||saved.contactName)+' 已保存在本机（没有上传到 Xero）'+(r.scheduleError?'；没能定时：'+r.scheduleError:'；要接着改，点“继续编辑”'));
  }catch(e){status(e.message)}finally{b.disabled=false}
};
g('invDelDraft').onclick=async()=>{
  const b=g('invDelDraft');
  if(b.dataset.arm!=='1'){b.dataset.arm='1';b.textContent='再点一次删除';setTimeout(()=>{b.dataset.arm='';b.textContent='删除草稿'},4000);return}
  try{await api('/api/invoice/draft/delete',{id:editing});resetForm();await refreshDrafts();goList('草稿已删除')}catch(e){status(e.message)}finally{b.dataset.arm='';b.textContent='删除草稿'}
};
window.invEditDraft=async draft=>{
  await ensure();
  const c=state.contacts.find(x=>x.id===draft.contactId)||state.contacts.find(x=>x.name.toLowerCase()===draft.contactName.toLowerCase())||null;
  cur=c?c.id:'';g('invSearch').value=draft.contactName;g('invEmail').value=draft.email||(c?c.email:'');
  g('invNumber').value=draft.number;g('invDate').value=draft.date||nzToday();g('invDue').value=draft.due;g('invRef').value=draft.reference;taxSel.value=draft.taxMode||'Inclusive';
  g('invCodes').innerHTML=(c?c.codes:[]).map(x=>`<option value="${esc(x)}">`).join('');g('invNumNote').textContent='';
  lines=draft.lines.length?draft.lines.map(l=>({description:l.description,code:l.code,quantity:l.quantity,unitAmount:l.unitAmount,discount:l.discount||'',gst:l.gst!==false})):[blank()];
  spSet('invSchedule',draft.scheduleAt||'');
  editing=draft.id;editNo=draft.number;renderEditUi();renderChips();renderLines();renderDrafts();status('');
};

/* ---------- 开票：弹框选手动发送 / 直接发送 ---------- */
const used=()=>lines.filter(l=>l.description.trim()||l.unitAmount.trim()).map(l=>({...l,quantity:String(+invExpr(l.quantity).toFixed(4)),unitAmount:String(+invExpr(l.unitAmount).toFixed(4)),discount:l.discount.trim()?String(+invExpr(l.discount).toFixed(4)):''}));
function badLine(){
  const rows=lines.filter(l=>l.description.trim()||l.unitAmount.trim());
  for(let i=0;i<rows.length;i++){
    for(const [k,n] of [['quantity','数量'],['unitAmount','单价'],['discount','折扣']])if(!Number.isFinite(invExpr(rows[i][k])))return `第 ${i+1} 行的${n}不对：只能填数字或算式`;
    if(!rows[i].unitAmount.trim())return `第 ${i+1} 行还没填单价`;
    if(!rows[i].description.trim())return `第 ${i+1} 行还没填内容`;
    const cc=String(rows[i].code||'').trim(),ca=state&&state.costAccounts&&state.costAccounts[cc];
    if(ca&&rows[i].gst!==false&&mode()!=='NoTax')return `第 ${i+1} 行的科目 ${cc}（${ca}）是成本/费用类，不能带销项 GST：请改用收入科目（如 223 Local Freight），或取消这一行的 GST`;
  }
  return '';
}
const sched=()=>spGet('invSchedule');
g('invScheduleClear').onclick=()=>spClear('invSchedule');
function modalErr(t){g('invModalErr').textContent=t;g('invModalErr').hidden=!t}
function closeModal(){g('invModal').hidden=true;g('invIssue').focus()}
g('invIssue').onclick=()=>{
  if(!typed()){warn('请先填联系人');return}
  if(!g('invNumber').value.trim()){warn('请填发票号');return}
  if(!lines.some(l=>l.description.trim()||l.unitAmount.trim())){warn('至少要有一行开票内容');return}
  const bl=badLine();if(bl){warn(bl);return}
  try{sched()}catch(e){warn(e.message);return}
  const known=contact()||exact(),t=totals(),email=g('invEmail').value.trim()||(known&&known.email)||'';
  g('invModalSum').textContent=`${typed()} · ${g('invNumber').value.trim()} · 合计 $${money(t.gross)}`+(sched()?` · 定时 ${sched().replace('T',' ')}（新西兰时间）`:'');
  g('invModalNew').hidden=!!known;g('invModalNew').textContent=known?'':`系统里没有「${typed()}」：开票后会保存为新联系人，Xero 里按名称匹配已有联系人，没有就新建。`;
  g('invSend').disabled=!email;
  g('invSendHint').textContent=email?(sched()?`到 ${sched().replace('T',' ')} 才去 Xero 建草稿、批准并发邮件给 ${email}，发出后不能撤回`:`先在 Xero 建草稿，再批准，再立刻发邮件给 ${email}，发出后不能撤回`):'没有邮箱：先在上面填好邮箱，才能直接发送';
  modalErr('');g('invManual').disabled=false;g('invModal').hidden=false;g('invManual').focus();
};
g('invCancel').onclick=closeModal;
g('invModal').onmousedown=e=>{if(e.target===g('invModal')&&!busy)closeModal()};
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!g('invModal').hidden&&!busy)closeModal()});
async function issue(sendMode){
  if(busy)return;busy=true;g('invManual').disabled=true;g('invSend').disabled=true;g('invCancel').disabled=true;
  modalErr('');status(sched()?'正在登记定时发送…':sendMode==='send'?'正在 Xero 建草稿、批准并发送…':'正在存到 Xero 草稿…');
  const known=contact()||exact(),email=g('invEmail').value.trim();
  try{
    const r=await api('/api/invoice/xero',{mode:sendMode,draftId:editing,contactId:known?known.id:'',contactName:typed(),contactEmail:email,taxMode:mode(),number:g('invNumber').value,date:g('invDate').value,due:g('invDue').value,reference:g('invRef').value,lines:used(),scheduleAt:sched()});
    if(r.scheduled){
      g('invModal').hidden=true;await reload();
      const msg=`已定时：${r.job.atNz}（新西兰时间）到 Xero ${sendMode==='send'?'开票并发送':'存成草稿'} ${r.job.payload.number}。到点前可以在这里取消。`;resetForm();status('');goList(msg);return;
    }
    g('invModal').hidden=true;await reload();state.nextOrg=r.next||'';
    const n=r.invoice.number,tot='$'+money(Number(r.invoice.total)),nx=r.next?'下一张是 '+r.next:'',who=r.contact?r.contact.email:email;
    status(sendMode==='manual'?`已存到 Xero 草稿 ${n}（${tot}）。请到 Xero 里检查后点发送。${nx}`:(r.sent?`已在 Xero 批准并发送 ${n}（${tot}）给 ${who}。${nx}`:(r.approveError?`Xero 里已建好草稿 ${n}，但批准没有成功：${r.approveError}。请到 Xero 里处理，不要重复开票。${nx}`:`Xero 已批准 ${n}，但邮件没有发出：${r.emailError}。请到 Xero 里点发送，不要重复开票。${nx}`)));
    const msg=g('invStatus').textContent;resetForm();status('');goList(msg);
  }catch(e){modalErr(e.message);status('')}
  finally{busy=false;g('invCancel').disabled=false;g('invManual').disabled=false;g('invSend').disabled=!(g('invEmail').value.trim()||(known&&known.email))}
}
// 保存 / 开票 / 删除草稿之后回到“开票”列表页，并在那里显示结果
function goList(msg){window.__listNote=msg||'';location.hash='#invoice-history'}
// 列表页的“开票”按钮：新建一张空白发票
window.invNew=async()=>{try{await ensure()}catch(e){}resetForm();status('');location.hash='#invoice'};
g('invManual').onclick=()=>issue('manual');
g('invSend').onclick=()=>issue('send');

/* ---------- Mainfreight 周账单：拖入 PDF → 每条运单一行（GRABME LTD、223、含税）；TPL 与已开过的默认不放，可加回 ---------- */
let mf=null;
const mfLine=x=>({description:x.ref+' '+x.name,code:'223',quantity:'1',unitAmount:x.incl,discount:'',gst:true,mf:x.ref});
function mfRender(){
  const out=g('mfOut');if(!mf){out.hidden=true;return}
  const inForm=new Set(lines.map(l=>l.mf).filter(Boolean)),left=mf.rows.filter(x=>!inForm.has(x.ref));
  out.innerHTML=`<p class="note">Mainfreight Week ${esc(mf.week)} · 账单合计 ${esc(mf.totalIncl)} · 已放进 ${inForm.size} 条</p>`+(left.length?`<ul>${left.map(x=>`<li><span>${esc(x.ref)} ${esc(x.name)} · ${esc(x.incl)}${x.skip?' · '+esc(x.skip):''}</span><button type="button" class="secondary mini" data-mf="${esc(x.ref)}">加回</button></li>`).join('')}</ul>`:'');
  out.hidden=false;
  out.querySelectorAll('[data-mf]').forEach(b=>b.onclick=()=>{const x=mf.rows.find(r=>r.ref===b.dataset.mf);if(x){addLine(mfLine(x));mfRender()}});
}
async function mfImport(file){
  if(!file)return;
  if(typed()||lines.some(l=>l.description||l.unitAmount)){warn('当前发票还有内容：先保存或清空，再拖入账单');return}
  status('正在读取账单…');
  let r;
  try{const fd=new FormData();fd.append('file',file);const res=await fetch('/api/invoice/mainfreight',{method:'POST',headers:{'X-CSRF-Token':CSRF},body:fd});r=await res.json();if(!res.ok)throw Error(r.error||'读取失败')}
  catch(e){warn(e.message);return}
  mfLoad(r);
}
function mfLoad(r){
  mf=r;taxSel.value='Inclusive';g('invRef').value='Mainfreight Week '+r.week;
  lines=r.rows.filter(x=>!x.skip).map(mfLine);if(!lines.length)lines=[blank()];
  renderLines();mfRender();
  if(r.contactId)pick(r.contactId);else{g('invSearch').value='GRABME LTD';status('没找到联系人 GRABME LTD，请确认联系人')}
  if(r.contactId)status('');
}
{
  const drop=g('mfDrop'),file=g('mfFile'),tab=g('tabInvoice');
  drop.onclick=()=>file.click();drop.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();file.click()}};
  file.onchange=()=>{mfImport(file.files[0]);file.value=''};
  // 拖到开票页任何地方都算，避免浏览器直接打开 PDF
  tab.addEventListener('dragover',e=>{if([...e.dataTransfer.types].includes('Files')){e.preventDefault();drop.classList.add('over')}});
  tab.addEventListener('dragleave',e=>{if(!tab.contains(e.relatedTarget))drop.classList.remove('over')});
  tab.addEventListener('drop',e=>{if(!e.dataTransfer.files.length)return;e.preventDefault();drop.classList.remove('over');mfImport(e.dataTransfer.files[0])});
}
/* ---------- 邮件里自动收到的账单：服务器每 3 小时只读查收一次 ---------- */
let inbox=null;
function inboxRender(){
  const box=g('mfInbox');if(!inbox){box.hidden=true;return}
  const rows=inbox.weeks.map(w=>`<li><span>Mainfreight Week ${esc(w.week)}${w.error?' · '+esc(w.error):` · ${w.rows.filter(x=>!x.skip).length} 条 · ${esc(w.totalIncl)}`}</span><span>${w.error?'':`<button type="button" class="mini" data-in="${esc(w.week)}">导入</button>`}<button type="button" class="secondary mini" data-dis="${esc(w.week)}">忽略</button></span></li>`).join('');
  box.innerHTML=(rows?`<ul>${rows}</ul>`:'')+`<p class="note">${inbox.error?esc(inbox.error):'邮件账单已查收'+(inbox.checkedAt?' '+esc(new Date(inbox.checkedAt).toLocaleString('en-NZ',{timeZone:'Pacific/Auckland',dateStyle:'short',timeStyle:'short'})):'')}<button type="button" class="secondary mini" id="mfCheck">查收</button></p>`;
  box.hidden=false;
  box.querySelectorAll('[data-in]').forEach(b=>b.onclick=()=>{
    if(typed()||lines.some(l=>l.description||l.unitAmount)){warn('当前发票还有内容：先保存或清空，再导入账单');return}
    const w=inbox.weeks.find(x=>x.week===b.dataset.in);if(w)mfLoad(w)});
  box.querySelectorAll('[data-dis]').forEach(b=>b.onclick=async()=>{try{inbox=await api('/api/invoice/mainfreight/dismiss',{week:b.dataset.dis});inboxRender()}catch(e){warn(e.message)}});
  g('mfCheck').onclick=async e=>{e.target.disabled=true;e.target.textContent='查收中…';try{inbox=await api('/api/invoice/mainfreight/check',{})}catch(x){warn(x.message)}inboxRender()};
}
async function inboxLoad(){try{inbox=await api('/api/invoice/mainfreight/inbox');inboxRender()}catch(e){}}
// 删掉一行后，被删的运单回到“加回”列表
g('invLines').addEventListener('click',e=>{if(mf&&e.target.closest('[data-rm]'))setTimeout(mfRender,0)});

function ensure(){
  return ready||(ready=(async()=>{
    await reload();resetForm();
    try{const r=await api('/api/invoice/xero/lookup',{});if(r.next&&!contact()){state.nextOrg=r.next;if(!g('invNumber').value)g('invNumber').value=r.next}else if(r.note)g('invNumNote').textContent=r.note}catch(e){}
  })().catch(e=>{ready=null;g('invXeroNote').textContent=e.message;throw e}));
}
window.loadInvoice=async()=>{
  inboxLoad();
  if(state){try{terms=(await api('/api/invoice/terms')).terms;closeTerms()}catch(e){}return}
  try{await ensure()}catch(e){}
};
if(location.hash==='#invoice')window.loadInvoice();
})();
