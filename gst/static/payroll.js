(()=>{
const g=id=>document.getElementById(id);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const KEY=v=>'payrollFrag.'+v;
let seq=0,timer=null,shown='',busy=false,afterNote='';
const store={
  get(v){try{return localStorage.getItem(KEY(v))||''}catch(e){return ''}},
  set(v,h){try{localStorage.setItem(KEY(v),h)}catch(e){}},
  clear(){try{['cycle','bonus','week'].forEach(v=>localStorage.removeItem(KEY(v)))}catch(e){}}
};
const XKEY=(p,a)=>'payrollXfer.'+p+'.'+a;
function markDone(bank,note,info,amount){
  bank.textContent='已转账';bank.classList.add('off');bank.setAttribute('aria-disabled','true');bank.tabIndex=-1;
  if(note)note.textContent='Xero 已对账：'+info.date+' 转出 '+amount+(info.contact?'（'+info.contact+'）':'')+'，本周不需要再转';
}
async function checkTransfer(bank,note,seqNow){
  const amount=bank.dataset.amount.replace(/,/g,''),period=bank.dataset.period;
  if(!amount||!period)return;
  let info=null;try{info=JSON.parse(localStorage.getItem(XKEY(period,amount))||'null')}catch(e){}
  if(info&&info.done){markDone(bank,note,info,amount);return}
  try{
    const r=await fetch('/api/payroll/transfer-check?period='+encodeURIComponent(period)+'&amount='+encodeURIComponent(amount),{credentials:'same-origin'});
    const d=await r.json();
    if(seqNow!==seq||!bank.isConnected)return;
    if(d.done){try{localStorage.setItem(XKEY(period,amount),JSON.stringify(d))}catch(e){}markDone(bank,note,d,amount)}
  }catch(e){}   // 核对失败不影响页面，按钮保持原样
}
const hdrs={'X-CSRF-Token':'','Content-Type':'application/json'};
async function post(url,body){
  const r=await fetch(url,{method:'POST',headers:{...hdrs,'X-CSRF-Token':CSRF},body:JSON.stringify(body)});
  let d={};try{d=await r.json()}catch(e){}
  return {ok:r.ok,d};
}

function put(html,v){
  const b=g('payrollBox');b.className='pr'+(v==='cycle'?' cols':'');b.innerHTML=html;shown=html;wire(v);
  if(afterNote&&g('form-message')){g('form-message').textContent=afterNote;afterNote=''}
}
// 正在填写奖金时，不要用后台更新的内容把输入冲掉
const editing=()=>{const i=g('bonus');return busy||!!(i&&(i.value!==i.defaultValue||document.activeElement===i))};

// 过账金额大于转账金额（工资服务在片段里放 data-pay-mismatch）：弹窗提醒，同一周期同一组金额每个浏览器会话只弹一次，红框一直留在页面上。
function payAlert(){
  const a=document.querySelector('#payrollBox [data-pay-mismatch]');if(!a||g('payAlertModal'))return;
  const k='payAlert.'+a.dataset.payMismatch;try{if(sessionStorage.getItem(k))return}catch(e){}
  const d=a.dataset,m=document.createElement('div');
  m.className='modal';m.id='payAlertModal';m.setAttribute('role','alertdialog');m.setAttribute('aria-modal','true');m.setAttribute('aria-labelledby','payAlertTitle');
  m.innerHTML=`<div class="modal-box pay-alert-box"><h2 id="payAlertTitle">过账金额大于转账金额</h2><p>Xero 过账税后 <b>${esc(d.posted)}</b> NZD，转账合计 <b>${esc(d.transfer)}</b> NZD（自动 ${esc(d.auto)} + 手工 ${esc(d.manual)}），多 <b>${esc(d.diff)}</b> NZD。</p><p>先在 Xero 核对本周工资单。确认过账无误时，手工转账应为 <b>${esc(d.should)}</b> NZD。</p><div class="hero-actions"><button type="button" id="payAlertOk">知道了</button></div></div>`;
  const close=()=>{try{sessionStorage.setItem(k,'1')}catch(e){}m.remove()};
  document.body.appendChild(m);g('payAlertOk').onclick=close;m.addEventListener('keydown',e=>{if(e.key==='Escape')close()});g('payAlertOk').focus();
}
function wire(v){
  payAlert();
  const bank=g('go-bank'),note=g('copy-note');
  if(bank&&bank.dataset.amount&&bank.dataset.period)checkTransfer(bank,note,seq);
  if(bank&&note&&bank.dataset.amount){
    bank.addEventListener('click',()=>{
      const amount=bank.dataset.amount.replace(/,/g,'');
      const was=bank.textContent.trim()==='待确认';
      post('/api/payroll/transfer-click',{}).catch(()=>{});   // 记下点击时间，24 小时内显示“待确认”
      bank.textContent='待确认';
      store.clear();
      const done=ok=>{note.textContent=(was?'之前已点过去转账，请确认没有重复转。':'')+(ok?'已复制 '+amount+'，到银行页直接粘贴':'请手动输入 '+amount)};
      const fallback=()=>{
        const box=document.createElement('textarea');box.value=amount;box.style.position='fixed';box.style.opacity='0';
        document.body.appendChild(box);box.select();let ok=false;
        try{ok=document.execCommand('copy')}catch(e){ok=false}
        document.body.removeChild(box);done(ok);
      };
      if(navigator.clipboard&&navigator.clipboard.writeText)navigator.clipboard.writeText(amount).then(()=>done(true),fallback);else fallback();
    });
  }
  const form=g('bonus-form');
  if(form){
    const msg=g('form-message'),result=g('prResult'),input=g('bonus'),button=form.querySelector('button');
    const locked=button.disabled;
    document.querySelectorAll('#payrollBox input[name="bonus-choice"]').forEach(c=>c.addEventListener('change',()=>{
      const none=document.querySelector('#payrollBox input[name="bonus-choice"]:checked').value==='none';
      input.disabled=none||locked;if(none)input.value='0.00';
    }));
    form.addEventListener('submit',async e=>{
      e.preventDefault();button.disabled=true;busy=true;let moved=false;
      msg.className='muted';msg.textContent='正在向 Xero 写入并读回…';result.innerHTML='';
      try{
        const none=document.querySelector('#payrollBox input[name="bonus-choice"]:checked').value==='none';
        const {ok,d}=await post('/api/payroll/draft',{bonus:none?'0.00':input.value});
        if(!ok){msg.className='error';msg.textContent=d.message||d.error||'提交失败';return}
        msg.className='muted';msg.textContent=(d.createdPayRun?'已创建新的 Xero Draft。':'已更新同一个 Xero Draft。')+' 正在刷新三步的最新状态…';
        result.innerHTML='<dl>'+[['PayRunID',d.payRunId],['税前 Bonus',d.bonusGross+' NZD'],['Bonus 税后增加额',d.bonusNetDelta+' NZD'],['Xero 本周税后总额',d.transferTotal+' NZD'],['银行自动转账',d.automaticBankTransfer+' NZD'],['本周需手工转账',d.manualTransferAmount+' NZD']].map(([k,x])=>'<dt>'+esc(k)+'</dt><dd>'+esc(x)+'</dd>').join('')+'</dl>';
        store.clear();moved=true;afterNote=(d.createdPayRun?'已创建新的 Xero Draft':'已更新同一个 Xero Draft')+'：税前 '+d.bonusGross+'，税后增加 '+d.bonusNetDelta+'，本周需手工转账 '+d.manualTransferAmount+' NZD。';
        setTimeout(()=>{busy=false;window.loadPayroll('week')},800);   // 留在本页，重新读取三步的最新状态
      }catch(err){msg.className='error';msg.textContent='网络错误：'+err}
      finally{if(!moved){busy=false;button.disabled=locked}}
    });
  }
}

async function refresh(v,my,hadCache){
  try{
    const r=await fetch('/api/payroll/fragment?view='+v,{credentials:'same-origin'});
    const d=await r.json();
    if(my!==seq)return;
    if(!r.ok)throw Error(d.error||'读取失败');
    store.set(v,d.html);
    if(d.html!==shown&&(!hadCache||!editing()))put(d.html,v);
    clearTimeout(timer);
    if(d.stale)timer=setTimeout(()=>refresh(v,my,true),2500);   // 后台正在更新，稍后再取一次
  }catch(e){
    if(my!==seq)return;
    if(!hadCache)g('payrollBox').innerHTML='<p class="error">'+esc(e.message)+'</p>';
  }
}

window.loadPayroll=v=>{
  const my=++seq;clearTimeout(timer);
  const cached=store.get(v);
  if(cached)put(cached,v);else{shown='';g('payrollBox').className='pr';g('payrollBox').innerHTML='<p class="note">读取中…</p>'}
  return refresh(v,my,!!cached);
};
})();
