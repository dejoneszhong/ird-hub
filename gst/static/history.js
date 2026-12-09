(()=>{
const g=id=>document.getElementById(id);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=n=>Number(n).toLocaleString('en-NZ',{minimumFractionDigits:2,maximumFractionDigits:2});
const LABEL={localdraft:'草稿（只在本地，没到 Xero）',draft:'Xero 草稿',approved:'已批准（邮件未发出）',sent:'已发送',local:'仅本地',schedpending:'已定时，等待发送',schedrunning:'正在发送…',schedfailed:'定时发送失败'};
let rows=[],pending=null,busy=false;
const say=t=>{g('hxStatus').textContent=t};
async function api(url,body){
  const r=await fetch(url,body===undefined?{}:{method:'POST',headers:{'X-CSRF-Token':CSRF,'Content-Type':'application/json'},body:JSON.stringify(body)});
  const v=await r.json();if(!r.ok)throw Error(v.error||'操作失败');return v;
}
const canSend=r=>r.kind==='draft'||(r.kind==='invoice'&&(r.status==='draft'||r.status==='approved'));

const COLS=r=>`<td title="${esc(r.contactName)}">${esc(r.contactName)}</td><td>${esc(r.date)}</td><td>${esc(r.due)}</td><td>${esc(r.number)}</td><td title="${esc(r.content)}">${esc(r.content)}</td><td class="money">$${money(r.total)}</td>`;
function render(){
  const ops=r=>{
    const b=[];
    if(r.kind==='draft')b.push(`<button class="secondary mini" type="button" data-act="edit" data-id="${esc(r.id)}">继续编辑</button>`);
    if(r.kind==='scheduled'&&r.status!=='schedrunning')b.push(`<button class="secondary mini" type="button" data-act="unsched" data-id="${esc(r.id)}">${r.status==='schedfailed'?'移除':'取消定时'}</button>`);
    if(canSend(r))b.push(`<button class="mini" type="button" data-act="send" data-id="${esc(r.id)}">发送</button>`);
    if(r.xeroUrl)b.push(`<a class="link" href="${esc(r.xeroUrl)}" target="_blank" rel="noopener">在 Xero 打开</a>`);
    return b.join('');
  };
  const local=rows.filter(r=>r.kind==='draft'),sent=rows.filter(r=>r.kind!=='draft');
  const stat=r=>esc(LABEL[r.status]||r.status)+(r.note?`<br><small>${esc(r.note)}</small>`:'')+(r.atNz?`<br><small>${esc(r.atNz)}（新西兰）${r.error?' · '+esc(r.error):''}</small>`:'');
  g('hxLocal').innerHTML='<colgroup><col style="width:170px"><col style="width:108px"><col style="width:108px"><col style="width:108px"><col><col style="width:110px"><col style="width:260px"></colgroup><thead><tr><th>联系人</th><th>开票日期</th><th>到期日期</th><th>发票号</th><th>内容</th><th class="money">总金额</th><th><div class="th-ops"><span>操作</span><button id="hxNew" class="mini hx-new btn-issue" type="button">开票</button></div></th></tr></thead><tbody>'
   +(local.length?local.map(r=>`<tr>${COLS(r)}<td class="ops">${ops(r)}</td></tr>`).join(''):'<tr><td colspan="7"><span class="note">没有本地保存的草稿。点右上角的“开票”新建一张。</span></td></tr>')+'</tbody>';
  g('hxSent').innerHTML='<colgroup><col style="width:170px"><col style="width:108px"><col style="width:108px"><col style="width:108px"><col><col style="width:110px"><col style="width:170px"><col style="width:260px"></colgroup><thead><tr><th>联系人</th><th>开票日期</th><th>到期日期</th><th>发票号</th><th>内容</th><th class="money">总金额</th><th>状态</th><th>操作</th></tr></thead><tbody>'
   +(sent.length?sent.map(r=>`<tr>${COLS(r)}<td>${stat(r)}</td><td class="ops">${ops(r)}</td></tr>`).join(''):'<tr><td colspan="8"><span class="note">还没有开出的发票。</span></td></tr>')+'</tbody>';
  g('hxNew').onclick=()=>{if(window.invNew)window.invNew();else say('开票页还没有加载好，请稍后再点')};
}
async function load(){rows=(await api('/api/invoice/history')).rows;render()}
const onRowClick=e=>{
  const b=e.target.closest('[data-act]');if(!b)return;const r=rows.find(x=>x.id===b.dataset.id);if(!r)return;
  if(b.dataset.act==='edit'){
    if(!window.invEditDraft){say('发票页还没有加载好，请稍后再点');return}
    window.invEditDraft(r.draft).then(()=>{location.hash='#invoice'}).catch(err=>say(err.message));return;
  }
  if(b.dataset.act==='unsched'){
    api('/api/invoice/schedule/cancel',{id:r.jobId}).then(()=>{say('已取消定时发送；还没发出的草稿已放回“本地保存”');return load()}).catch(err=>say(err.message));return;
  }
  askSend(r);
};
['hxLocal','hxSent'].forEach(id=>g(id).addEventListener('click',onRowClick));

/* ---------- 发送：弹框确认，防止按错 ---------- */
const schedVal=()=>spGet('hxSchedule');
const mailOf=r=>r.kind==='draft'?(r.draft.email||''):'';
function askSend(r){
  pending=r;
  g('hxModalText').textContent=`确认把发票 ${r.number||'（还没有发票号）'}（$${money(r.total)}）发送给 ${r.contactName||'客户'}${mailOf(r)?'（'+mailOf(r)+'）':''}？发送后不能撤回。`;
  spClear('hxSchedule');g('hxModalErr').hidden=true;g('hxConfirm').disabled=false;g('hxCancel').disabled=false;g('hxModal').hidden=false;g('hxCancel').focus();
}
function closeModal(){if(busy)return;g('hxModal').hidden=true;pending=null}
g('hxCancel').onclick=closeModal;
g('hxModal').onmousedown=e=>{if(e.target===g('hxModal'))closeModal()};
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!g('hxModal').hidden)closeModal()});
const num=v=>{const x=invExpr(v);if(!Number.isFinite(x))throw Error('有一项数字不对：'+v);return String(+x.toFixed(4))};
function draftPayload(d){
  if(!d.contactName)throw Error('草稿还没有联系人，请先继续编辑');
  if(!d.number)throw Error('草稿还没有发票号，请先继续编辑');
  if(!d.date)throw Error('草稿还没有开票日期，请先继续编辑');
  if(!d.email)throw Error('草稿还没有邮箱，请先继续编辑补上邮箱（直接发送要用）');
  const lines=d.lines.filter(l=>l.description||l.unitAmount).map((l,i)=>{
    if(!l.description)throw Error('第 '+(i+1)+' 行还没填内容，请先继续编辑');
    if(!String(l.unitAmount).trim())throw Error('第 '+(i+1)+' 行还没填单价，请先继续编辑');
    return {description:l.description,code:l.code,quantity:num(l.quantity),unitAmount:num(l.unitAmount),discount:String(l.discount).trim()?num(l.discount):'',gst:l.gst!==false};
  });
  if(!lines.length)throw Error('草稿里还没有开票内容，请先继续编辑');
  return {mode:'send',draftId:d.id,contactId:d.contactId,contactName:d.contactName,contactEmail:d.email,taxMode:d.taxMode,number:d.number,date:d.date,due:d.due,reference:d.reference,lines};
}
g('hxConfirm').onclick=async()=>{
  const r=pending;if(!r||busy)return;busy=true;g('hxConfirm').disabled=true;g('hxCancel').disabled=true;g('hxModalErr').hidden=true;say('正在发送…');
  try{
    let res;const at=schedVal();
    if(r.kind==='draft')res=await api('/api/invoice/xero',{...draftPayload(r.draft),scheduleAt:at});
    else res=await api('/api/invoice/send-existing',{xeroId:r.xeroId,scheduleAt:at});
    g('hxModal').hidden=true;pending=null;
    if(res.scheduled){say(`已定时：${res.job.atNz}（新西兰时间）发送 ${r.number}。到点前可以在下面取消。`);await load().catch(()=>{});return}
    const to=res.email||(res.contact&&res.contact.email)||'';
    say(res.sent?`已发送 ${r.number}${to?' 给 '+to:''}。`:(res.approveError?`批准没有成功：${res.approveError}。请到 Xero 里处理，不要重复发送。`:`已在 Xero 批准，但邮件没有发出：${res.emailError}。可以再点“发送”补发邮件，或到 Xero 里发送。`));
    await load().catch(()=>{});
  }catch(err){g('hxModalErr').textContent=err.message;g('hxModalErr').hidden=false;g('hxConfirm').disabled=false;g('hxCancel').disabled=false;say('')}
  finally{busy=false}
};

window.loadHistory=()=>{const note=window.__listNote||'';window.__listNote='';say(note);return load().catch(err=>say(err.message))};
if(location.hash==='#invoice-history')window.loadHistory();
})();
