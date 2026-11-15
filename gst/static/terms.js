(()=>{
const g=id=>document.getElementById(id);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const LV=['主菜单','二级菜单','三级菜单'];
let tree=[],timer=null,loaded=false,active=0;
const uid=()=>Math.random().toString(36).slice(2,10);
const say=t=>{g('trStatus').textContent=t};
async function api(url,body){
  const r=await fetch(url,body===undefined?{}:{method:'POST',headers:{'X-CSRF-Token':CSRF,'Content-Type':'application/json'},body:JSON.stringify(body)});
  const v=await r.json();if(!r.ok)throw Error(v.error||'操作失败');return v;
}
const at=path=>{let list=tree,n=null;for(const i of path){n=list[i];list=n.children}return n};
const siblings=path=>path.length===1?tree:at(path.slice(0,-1)).children;
function fresh(list){let name='新菜单',k=2;const has=x=>list.some(n=>n.name.toLowerCase()===x.toLowerCase());while(has(name))name='新菜单 '+k++;return {id:uid(),name,children:[],join:'',description:'',code:'',unitAmount:'',quantity:'1',gst:true,suffix:''}}

function li(n,depth,path){
  const leaf=!n.children.length,p=path.join('.');
  const fields=leaf?`<input class="ds" data-f="description" value="${esc(n.description)}" placeholder="开票内容（不填 = 用菜单名称连起来，如 Mainfreight Week）" aria-label="开票内容"><input class="cd" data-f="code" value="${esc(n.code)}" placeholder="code" aria-label="科目 code"><input class="pr" data-f="unitAmount" inputmode="decimal" value="${esc(n.unitAmount)}" placeholder="单价" aria-label="单价"><input class="qt" data-f="quantity" inputmode="decimal" value="${esc(n.quantity)}" placeholder="数量" aria-label="数量"><select data-f="suffix" aria-label="内容后面自动加"><option value=""${n.suffix?'':' selected'}>后面不加</option><option value="lastweek"${n.suffix==='lastweek'?' selected':''}>后面加上周周号</option><option value="pickweek"${n.suffix==='pickweek'?' selected':''}>开票时选日期（加周号）</option><option value="pickdate"${n.suffix==='pickdate'?' selected':''}>开票时选日期（加日期）</option><option value="pickday"${n.suffix==='pickday'?' selected':''}>开票时选日期（日 月 - 名称）</option></select><select data-f="gst" aria-label="税率"><option value="1"${n.gst?' selected':''}>15% GST</option><option value="0"${n.gst?'':' selected'}>无 GST</option></select>`:'';
  return `<li data-p="${p}"><div class="tr-row"><span class="lvl">${LV[depth]}</span><input class="nm" data-f="name" value="${esc(n.name)}" aria-label="${LV[depth]}名称">${depth===0&&!leaf?`<input class="ds" data-f="description" value="${esc(n.description)}" placeholder="开票内容（不填 = 用菜单名称；每项一行时就是标题行）" aria-label="开票内容">`:''}${depth===0&&!leaf?`<select data-f="join" aria-label="内容连接方式"><option value=""${n.join==='lines'?'':' selected'}>内容连成一句</option><option value="lines"${n.join==='lines'?' selected':''}>每项一行（数量 = 选了几项）</option></select>`:''}${fields}${depth<2?`<button class="secondary mini" type="button" data-act="add">加${LV[depth+1]}</button>`:''}${depth>0?'<button class="secondary mini" type="button" data-act="up" aria-label="上移">上移</button><button class="secondary mini" type="button" data-act="down" aria-label="下移">下移</button>':''}<button class="secondary mini" type="button" data-act="del">删除</button></div>${n.children.length?'<ul>'+n.children.map((c,i)=>li(c,depth+1,[...path,i])).join('')+'</ul>':''}</li>`;
}
const tabLabel=n=>n.name.trim()||'（未命名）';
function render(focusPath){
  if(focusPath)active=focusPath[0];
  active=Math.max(0,Math.min(active,tree.length-1));
  g('trTabs').innerHTML=tree.map((n,i)=>`<button type="button" role="tab" id="trTab${i}" data-i="${i}" aria-selected="${i===active}" tabindex="${i===active?0:-1}">${esc(tabLabel(n))}</button>`).join('')+'<button type="button" class="tr-add" id="trAddRoot" aria-label="加主菜单" title="加主菜单">➕</button>';
  g('trTree').innerHTML=tree.length?'<ul>'+li(tree[active],0,[active])+'</ul>':'<p class="note">还没有关联词。点标签末尾的 ➕ 开始；没有下级的那一项，就是开票时要选的内容。</p>';
  if(focusPath){const el=g('trTree').querySelector(`li[data-p="${focusPath.join('.')}"] .nm`);if(el){el.focus();el.select()}}
}
function save(){
  say('正在保存…');clearTimeout(timer);
  timer=setTimeout(async()=>{
    timer=null;
    try{await api('/api/invoice/terms',{terms:tree});say('已自动保存 '+new Date().toLocaleTimeString('zh-CN',{timeZone:'Pacific/Auckland'}))}
    catch(e){say('没有保存：'+e.message)}
  },700);
}
g('trTree').addEventListener('input',e=>{
  const f=e.target.dataset.f;if(!f)return;const path=e.target.closest('li').dataset.p.split('.').map(Number),n=at(path);
  n[f]=f==='gst'?e.target.value==='1':e.target.value;
  if(f==='name'&&path.length===1){const t=g('trTab'+path[0]);if(t)t.textContent=tabLabel(n)}
  save();
});
function pickTab(i,focus){active=i;render();if(focus){const t=g('trTab'+i);if(t)t.focus()}}
g('trTabs').addEventListener('click',e=>{const b=e.target.closest('[data-i]');if(b)pickTab(Number(b.dataset.i),false)});
g('trTabs').addEventListener('keydown',e=>{
  const k={ArrowRight:1,ArrowLeft:-1}[e.key];
  if(e.key==='Home'||e.key==='End'){e.preventDefault();pickTab(e.key==='Home'?0:tree.length-1,true);return}
  if(!k||!tree.length)return;e.preventDefault();pickTab((active+k+tree.length)%tree.length,true);
});
g('trTree').addEventListener('click',e=>{
  const b=e.target.closest('[data-act]');if(!b)return;const path=b.closest('li').dataset.p.split('.').map(Number),act=b.dataset.act,list=siblings(path),i=path[path.length-1];
  if(act==='add'){const n=at(path);const c=fresh(n.children);n.children.push(c);render([...path,n.children.length-1]);save();return}
  if(act==='up'&&i>0){[list[i-1],list[i]]=[list[i],list[i-1]];render([...path.slice(0,-1),i-1]);save();return}
  if(act==='down'&&i<list.length-1){[list[i+1],list[i]]=[list[i],list[i+1]];render([...path.slice(0,-1),i+1]);save();return}
  if(act==='del'){
    if(b.dataset.arm!=='1'){b.dataset.arm='1';b.textContent='再点一次删除';setTimeout(()=>{if(b.isConnected){b.dataset.arm='';b.textContent='删除'}},4000);return}
    list.splice(i,1);render();save();
  }
});
g('trTabs').addEventListener('click',e=>{if(e.target.closest('#trAddRoot')){tree.push(fresh(tree));render([tree.length-1]);save()}});
window.loadTerms=async()=>{
  if(timer)return;  // 还有没保存完的修改，不要用服务器的旧数据覆盖
  try{tree=(await api('/api/invoice/terms')).terms;loaded=true;render();say('')}catch(e){say(e.message)}
};
if(location.hash==='#invoice-terms')window.loadTerms();
})();
