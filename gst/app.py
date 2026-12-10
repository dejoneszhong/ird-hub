import json, os, secrets, time, re, hashlib
from pathlib import Path
from datetime import datetime, timezone, timedelta
from urllib.parse import urlparse
from flask import Flask, request, jsonify, render_template, redirect, session, send_file
from core import *
import sources as s
import home_office
import urllib.request, urllib.error, threading
from decimal import Decimal
from zoneinfo import ZoneInfo

app=Flask(__name__)
app.config.update(MAX_CONTENT_LENGTH=12*1024*1024,SESSION_COOKIE_HTTPONLY=True,SESSION_COOKIE_SAMESITE='Lax',SESSION_COOKIE_SECURE=os.environ.get('APP_ORIGIN','').startswith('https://'),PERMANENT_SESSION_LIFETIME=30*86400)
with s.LOCK:
    session_key=s.DATA/'session-key'
    if not session_key.exists():session_key.write_text(secrets.token_hex(32));session_key.chmod(0o600)
    app.secret_key=session_key.read_text()
    # 内部只读接口的令牌。首次启动自动生成，之后只由人工复制给麦子后台（shop.env），
    # 不进仓库、不进日志、不打印。
    shop_key=s.DATA/'shop-broker-key'
    if not shop_key.exists():shop_key.write_text(secrets.token_hex(32));shop_key.chmod(0o600)

@app.before_request
def guard():
    if request.path=='/healthz':return
    # 内部只读接口供麦子后台（同为 shopping-website_shop-network 的 shop-app）调用：
    # 不是浏览器请求，所以不走 Host/CSRF 规则；鉴权由路由自己用令牌严格校验。
    if request.path.startswith('/api/internal/'):return
    allowed={'localhost','127.0.0.1','[::1]'}
    host=request.host.split(':')[0]
    origin=os.environ.get('APP_ORIGIN','http://localhost:8092')
    allowed.add(urlparse(origin).hostname)
    if host not in allowed:return jsonify(error='请使用配置的本地访问地址'),403
    if 'csrf' not in session:session['csrf']=secrets.token_urlsafe(32)
    if request.method=='POST' and not secrets.compare_digest(request.headers.get('X-CSRF-Token',''),session['csrf']):return jsonify(error='页面已过期，请刷新'),403
    import passkeys
    if passkeys.active(s) and not session.get('auth') and not (request.path in ('/login','/api/auth/login/options','/api/auth/login/verify') or request.path.startswith('/static/')):
        if request.path.startswith('/api/'):return jsonify(error='请先用指纹登入',login=True),401
        return redirect('/login')

@app.errorhandler(Exception)
def error(exc):
    from werkzeug.exceptions import HTTPException
    if isinstance(exc,HTTPException):return jsonify(error=exc.description),exc.code
    # Never return driver exceptions (connection strings/passwords) or OAuth response bodies.
    if isinstance(exc,ValueError):return jsonify(error=str(exc)),400
    app.logger.error('request failed: %s',type(exc).__name__)
    return jsonify(error='读取或保存失败；请检查来源连接后重试。此次没有生成完整结果。'),500

@app.get('/healthz')
def health():return {'status':'ok'}

@app.get('/')
def index():return render_template('index.html',csrf=session['csrf'])

@app.get('/api/state')
def state():
    tenant=s.read('xero-tenant.json',{});shared=s.broker_status()
    return {'last':s.read('last.json',None),'milkFile':s.read('milk-file.json',None),'xero':{'shared':True,'configured':not shared.get('error'),'authorized':shared.get('authorized',False),'invoiceWrite':shared.get('invoiceWrite',False),'tenant':tenant.get('tenantName'),'types':s.read('xero-freight-types.json',[]),'error':shared.get('error')}}

def actual(month):return month>=SHOP_FREIGHT_FROM  # 运费按订单实收的月份

@app.post('/api/calculate')
def calculate():
    payload=request.get_json();selected=months(payload['start'],int(payload['count']))
    try:s.sync_nas()
    except ValueError:pass  # Each milk read reports the current NAS failure; no stale fallback.
    stamp=datetime.now(timezone.utc).isoformat();result={'id':secrets.token_hex(8),'at':stamp,'months':[],'complete':True,'sourceNotes':{'milkFile':s.read('milk-file.json',None),'milkMappings':s.read('milk-mappings.json',{}),'xeroTenant':s.read('xero-tenant.json',{}).get('tenantName'),'freightTypes':s.read('xero-freight-types.json',[]),'freightAccountCode':'220','deductionPolicy':'per-order-weight-once-v2','freightPolicy':'shop-actual-from-'+SHOP_FREIGHT_FROM,'confirmations':s.read('confirmed-inputs.json',{})}}
    for month in selected:
        auto=dict.fromkeys(KEYS);errors=[];detail={}
        try:
            shop=s.shop(month);detail['shop']=shop;errors+=shop['errors']
            if actual(month):auto.update(goods=shop['goods'],deduction='0.00',freight=shop['shipping'])
            else:auto.update({k:shop[k] for k in ('goods','deduction')})
        except Exception:errors.append('麦子数据库读取失败；自动商品收入'+('和运费' if actual(month) else '和扣减')+'不可用')
        for key,fn in [('milk_profit',s.milk),('milk_cost',s.cost)]+([] if actual(month) else [('freight',s.freight)]):
            try:
                value=fn(month)
                if key=='freight':detail['freight']=value;auto[key]=value['value'];errors.extend([value['error']] if value.get('error') else [])
                else:auto[key]=value
            except ValueError as e:errors.append(str(e))
            except Exception:errors.append(LABELS[KEYS.index(key)]+'来源读取失败，本次自动值不可用')
        values,totals=effective(auto)
        result['months'].append({'month':month,'values':values,'totals':totals,'errors':errors,'details':detail})
    result['totals']={k:None if any(m['totals'][k] is None for m in result['months']) else money(sum((number(m['totals'][k]) for m in result['months']),D(0))) for k in ('milk','health','all')}
    result['complete']=result['totals']['all'] is not None
    def display(v):return '$'+v if v is not None else '待补充'
    lines=['收入汇总（NZD）','期间：'+(' / '.join(selected)),'计算时间（新西兰）：'+datetime.fromisoformat(stamp).astimezone(ZoneInfo('Pacific/Auckland')).strftime('%Y-%m-%d %H:%M:%S %Z')]
    for m in result['months']:
        lines+=['',m['month']]
        new=actual(m['month'])
        for k,label in zip(KEYS,LABELS):
            if new and k=='deduction':continue
            lines.append(f"{label if k!='freight' else ('运费（订单实收）' if new else '代理运费')}：{display(m['values'][k]['value'])}")
        lines+=['奶粉总收入（利润 + 成本）：'+display(m['totals']['milk']),'保健品相关收入（'+('商品 + 运费' if new else '商品 − 扣减 + 代理运费')+'）：'+display(m['totals']['health'])]
    lines+=['','期间奶粉总收入：'+display(result['totals']['milk']),'期间保健品相关收入：'+display(result['totals']['health']),'期间合计：'+display(result['totals']['all'])]
    if not result['complete']:lines+=['数据尚未完整，请补齐待补充项后重新计算。']
    lines+=['','取数依据：麦子订单创建月份（新西兰）'+('；运费为订单上客户实付的运费' if any(actual(m) for m in selected) else '')+('；E2 运费按付款月份及实际付款金额，仅 code 220' if not all(actual(m) for m in selected) else '')+'。']
    milk_file=result['sourceNotes']['milkFile']
    if milk_file:
        lines+=['奶粉源文件：'+milk_file['name'],'源文件更新时间：'+milk_file['sourceUpdatedAt'],'上传时间：'+milk_file['uploadedAt']]
    else:lines+=['奶粉源文件：尚未上传。']
    for m in result['months']:
        if m['errors']:lines+=['',m['month']+' 来源读取 / 待核对说明：']+m['errors']
    lines+=['','核对记录：'+result['id'],'仅为收入汇总；由会计核对并申报。']
    names=('January','February','March','April','May','June','July','August','September','October','November','December')
    table=[['月份','Sales-Milk Powder','Sales-Overseas']]
    for m in result['months']:
        y,mo=map(int,m['month'].split('-'))
        table.append([names[mo-1]+'-'+str(y)[-2:],m['totals']['milk'] or '待补充',m['totals']['health'] or '待补充'])
    result['accountantTable']=table
    result['accountantTsv']='\n'.join('\t'.join(row) for row in table)
    result['text']='\n'.join(lines)
    # 读来源（麦子库、Xero、NAS）在锁外进行，免得一次计算挡住开票和定时发送；只有落盘在锁内。
    with s.LOCK:
        snapshots=s.DATA/'snapshots';snapshots.mkdir(exist_ok=True)
        s.save('snapshots/'+result['id']+'.json',result);s.save('last.json',result)
    return jsonify(result)

def annual_source():
    directory=os.environ.get('ANNUAL_NAS_DIR')
    if not directory:raise ValueError('NAS年度原表尚未接入')
    return Path(directory)/'GST RETURN - Annual.xlsx'

@app.get('/api/home-office')
def home_office_view():return home_office.view()

@app.post('/api/home-office')
def home_office_save():
    p=request.get_json();return home_office.save_year(p['year'],p['rows'])

@app.post('/api/home-office/upload')
def home_office_upload():
    import bills
    base=os.environ.get('BILLS_DIR')
    if not base:raise ValueError('账单存档目录未配置')
    kind=request.form.get('kind','');upload=request.files.get('file')
    if upload is None or not (upload.filename or '').lower().endswith('.pdf'):raise ValueError('请上传 PDF 文件')
    raw=upload.read()
    path=bills.save_pdf(base,kind,upload.filename,raw)
    return jsonify(bill_result(kind,raw,f'NAS：Documents/ird-hub/Home Office/{kind}/{path.parent.name}/{path.name}'))

def bill_result(kind,raw,saved):
    import bills
    try:text=bills.extract_text(raw)
    except ValueError as e:text='';note=str(e)
    else:note='' if text.strip() else '这份 PDF 没有可读文字（可能是扫描件），请手动输入金额'
    return {'saved':saved,'month':bills.guess_month(kind,text),'suggest':bills.suggest(kind,text),'lines':bills.amount_lines(text),'note':note}

XERO_DRAFT_NOTE=''
XERO_NO_WRITE_NOTE='开票需要先授权一次开票权限：设置 → Xero 连接 → 重新授权。'

def _invoicing():
    d=s.read('invoicing.json',None) or {}
    return {'contacts':d.get('contacts') or {},'invoices':d.get('invoices') or [],'terms':d.get('terms') or [],'drafts':d.get('drafts') or [],'scheduled':d.get('scheduled') or []}

@app.get('/api/invoice')
def invoice_data():
    import invoicing
    d=_invoicing()
    draft=bool(s.broker_status().get('invoiceWrite'));_tk=_taken()
    return {'contacts':sorted(d['contacts'].values(),key=lambda c:c['name'].lower()),'invoices':d['invoices'][-100:][::-1],'terms':d['terms'],'drafts':d['drafts'],'next':{c['id']:_free_next(invoicing.next_number(c['lastInvoice']),_tk) for c in d['contacts'].values()},'costAccounts':invoicing.COST_ACCOUNTS,'xero':{'contacts':True,'draft':draft,'note':XERO_DRAFT_NOTE if draft else XERO_NO_WRITE_NOTE}}

@app.post('/api/invoice/mainfreight')
def invoice_mainfreight():
    """拖入 Mainfreight 周账单 PDF：解析出运单明细，标出默认不开的（Your Ref 为 TPL、已在以前的发票或定时任务里开过）。只读，不保存文件。"""
    import bills, mainfreight
    upload=request.files.get('file')
    if upload is None or not (upload.filename or '').lower().endswith('.pdf'):raise ValueError('请拖入 Mainfreight 账单 PDF')
    return _mf_mark(mainfreight.parse(bills.extract_text(upload.read())),_invoicing())

mainfreight_ref=re.compile(r'\b[A-Z]{2,5}\d{6,}\b').search

def _mf_mark(out,d):
    """标出默认不开的运单：发票（含待执行的定时发票）的内容或参考里已有该运单号或“Mainfreight Week <周号>”的算已开过；Your Ref 为 TPL 的不开。"""
    out=dict(out,rows=[dict(r) for r in out['rows']])
    text=lambda x:' '.join([str(x.get('reference') or '')]+[str(l.get('description') or '') for l in x.get('lines') or []])
    used=[(x['number'],text(x)) for x in d['invoices']]
    used+=[('定时发送 '+str(j['payload'].get('number') or ''),text(j['payload'])) for j in d['scheduled'] if j['type']=='issue' and j['status'] in ('pending','running')]
    weekly=[(n,t) for n,t in used if out.get('week') and 'Mainfreight Week '+out['week'] in t]
    out['invoiced']=weekly[0][0] if weekly else ''
    # 早期发票只写了周号、没列运单号：这一周全部算已开过；列了运单号的按运单号逐条对
    whole=next((n for n,t in weekly if not mainfreight_ref(t)),None)
    for r in out['rows']:
        hit=whole or next((n for n,t in used if r['ref'] in t),None)
        r['skip']=('已开过 '+hit) if hit else ('Your Ref '+r['yourRef']) if r['yourRef'].upper()=='TPL' else ''
    contact=next((c for c in d['contacts'].values() if c['name'].strip().lower()=='grabme ltd'),None)
    out['contactId']=contact['id'] if contact else ''
    return out

MAIL_CRED=os.environ.get('MAIL_CRED','/secrets/gmail-imap')
MAIL_EVERY=3*3600

def _mail_check():
    """查收 Mainfreight 账单邮件，解析后按周号存进 mainfreight-inbox.json；已存的周不重复解析。"""
    import bills, mailbox, mainfreight
    now=datetime.now(timezone.utc).isoformat(timespec='seconds');found={};err=''
    try:
        got=mailbox.statements(MAIL_CRED)
        if got is None:err='未配置邮箱凭据'
        for m in got or []:
            week=(re.search(r'(\d{6})',m['subject']) or re.search(r'^(\d{6})',m['filename']) or [None,''])[1]
            if not week or week in found:continue
            try:w=mainfreight.parse(bills.extract_text(m['pdf']));week=w['week'] or week;w['error']=''
            except Exception as e:w={'week':week,'rows':[],'error':str(e)}
            w.update(received=m['date'],dismissed=False);found[week]=w
    except Exception as e:err='邮箱查收失败：'+(str(e) or type(e).__name__)[:200]
    with s.LOCK:   # 连邮箱不占锁；合并时已存的周（含已忽略）保持不变
        box=s.read('mainfreight-inbox.json',{'weeks':{}})
        for k,w in found.items():
            if k not in box['weeks']:box['weeks'][k]=dict(w,notified=False)
        box.update(checkedAt=now,error=err);s.save('mainfreight-inbox.json',box)
    _mail_notify()
    return box

def _telegram(text):
    token,chat=os.environ.get('TELEGRAM_BOT_TOKEN',''),os.environ.get('TELEGRAM_CHAT_ID','')
    if not token or not chat:raise RuntimeError('未配置 Telegram')
    data=json.dumps({'chat_id':chat,'text':text,'disable_web_page_preview':True}).encode()
    req=urllib.request.Request('https://api.telegram.org/bot'+token+'/sendMessage',data=data,headers={'Content-Type':'application/json'})
    try:
        with urllib.request.urlopen(req,timeout=20) as r:ok=json.loads(r.read()).get('ok')
    except Exception:ok=False   # 不把带 token 的地址或响应写进错误
    if not ok:raise RuntimeError('Telegram 发送失败')

def _mail_notify():
    """新收到的账单（notified=False）还待开票就发一次 Telegram；发送失败留到下次查收再发；已开过、已忽略的不发。"""
    with s.LOCK:box=s.read('mainfreight-inbox.json',{'weeks':{}});d=_invoicing()
    due=[]
    for k,w in sorted(box['weeks'].items()):
        if w.get('notified',True) or w.get('dismissed'):continue
        if w.get('error'):due.append((k,f'Mainfreight Week {k} 账单到了，但没能自动读取：{w["error"]}'))
        else:
            m=_mf_mark(w,d);left=[r for r in m['rows'] if not r['skip']]
            if m['invoiced'] or not left:due.append((k,None));continue
            total=sum((Decimal(r['incl']) for r in left),Decimal(0))
            due.append((k,f'Mainfreight Week {k} 账单到了：{len(left)} 条待开票，合计 {total:.2f}'))
    sent=[]
    for k,text in due:
        if text:
            try:_telegram(text+'\n'+os.environ.get('APP_ORIGIN','http://localhost:8092').rstrip('/')+'/#invoice')
            except Exception:continue
        sent.append(k)
    if sent:
        with s.LOCK:
            box=s.read('mainfreight-inbox.json',{'weeks':{}})
            for k in sent:
                if k in box['weeks']:box['weeks'][k]['notified']=True
            s.save('mainfreight-inbox.json',box)

@app.get('/api/invoice/mainfreight/inbox')
def invoice_mainfreight_inbox():
    """待开票的 Mainfreight 周账单：未忽略、没有发票写着这一周，且还有既没开过、也不是 TPL 的运单（解析失败的也列出，提示手动处理）。"""
    box=s.read('mainfreight-inbox.json',{'weeks':{}});d=_invoicing();weeks=[]
    for k in sorted(box['weeks']):
        w=box['weeks'][k]
        if w.get('dismissed'):continue
        if w.get('error'):weeks.append(w);continue
        w=_mf_mark(w,d)
        if not w['invoiced'] and any(not r['skip'] for r in w['rows']):weeks.append(w)
    return {'weeks':weeks,'checkedAt':box.get('checkedAt',''),'error':box.get('error','')}

@app.post('/api/invoice/mainfreight/check')
def invoice_mainfreight_check():
    _mail_check();return invoice_mainfreight_inbox()

@app.post('/api/invoice/mainfreight/dismiss')
def invoice_mainfreight_dismiss():
    week=str((request.get_json(silent=True) or {}).get('week') or '')
    with s.LOCK:
        box=s.read('mainfreight-inbox.json',{'weeks':{}})
        if week not in box['weeks']:raise ValueError('没有这一周的账单')
        box['weeks'][week]['dismissed']=True;s.save('mainfreight-inbox.json',box)
    return invoice_mainfreight_inbox()

@app.get('/api/invoice/terms')
def invoice_terms():
    return {'terms':_invoicing()['terms']}

@app.post('/api/invoice/terms')
def invoice_terms_save():
    import invoicing
    clean=invoicing.clean_terms((request.get_json() or {}).get('terms'))
    with s.LOCK:
        d=_invoicing();d['terms']=clean;s.save('invoicing.json',d)
    return {'terms':clean}

@app.post('/api/invoice/contact')
def invoice_contact_save():
    import invoicing
    payload=request.get_json() or {}
    with s.LOCK:
        d=_invoicing();old=d['contacts'].get(str(payload.get('id') or ''))
        if not old and len(d['contacts'])>=invoicing.MAX_CONTACTS:raise ValueError('联系人太多了')
        c=invoicing.clean_contact(payload,old)
        if any(x['name'].lower()==c['name'].lower() and x['id']!=c['id'] for x in d['contacts'].values()):raise ValueError('已有同名联系人')
        d['contacts'][c['id']]=c;s.save('invoicing.json',d)
    return c

@app.post('/api/invoice/contact/delete')
def invoice_contact_delete():
    with s.LOCK:
        d=_invoicing();cid=str((request.get_json() or {}).get('id') or '')
        if cid not in d['contacts']:raise ValueError('找不到这个联系人')
        del d['contacts'][cid];s.save('invoicing.json',d)
    return {'ok':True}

@app.get('/api/invoice/contacts.csv')
def invoice_contacts_csv():
    import invoicing
    from flask import Response
    return Response(invoicing.contacts_csv(_invoicing()['contacts']),mimetype='text/csv; charset=utf-8',headers={'Content-Disposition':'attachment; filename="xero-contacts.csv"'})

@app.post('/api/invoice/xero/contacts')
def invoice_xero_contacts():
    import invoicing
    found=[]
    for page in range(1,21):  # 最多 20 页 × 100 = 2000，共用的 Xero 限额很宝贵
        rows=(s.xero_get('Contacts',{'page':page,'pageSize':100,'where':'ContactStatus=="ACTIVE"'}) or {}).get('Contacts') or []
        found+=rows
        if len(rows)<100:break
    with s.LOCK:
        d=_invoicing();added,updated=invoicing.merge_xero_contacts(d['contacts'],found);s.save('invoicing.json',d)
    return {'downloaded':len(found),'added':added,'updated':updated}

@app.post('/api/invoice/save')
def invoice_save():
    import invoicing
    payload=request.get_json() or {}
    with s.LOCK:
        d=_invoicing();contact=d['contacts'].get(str(payload.get('contactId') or ''))
        if not contact:raise ValueError('请先选择联系人')
        inv=invoicing.clean_invoice(payload,contact)
        _local_dup(d,inv['number'])
        d['invoices'].append(inv);invoicing.remember(contact,inv);s.save('invoicing.json',d)
    return {'invoice':inv,'contact':contact,'next':_free_next(invoicing.next_number(contact['lastInvoice']))}

def _local_dup(d,number):
    """发票号在 Xero 全公司唯一，本地记录也按全公司查重，不分联系人。"""
    hit=next((x for x in d['invoices'] if _numkey(x['number'])==_numkey(number)),None)
    if hit:raise ValueError('发票号 '+number+' 已经用过（'+hit['contactName']+'），请换一个号')

_ORG_NEXT={'at':0.0,'v':''}

def _org_next_number():
    import invoicing
    if time.time()-_ORG_NEXT['at']<60:return _ORG_NEXT['v']
    rows=(s.xero_get('Invoices',{'where':'Type=="ACCREC"','order':'Date DESC','pageSize':100,'summaryOnly':'true'}) or {}).get('Invoices') or []
    _ORG_NEXT.update(at=time.time(),v=invoicing.next_from_xero([r.get('InvoiceNumber') for r in rows]));return _ORG_NEXT['v']

@app.post('/api/invoice/xero/lookup')
def invoice_xero_lookup():
    """选了联系人后：按 Xero 续号，并带回该联系人之前开过的内容（Xero 失败不影响手工开票）。"""
    import invoicing
    cid=str((request.get_json() or {}).get('contactId') or '')
    d=_invoicing();contact=d['contacts'].get(cid) if cid else None
    if cid and not contact:raise ValueError('找不到这个联系人')
    out={'next':'','last':'','added':0,'note':''}
    try:out['next']=_free_next(_org_next_number())
    except Exception as e:out['note']='没能读取 Xero 的发票号：'+(str(e) if isinstance(e,ValueError) else '请稍后重试')
    if contact and contact.get('xeroId'):
        try:
            rows=(s.xero_get('Invoices',{'where':'Type=="ACCREC" AND Contact.ContactID==Guid("'+contact['xeroId']+'")','order':'Date DESC','pageSize':20}) or {}).get('Invoices') or []
            last,items=invoicing.xero_history(rows)
            with s.LOCK:
                d=_invoicing();contact=d['contacts'].get(cid)
                if contact:
                    if last:contact['lastInvoice']=last
                    out['added']=invoicing.merge_templates(contact,items);s.save('invoicing.json',d)
            out['last']=last
        except Exception as e:out['note']=(out['note']+'；' if out['note'] else '')+'没能读取这个联系人在 Xero 的历史发票'
    return out|{'contact':contact}

@app.post('/api/invoice/xero')
def invoice_xero():
    payload=request.get_json() or {}
    # 后台自动核对：请求没带定时，但这张草稿存过定时 → 按草稿的定时登记；那个时间已过则拒绝，绝不悄悄立刻发出
    if not payload.get('scheduleAt') and payload.get('draftId') and payload.get('mode')=='send':
        dr=next((x for x in _invoicing()['drafts'] if x['id']==str(payload['draftId'])),None)
        sa=(dr or {}).get('scheduleAt')
        if sa:
            if datetime.strptime(sa,'%Y-%m-%dT%H:%M').replace(tzinfo=NZ).astimezone(timezone.utc)<=datetime.now(timezone.utc)+timedelta(seconds=30):
                raise ValueError('这张草稿原来设了定时发送（'+sa.replace('T',' ')+' 新西兰时间），现在这个时间已过：请改一个新的定时时间，或清空后再发送')
            payload['scheduleAt']=sa
    if payload.get('scheduleAt'):return _schedule({'type':'issue','payload':payload},payload['scheduleAt'])
    return _issue(payload)

_INFLIGHT=set()
def _numkey(n):return ' '.join(str(n or '').split()).lower()
def _taken(skip_job=None):
    """已被定时任务占着的发票号（Xero 发票号全机构唯一，所以不分联系人）。"""
    d=_invoicing()
    return {_numkey(j['payload'].get('number')) for j in d['scheduled'] if j['type']=='issue' and j['status'] in('pending','running') and j['id']!=skip_job}
def _free_next(num,taken=None):
    """建议的下一个发票号：跳过已被定时任务占用的。"""
    import invoicing
    if taken is None:taken=_taken()
    for _ in range(200):
        if not num or _numkey(num) not in taken:break
        num=invoicing.next_number(num)
    return num

def _issue(payload,dry=False,job_id=None):
    key=_numkey(payload.get('number'))
    with s.LOCK:  # 同一个发票号：不能和别的定时任务、也不能和正在开的另一张同时进行
        if key and key in _taken(job_id):raise ValueError('发票号 '+str(payload.get('number')).strip()+' 已被一个定时发送占用，请换一个号，或先取消那个定时')
        if not dry:
            if key in _INFLIGHT:raise ValueError('发票号 '+str(payload.get('number')).strip()+' 正在开票中，请稍后到开票记录里确认，不要重复开')
            _INFLIGHT.add(key)
    try:return _issue_inner(payload,dry)
    finally:
        if not dry:
            with s.LOCK:_INFLIGHT.discard(key)

def _xero_invoice(number):
    """Xero 里这个销售发票号已有的发票（含作废/删除的：号码仍被占用）；没有返回 None。"""
    num=str(number or '').strip()
    if not num or re.search(r'["\\]',num):raise ValueError('发票号格式不对')
    rows=(s.xero_get('Invoices',{'where':'Type=="ACCREC" AND InvoiceNumber=="'+num+'"','page':1}) or {}).get('Invoices') or []
    return rows[0] if rows else None

def _same_invoice(existing,inv,contact_name):
    """Xero 里已有的发票和这次要开的是不是同一张：联系人、合计、每行内容都一致（作废/删除的不算）。"""
    if str(existing.get('Status')) in ('VOIDED','DELETED'):return False
    if str((existing.get('Contact') or {}).get('Name') or '').strip().casefold()!=contact_name.strip().casefold():return False
    if Decimal(str(existing.get('Total') or '0')).quantize(Decimal('0.01'))!=Decimal(str(inv['total'])).quantize(Decimal('0.01')):return False
    norm=lambda t:' '.join(str(t or '').split()).casefold()
    theirs=sorted(norm(l.get('Description')) for l in existing.get('LineItems') or [])
    ours=sorted(norm(l.get('description')) for l in inv['lines'])
    return theirs==ours

def _new_free_number(skip=()):
    """Xero 和本地都还没用过、也没被定时任务占着的下一个发票号。"""
    import invoicing
    _ORG_NEXT['at']=0
    num=_free_next(_org_next_number());used={x['number'].lower() for x in _invoicing()['invoices']}|{str(x).lower() for x in skip}
    for _ in range(50):
        if num and num.lower() not in used and not _xero_invoice(num):return num
        num=_free_next(invoicing.next_number(num))
    raise ValueError('找不到可用的发票号，请手动换号')

def _issue_inner(payload,dry=False):
    """开票：先在 Xero 建草稿；mode=send 再批准并让 Xero 发邮件。联系人没有就按名称保存为新联系人（建草稿成功后才保存）。dry=只校验不上传（定时发送登记时用）。"""
    import invoicing
    mode=payload.get('mode','manual')
    if mode not in ('manual','send'):raise ValueError('请选择手动发送或直接发送')
    name=' '.join(str(payload.get('contactName') or '').split())
    email=' '.join(str(payload.get('contactEmail') or '').split())
    if email and not re.fullmatch(r'[^@\s]+@[^@\s]+\.[^@\s]+',email):raise ValueError('邮箱格式不对')
    with s.LOCK:
        d=_invoicing();contact=d['contacts'].get(str(payload.get('contactId') or ''))
        if not contact and name:contact=next((c for c in d['contacts'].values() if c['name'].lower()==name.lower()),None)
        new=False
        if not contact:
            if not name:raise ValueError('请先填联系人')
            if len(name)>120:raise ValueError('联系人名称太长')
            contact={'id':secrets.token_hex(6),'name':name,'email':'','lastInvoice':'','xeroId':'','codes':[],'templates':[]};new=True
            if len(d['contacts'])>=invoicing.MAX_CONTACTS:raise ValueError('联系人太多了')
        email=email or contact['email']
        if mode=='send' and not email:raise ValueError('直接发送需要联系人邮箱：请填好邮箱，或选手动发送')
        inv=invoicing.clean_invoice(payload,contact)
        _local_dup(d,inv['number'])
        body=invoicing.xero_draft_body(inv,contact,email);cid=contact['id'];snapshot=dict(contact)
    if dry:return {'dry':True}
    # 发票号在 Xero 已被占用（用户 2026-12-07）：内容一致 = 已经开过，不重复开；内容不一致 = 自动换下一个可用号，按原定计划继续
    renumbered=None
    existing=_xero_invoice(inv['number'])
    if existing:
        if _same_invoice(existing,inv,contact['name']):
            raise ValueError('Xero 里已有内容相同的发票 '+inv['number']+'，没有重复开票，请到 Xero 确认')
        old_no=inv['number'];new_no=_new_free_number(skip=[old_no])
        with s.LOCK:_INFLIGHT.add(_numkey(new_no))
        try:
            inv['number']=new_no;payload=dict(payload,number=new_no)
            inv['note']='原发票号 '+old_no+' 在 Xero 已被其他发票占用，自动改为 '+new_no
            renumbered={'from':old_no,'to':new_no}
            body=invoicing.xero_draft_body(inv,contact,email)
        except Exception:
            with s.LOCK:_INFLIGHT.discard(_numkey(new_no))
            raise
    res=s.broker_draft(body)  # 永远先建草稿
    inv['xero']='draft';inv['xeroId']=res['invoiceId'];inv['xeroUrl']='https://go.xero.com/AccountsReceivable/Edit.aspx?InvoiceID='+res['invoiceId']
    with s.LOCK:  # 草稿一建好就记下来：后面批准或发邮件失败，这个号也已经用掉了
        d=_invoicing();contact=d['contacts'].get(cid)
        if not contact:contact=snapshot;d['contacts'][cid]=contact
        if res.get('contactId') and not contact.get('xeroId'):contact['xeroId']=res['contactId']
        if email:contact['email']=email
        d['invoices'].append(inv);invoicing.remember(contact,inv)
        if payload.get('draftId'):d['drafts']=[x for x in d['drafts'] if x['id']!=str(payload['draftId'])]  # 从草稿开出去：草稿用掉了
        s.save('invoicing.json',d)
    sent=False;approve_error='';email_error=''
    if mode=='send':
        try:s.broker_approve(res['invoiceId']);inv['xero']='approved'
        except ValueError as e:approve_error=str(e)
        if not approve_error:
            try:s.broker_email(res['invoiceId']);sent=True;inv['xero']='sent'
            except ValueError as e:email_error=str(e)
        if inv['xero']!='draft':
            with s.LOCK:
                d=_invoicing()
                for x in d['invoices']:
                    if x['id']==inv['id']:x['xero']=inv['xero']
                s.save('invoicing.json',d)
    _ORG_NEXT['at']=0
    if renumbered:
        with s.LOCK:_INFLIGHT.discard(_numkey(renumbered['to']))
    return {'invoice':inv,'sent':sent,'approveError':approve_error,'emailError':email_error,'contact':contact,'renumbered':renumbered,'next':_free_next(invoicing.next_number(inv['number']))}

NZ=ZoneInfo('Pacific/Auckland')
MAX_SCHEDULED=100

def _schedule(job,when):
    """定时发送：现在只登记（并先校验一遍），到点由后台线程去 Xero 开票/发送。时间按新西兰时间。"""
    import invoicing
    try:at=datetime.strptime(str(when),'%Y-%m-%dT%H:%M').replace(tzinfo=NZ)
    except ValueError:raise ValueError('定时发送的日期时间格式不对')
    at_utc=at.astimezone(timezone.utc)
    if at_utc<=datetime.now(timezone.utc)+timedelta(seconds=30):raise ValueError('定时发送的时间要晚于现在（新西兰时间）')
    if at_utc>datetime.now(timezone.utc)+timedelta(days=366):raise ValueError('定时发送的时间太远了（最多一年）')
    if job['type']=='issue':
        if not s.broker_status().get('invoiceWrite'):raise ValueError(XERO_NO_WRITE_NOTE)
        _issue(job['payload'],dry=True)
    else:
        _send_existing(job['xeroId'],dry=True)
    job={**job,'id':secrets.token_hex(6),'at':at_utc.strftime('%Y-%m-%dT%H:%M:%SZ'),'atNz':at.strftime('%Y-%m-%d %H:%M'),'status':'pending','error':'','created':datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')}
    with s.LOCK:
        d=_invoicing()
        if len(d['scheduled'])>=MAX_SCHEDULED:raise ValueError('定时任务太多了，先取消一些')
        if job['type']=='existing' and any(j.get('xeroId')==job['xeroId'] and j['status'] in('pending','running') for j in d['scheduled']):raise ValueError('这张发票已经有定时发送了')
        if job['type']=='issue':
            pl=job['payload']
            if _numkey(pl.get('number')) in _taken():raise ValueError('发票号 '+str(pl.get('number')).strip()+' 已被一个定时发送占用，请换一个号')  # 锁内再查一次，防两次登记同时进来
            if pl.get('draftId'):d['drafts']=[x for x in d['drafts'] if x['id']!=str(pl['draftId'])]  # 草稿转成定时任务；取消时会还原
        d['scheduled'].append(job);s.save('invoicing.json',d)
    return {'scheduled':True,'job':job}

@app.post('/api/invoice/schedule/cancel')
def invoice_schedule_cancel():
    import invoicing
    jid=str((request.get_json() or {}).get('id') or '')
    with s.LOCK:
        d=_invoicing();job=next((j for j in d['scheduled'] if j['id']==jid),None)
        if not job:raise ValueError('找不到这个定时任务')
        if job['status']=='running':raise ValueError('正在发送中，不能取消')
        if job['status']=='pending' and job['type']=='issue':  # 还没发出：还原成本地草稿
            pl=job['payload']
            try:d['drafts'].append(invoicing.clean_draft({**pl,'id':pl.get('draftId') or '','email':pl.get('contactEmail'),'total':'0'}))
            except ValueError:pass
        d['scheduled']=[j for j in d['scheduled'] if j['id']!=jid];s.save('invoicing.json',d)
    return {'ok':True}

def _run_scheduled():
    now=datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    with s.LOCK:
        d=_invoicing();job=next((j for j in sorted(d['scheduled'],key=lambda j:j['at']) if j['status']=='pending' and j['at']<=now),None)
        if not job:return
        job['status']='running';s.save('invoicing.json',d)
    err='';res=None
    try:res=_issue(dict(job['payload']),job_id=job['id']) if job['type']=='issue' else _send_existing(job['xeroId'])
    except ValueError as e:err=str(e)
    except Exception:err='出错了，请到 Xero 里检查这张发票是否已经建好，不要重复开票'
    if not err and res:err='；'.join(x for x in (res.get('approveError') and '批准没有成功：'+res['approveError'],res.get('emailError') and '邮件没有发出：'+res['emailError']) if x)
    with s.LOCK:
        d=_invoicing()
        if err:
            for j in d['scheduled']:
                if j['id']==job['id']:j['status']='failed';j['error']=err
        else:d['scheduled']=[j for j in d['scheduled'] if j['id']!=job['id']]
        s.save('invoicing.json',d)

def _scheduler_loop():
    with s.LOCK:  # 重启前停在“发送中”的：状态不明，不自动重来，免得重复开票
        d=_invoicing()
        for j in d['scheduled']:
            if j['status']=='running':j['status']='failed';j['error']='服务重启时正在发送，状态不明：请到 Xero 里确认是否已经开出，不要重复开票'
        s.save('invoicing.json',d)
    last_mail=time.time()-MAIL_EVERY+60   # 启动 1 分钟后查一次，之后每 3 小时
    while True:
        try:_run_scheduled()
        except Exception:pass
        if time.time()-last_mail>=MAIL_EVERY:
            last_mail=time.time()
            try:_mail_check()
            except Exception:pass
        time.sleep(20)

if os.environ.get('SCHEDULER','1')=='1' and not os.environ.get('PYTEST_CURRENT_TEST'):threading.Thread(target=_scheduler_loop,daemon=True).start()

@app.get('/api/invoice/history')
def invoice_history():
    import invoicing
    d=_invoicing()
    return {'rows':invoicing.history_rows(d['drafts'],d['invoices'],d['scheduled'])[:1000]}

@app.post('/api/invoice/draft')
def invoice_draft_save():
    import invoicing
    clean=invoicing.clean_draft(request.get_json() or {})
    with s.LOCK:
        d=_invoicing();old=next((x for x in d['drafts'] if x['id']==clean['id']),None)
        if old:d['drafts']=[clean if x['id']==clean['id'] else x for x in d['drafts']]
        else:
            if len(d['drafts'])>=invoicing.MAX_DRAFTS:raise ValueError('草稿太多了，先删掉一些')
            d['drafts'].append(clean)
        s.save('invoicing.json',d)
    # 用户 2026-12-11：草稿填了定时时间，保存即登记定时，到点直接发送（批准并发邮件）；登记不成（缺内容、时间已过等）草稿照样保存，并告诉原因
    if clean['scheduleAt']:
        payload={k:clean[k] for k in ('contactId','contactName','number','date','due','reference','taxMode','total','lines')}
        payload.update(contactEmail=clean['email'],mode='send',draftId=clean['id'])
        try:return {'draft':clean}|_schedule({'type':'issue','payload':payload},clean['scheduleAt'])
        except ValueError as e:return {'draft':clean,'scheduleError':str(e)}
    return {'draft':clean}

@app.post('/api/invoice/draft/delete')
def invoice_draft_delete():
    rid=str((request.get_json() or {}).get('id') or '')
    with s.LOCK:
        d=_invoicing()
        if not any(x['id']==rid for x in d['drafts']):raise ValueError('找不到这份草稿')
        d['drafts']=[x for x in d['drafts'] if x['id']!=rid];s.save('invoicing.json',d)
    return {'ok':True}

@app.post('/api/invoice/send-existing')
def invoice_send_existing():
    body=request.get_json() or {}
    if body.get('scheduleAt'):return _schedule({'type':'existing','xeroId':str(body.get('xeroId') or '')},body['scheduleAt'])
    xid=str(body.get('xeroId') or '')
    if any(j['type']=='existing' and j.get('xeroId')==xid and j['status'] in('pending','running') for j in _invoicing()['scheduled']):
        raise ValueError('这张发票已经设了定时发送，不能再立刻发送：请先在历史页取消定时，或等它到点自己发')
    return _send_existing(xid)

def _send_existing(xid,dry=False):
    """历史页“发送”：Xero 里已有的草稿 → 批准 → 发邮件；已批准但邮件没发出的 → 只补发邮件。"""
    d=_invoicing()
    rec=next((x for x in d['invoices'] if x.get('xeroId')==xid),None)
    if not rec:raise ValueError('找不到这张发票')
    status=rec['xero']
    if status not in ('draft','approved'):raise ValueError('这张发票现在不是待发送状态')
    contact=d['contacts'].get(rec['contactId'])
    if not contact or not contact.get('email'):raise ValueError('没有这个联系人的邮箱：请先在发票页填好邮箱后再发送')
    if dry:return {'dry':True}
    approve_error='';email_error='';sent=False;new=status
    if status=='draft':
        try:s.broker_approve(xid);new='approved'
        except ValueError as e:approve_error=str(e)
    if not approve_error:
        try:s.broker_email(xid);sent=True;new='sent'
        except ValueError as e:email_error=str(e)
    with s.LOCK:
        d=_invoicing()
        for x in d['invoices']:
            if x.get('xeroId')==xid and new!=x.get('xero'):x['xero']=new
        s.save('invoicing.json',d)
    return {'sent':sent,'approveError':approve_error,'emailError':email_error,'email':contact['email']}

@app.get('/login')
def login_page():
    return render_template('login.html',csrf=session['csrf'])

@app.get('/api/auth/status')
def auth_status():
    import passkeys
    d=passkeys.load(s)
    return {'enabled':d['enabled'],'active':passkeys.active(s),'credentials':passkeys.public_list(d),'emergencyOff':os.environ.get('AUTH_DISABLE')=='1','origin':passkeys.rp()[1]}

@app.post('/api/auth/register/options')
def auth_register_options():
    import passkeys
    return passkeys.register_options(session,passkeys.load(s))

@app.post('/api/auth/register/verify')
def auth_register_verify():
    import passkeys
    p=request.get_json() or {}
    with s.LOCK:
        d=passkeys.register_verify(session,passkeys.load(s),p.get('credential') or {},p.get('name'));passkeys.store(s,d)
    return {'credentials':passkeys.public_list(d)}

@app.post('/api/auth/login/options')
def auth_login_options():
    import passkeys
    return passkeys.login_options(session,passkeys.load(s))

@app.post('/api/auth/login/verify')
def auth_login_verify():
    import passkeys
    with s.LOCK:
        d=passkeys.login_verify(session,passkeys.load(s),(request.get_json() or {}).get('credential') or {});passkeys.store(s,d)
    session['auth']=True;session.permanent=True
    return {'ok':True}

@app.post('/api/auth/enable')
def auth_enable():
    import passkeys
    on=bool((request.get_json() or {}).get('enabled'))
    with s.LOCK:
        d=passkeys.load(s)
        if on and not d['credentials']:raise ValueError('先添加至少一个指纹')
        d['enabled']=on;passkeys.store(s,d)
    session['auth']=True  # 刚启用的这个浏览器不会被锁在外面
    return {'enabled':on}

@app.post('/api/auth/delete')
def auth_delete():
    import passkeys
    cid=str((request.get_json() or {}).get('id') or '')
    with s.LOCK:
        d=passkeys.load(s);rest=[c for c in d['credentials'] if c['id']!=cid]
        if len(rest)==len(d['credentials']):raise ValueError('找不到这个指纹')
        if d['enabled'] and not rest:raise ValueError('指纹登入还开着，请先关闭再删除最后一个指纹')
        d['credentials']=rest;passkeys.store(s,d)
    return {'credentials':passkeys.public_list(d)}

@app.post('/api/auth/logout')
def auth_logout():
    session.pop('auth',None);return {'ok':True}

@app.get('/api/home-office/terms')
def home_office_terms():
    import bills
    return s.read('home-terms.json',bills.DEFAULT_TERMS)

@app.post('/api/home-office/terms')
def home_office_terms_save():
    import bills
    clean=bills.clean_terms(request.get_json() or {})
    with s.LOCK:s.save('home-terms.json',clean)
    return clean

@app.post('/api/home-office/terms/read')
def home_office_terms_read():
    import bills
    base=os.environ.get('BILLS_SRC')
    if not base:raise ValueError('NAS 账单文件夹未接入')
    payload=request.get_json() or {};kind=payload.get('kind','')
    if kind not in ('insurance','mortgage'):raise ValueError('未知的条款类型')
    raw=bills.read_source(base,kind,payload.get('name',''))
    text=bills.extract_text(raw)
    return jsonify({'suggest':bills.suggest_terms(kind,text),'note':'' if text.strip() else '这份 PDF 没有可读文字，请手动输入'})

@app.get('/api/home-office/bills')
def home_office_bills():
    import bills
    base=os.environ.get('BILLS_SRC')
    if not base:return {'files':{}}
    return {'files':{k:bills.list_source(base,k) for k in bills.SOURCE_DIRS}}

@app.post('/api/home-office/bills/read')
def home_office_bills_read():
    import bills
    base=os.environ.get('BILLS_SRC')
    if not base:raise ValueError('NAS 账单文件夹未接入')
    payload=request.get_json() or {};kind=payload.get('kind','');name=payload.get('name','')
    if kind not in bills.SOURCE_DIRS:raise ValueError('未知的账单类型')
    raw=bills.read_source(base,kind,name)
    return jsonify(bill_result(kind,raw,f'NAS：Bills/{bills.SOURCE_DIRS[kind]}/{name}'))

@app.get('/api/home-office/export')
def home_office_export():
    year=int(request.args.get('year') or fy_start_year(nz_today())+1)  # 家庭办公室按财年结束年份编号（2026 = 2025/26）
    response=send_file(home_office.export_book(year),mimetype='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',as_attachment=True,download_name=f'Home-office-expense-FY{year-1}-{year}.xlsx')
    response.headers['Cache-Control']='no-store'
    return response

@app.get('/api/history')
def history_income():
    from history_import import read_annual
    return read_annual()

@app.post('/api/annual/fill')
def annual_fill_api():
    """复制文本后自动把最近一次完整计算填进 NAS 年度原表的明细格（用户 2026-12-07）；规则见 annual_fill.py。"""
    import annual_fill
    ident=str((request.get_json() or {}).get('id') or '')
    with s.LOCK:
        last=s.read('last.json',None)
        if not last or last.get('id')!=ident:raise ValueError('已有较新的计算，请重新计算后再复制')
        return jsonify(annual_fill.fill(s.DATA,annual_source(),last))

@app.get('/api/export/annual')
def export_annual():
    from annual_export import annual_book
    year=int(request.args.get('year') or fy_start_year(nz_today()))  # GST 年度按财年开始年份编号（2026 = 2026/27）
    with s.LOCK:output=annual_book(s.DATA,year)
    response=send_file(output,mimetype='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',as_attachment=True,download_name=f'GST-return-FY{year}-{year+1}.xlsx')
    response.headers['Cache-Control']='no-store'
    return response

def autosave_exports():
    """年度 Excel 自动保存到 NAS；当年没有就新建，NAS 年度原表变化后更新。"""
    directory=os.environ.get('EXPORT_DIR')
    if not directory:return {'dir':None,'files':[]}
    from annual_export import annual_book
    from history_import import read_annual
    digest=hashlib.sha256(annual_source().read_bytes()).hexdigest()
    rows=read_annual()['rows'];now=datetime.now(ZoneInfo('Pacific/Auckland'));cur=now.year if now.month>=4 else now.year-1
    years=sorted({cur}|{r['financialYear'] for r in rows.values() if r['financialYear']>=2026})
    state=s.read('export-autosave.json',{});files=[]
    for y in years:
        target=Path(directory)/f'GST-return-FY{y}-{y+1}.xlsx';created=not target.exists()
        if not created and state.get(str(y))==digest:files.append({'name':target.name,'status':'已是最新'});continue
        try:
            with s.LOCK:data=annual_book(s.DATA,y).getvalue()
            tmp=target.with_name('.'+target.name+'.tmp');tmp.write_bytes(data);os.replace(tmp,target)
        except ValueError as e:files.append({'name':target.name,'status':'未保存：'+str(e)});continue
        state[str(y)]=digest;files.append({'name':target.name,'status':'已新建' if created else '已更新'})
    s.save('export-autosave.json',state)
    return {'dir':'NAS：Documents/ird-hub/GST Return','files':files}

@app.post('/api/export/autosave')
def export_autosave():return autosave_exports()

@app.get('/api/internal/tn-purchases')
def internal_tn_purchases():
    """麦子后台专用只读接口：某日期区间内付给上家 TN、科目 211 的银行交易明细。

    只读（Xero Accounting GET via broker），不写任何会计数据，也不返回其他联系人或科目。
    鉴权：请求头 X-Internal-Token 必须等于数据卷里的 shop-broker-key（0600）。
    """
    key_path=s.DATA/'shop-broker-key'
    expected=key_path.read_text().strip() if key_path.exists() else ''
    supplied=request.headers.get('X-Internal-Token','')
    if not expected or not secrets.compare_digest(supplied,expected):
        return jsonify(error='未授权'),401
    try:
        first=datetime.strptime(request.args.get('from',''),'%Y-%m-%d').date()
        last=datetime.strptime(request.args.get('to',''),'%Y-%m-%d').date()
    except ValueError:
        raise ValueError('请提供 from/to 日期，格式 YYYY-MM-DD')
    return jsonify(s.tn_purchases(first,last))  # 只读 Xero，不需要占全局锁

@app.get('/xero/connect')
def connect():
    """授权一律经共用 broker（工资 App）；GST 自己不持有 Xero token。"""
    session['brokerSessionHash']=secrets.token_hex(32)
    data=s.broker_call('/authorize',{'sessionHash':session['brokerSessionHash']})
    session['oauthState']=data['state'];session['oauthAt']=time.time()
    return redirect(data['url'])

@app.get('/xero/callback')
def callback():
    expected=session.pop('oauthState',None);started=session.pop('oauthAt',0)
    if not expected or not secrets.compare_digest(request.args.get('state',''),expected) or time.time()-started>600:raise ValueError('Xero 授权页面过期，请重新连接')
    if request.args.get('error') or not request.args.get('code'):raise ValueError('Xero 授权未完成')
    binding=session.pop('brokerSessionHash',None)
    if not binding:raise ValueError('共用授权会话已过期')
    data=s.broker_call('/callback',{'sessionHash':binding,'state':expected,'code':request.args['code']})
    with s.LOCK:
        s.save('xero-tenant.json',{'tenantId':data['tenantId'],'tenantName':data['tenantName']})
    return redirect('/?xero=connected')

@app.post('/api/xero/freight-types')
def freight_types():
    types=request.get_json()['types']
    if not isinstance(types,list) or not types or not set(types)<=set(['ACCPAYPAYMENT','ACCRECPAYMENT','SPEND','RECEIVE']):raise ValueError('请明确选择付款或银行交易类型')
    with s.LOCK:s.save('xero-freight-types.json',list(set(types)))
    return {'ok':True}


# ---- 首页看板：四块数据各自独立取数，一块失败不影响其他块 ----
PAYROLL_URL=os.environ.get('PAYROLL_URL','http://xero-payroll-helper-web-1:8080')
def nz_today():return datetime.now(ZoneInfo('Pacific/Auckland')).date()
def fy_start_year(day):return day.year if day.month>=4 else day.year-1
def payroll_get(path,timeout):
    with urllib.request.urlopen(PAYROLL_URL+path,timeout=timeout) as r:return json.loads(r.read())
def overview_error(label,error):
    return jsonify({'error':f'{label}暂时无法读取：{error}'}),502

# ---- 工资页：直接嵌入工资服务的页面片段；先给上次的结果，过了 20 秒就在后台更新 ----
PAYROLL_ORIGIN='https://docker.tail24acbd.ts.net:8445'   # 工资服务只接受这个 Origin 的提交；这里是 gst 服务端代用户转发，用户已通过本页的登录与 CSRF 校验
PR_FRESH=20
_PR={};_PR_BUSY=set();_PR_LOCK=threading.Lock()
def _pr_fetch(view):
    with urllib.request.urlopen(PAYROLL_URL+'/?fragment=1&view='+view,timeout=40) as r:html=r.read().decode('utf-8')
    with _PR_LOCK:_PR[view]=(time.time(),html);_PR_BUSY.discard(view)
    return html
def _pr_refresh(view):
    try:_pr_fetch(view)
    except Exception:
        with _PR_LOCK:_PR_BUSY.discard(view)
def payroll_post(path,body):
    req=urllib.request.Request(PAYROLL_URL+path,data=json.dumps(body).encode(),headers={'Content-Type':'application/json','Origin':PAYROLL_ORIGIN},method='POST')
    try:
        with urllib.request.urlopen(req,timeout=90) as r:return r.status,json.loads(r.read())
    except urllib.error.HTTPError as e:
        try:return e.code,json.loads(e.read())
        except Exception:return e.code,{'message':'工资服务返回了错误'}
    except Exception as e:return 502,{'message':'工资服务暂时无法连接：'+str(e)}

_TC={};_TC_LOCK=threading.Lock()
TC_RETRY=600   # 没找到时，10 分钟内不重复问 Xero；找到了就一直用
@app.get('/api/payroll/transfer-check')
def payroll_transfer_check():
    period=request.args.get('period','');amount=request.args.get('amount','').replace(',','')
    if not re.fullmatch(r'\d{4}-\d{2}-\d{2}',period) or not re.fullmatch(r'\d{1,7}\.\d{2}',amount):return jsonify({'error':'参数无效'}),400
    key=(period,amount)
    with _TC_LOCK:hit=_TC.get(key)
    if hit and (hit[1].get('done') or time.time()-hit[0]<TC_RETRY):return jsonify(hit[1])
    try:
        start=datetime.strptime(period,'%Y-%m-%d').date()-timedelta(days=2)
        rows=s.xero_get('BankTransactions',{'where':f'Date>=DateTime({start.year},{start.month},{start.day})','pageSize':100,'order':'Date DESC'}).get('BankTransactions')
        if not isinstance(rows,list):raise ValueError('Xero 返回数据结构异常')
    except Exception as e:
        return jsonify({'done':False,'error':'暂时无法向 Xero 核对：'+(str(e) if isinstance(e,ValueError) else '请稍后重试')})
    want=Decimal(amount);out={'done':False}
    for r in rows:
        try:total=Decimal(str(r.get('Total')))
        except Exception:continue
        if r.get('Type')=='SPEND' and r.get('Status')=='AUTHORISED' and r.get('IsReconciled') is True and total==want:
            out={'done':True,'date':str(r.get('DateString') or r.get('Date'))[:10],'contact':(r.get('Contact') or {}).get('Name') or ''};break
    with _TC_LOCK:_TC[key]=(time.time(),out)
    return jsonify(out)

@app.get('/api/payroll/fragment')
def payroll_fragment():
    view=request.args.get('view')
    if view not in ('cycle','bonus','week'):return jsonify({'error':'无效的页面'}),400
    with _PR_LOCK:
        hit=_PR.get(view);start=bool(hit) and time.time()-hit[0]>PR_FRESH and view not in _PR_BUSY
        if start:_PR_BUSY.add(view)
    if hit:
        if start:threading.Thread(target=_pr_refresh,args=(view,),daemon=True).start()
        return jsonify({'html':hit[1],'age':round(time.time()-hit[0]),'stale':start})
    try:html=_pr_fetch(view)
    except Exception as e:return jsonify({'error':'工资服务暂时无法读取：'+str(e)}),502
    return jsonify({'html':html,'age':0,'stale':False})

@app.post('/api/payroll/draft')
def payroll_draft():
    bonus=(request.get_json(silent=True) or {}).get('bonus')
    if not isinstance(bonus,str):return jsonify({'message':'缺少 bonus'}),400
    code,d=payroll_post('/api/draft',{'bonus':bonus})
    with _PR_LOCK:_PR.clear()
    return jsonify(d),code

@app.post('/api/payroll/transfer-click')
def payroll_transfer_click():
    code,d=payroll_post('/api/transfer-click',{})
    with _PR_LOCK:_PR.clear()
    return jsonify(d),code

@app.get('/api/overview/payroll')
def overview_payroll():
    try:
        d=payroll_get('/api/status',20);w=d.get('workflow') or {};snap=d.get('snapshot') or {}
        return jsonify({'status':w.get('status'),'period':d.get('period'),'liveStatus':(d.get('liveXeroStatus') or {}).get('payRunStatus'),
            'manualCents':snap.get('manualTransferAmountCents',snap.get('bonusNetDeltaCents')),'checkedAt':w.get('lastCheckedAt')})
    except Exception as e:return overview_error('工资状态',e)

@app.get('/api/overview/fy')
def overview_fy():
    try:return jsonify(payroll_get('/api/fy-summaries'+('?refresh=1' if request.args.get('refresh')=='1' else ''),300))
    except Exception as e:return overview_error('本财年工资汇总',e)

@app.get('/api/overview/gst')
def overview_gst():
    try:
        from history_import import read_annual
        today=nz_today();cur=fy_start_year(today);rows=read_annual()['rows']
        first=min([int(k[:4]) if int(k[5:7])>=4 else int(k[:4])-1 for k in rows]+[cur])
        years=[]
        for start in range(first,cur+1):
            months=[f'{start}-{m:02d}' for m in range(4,13)]+[f'{start+1}-{m:02d}' for m in range(1,4)]
            out=[];milk=Decimal(0);health=Decimal(0)
            for m in months:
                r=rows.get(m) or {};a=r.get('milk');b=r.get('health')
                if a is not None:milk+=Decimal(a)
                if b is not None:health+=Decimal(b)
                out.append({'month':m,'milk':a,'health':b})
            filled=sum(1 for r in out if r['milk'] is not None or r['health'] is not None)
            if filled or start==cur:
                years.append({'fyLabel':f'{start}/{str(start+1)[2:]}','fyStart':start,'months':out,'milk':str(milk),'health':str(health),'total':str(milk+health),'filled':filled})
        return jsonify({'years':years})
    except Exception as e:return overview_error('GST Return',e)

@app.get('/api/overview/home')
def overview_home():
    try:
        cur_end=fy_start_year(nz_today())+1;allyears=home_office.view()['years'];fields=home_office.FIELDS;years=[]
        for key in sorted(allyears,key=int):
            end=int(key)
            if end>cur_end:continue
            totals={f:Decimal(0) for f in fields};months=[]
            for r in allyears[key]:
                t=Decimal(0);filled=False
                for f in fields:
                    if r.get(f) is not None:totals[f]+=Decimal(r[f]);t+=Decimal(r[f]);filled=True
                months.append({'month':r['month'],'total':str(t) if filled else None,'values':{f:r.get(f) for f in fields}})
            n=sum(1 for m in months if m['total'] is not None)
            if n or end==cur_end:
                years.append({'fyLabel':f'{end-1}/{str(end)[2:]}','fyStart':end-1,'fields':fields,'totals':{f:str(v) for f,v in totals.items()},'total':str(sum(totals.values())),'months':months,'filled':n})
        return jsonify({'years':years})
    except Exception as e:return overview_error('家庭办公室费用',e)
