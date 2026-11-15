import os, re, json, hashlib, threading, time, secrets, base64
from pathlib import Path
from datetime import datetime, timezone, timedelta
from decimal import Decimal
import requests
from openpyxl import load_workbook
from core import *

DATA=Path(os.environ.get('DATA_DIR','./data'));DATA.mkdir(parents=True,exist_ok=True)
LOCK=threading.RLock()

def read(name, default):
    p=DATA/name
    return json.loads(p.read_text()) if p.exists() else default

def save(name,value):
    p=DATA/name;temp=p.with_suffix('.tmp')
    temp.write_text(json.dumps(value,ensure_ascii=False,indent=2));temp.chmod(0o600);temp.replace(p)

def shop(month):
    import psycopg
    first,end=utc_bounds(month)
    sql='''SELECT jsonb_build_object('orderNo',o."orderNo",'createdAt',o."createdAt",'status',o.status,'subtotal',o.subtotal::text,'shippingFee',o."shippingFee"::text,'standardShippingFee',o."standardShippingFee"::text,'weightOverrideKg',o."weightOverrideKg"::text,'name',c.name,
    'normal',COALESCE((SELECT jsonb_agg(jsonb_build_object('quantity',i.quantity,'weight',i.weight::text)) FROM "OrderItem" i WHERE i."orderId"=o.id),'[]'::jsonb),
    'shipments',COALESCE((SELECT jsonb_agg(jsonb_build_object('trackingNo',s."trackingNo")) FROM "OrderShipment" s WHERE s."orderId"=o.id),'[]'::jsonb),
    'special',COALESCE((SELECT jsonb_agg(jsonb_build_object('quantity',i.quantity,'unitWeightKg',i."unitWeightKg"::text,'customerShippingRate',i."customerShippingRate"::text,'isFinalized',i."isFinalized")) FROM "SpecialPurchaseItem" i WHERE i."orderId"=o.id),'[]'::jsonb))
    FROM "Order" o JOIN "Customer" c ON c.id=o."customerId" WHERE o."createdAt">=%s AND o."createdAt"<%s ORDER BY o."createdAt",o."orderNo"'''
    # Each calculation opens a fresh repeatable-read, read-only transaction. No migrations or writes.
    with psycopg.connect(host=os.environ.get('SHOP_DB_HOST','shop-db'),dbname='shop',user=os.environ.get('SHOP_DB_USER','postgres'),password=os.environ['SHOP_DB_PASSWORD'],connect_timeout=8,options='-c default_transaction_read_only=on -c statement_timeout=15000') as conn:
        conn.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
        rows=[r[0] for r in conn.execute(sql,(first,end)).fetchall()]
    return order_figures(rows)

def sync_nas():
    directory=os.environ.get('MILK_NAS_DIR')
    if not directory:return
    source=Path(directory)/'奶粉发货记录2026.xlsx'
    try:
        before=source.stat();raw=source.read_bytes();after=source.stat()
    except OSError:raise ValueError('NAS 奶粉文件不可读取；本次文件自动值不可用')
    if (before.st_mtime_ns,before.st_size)!=(after.st_mtime_ns,after.st_size):
        raise ValueError('NAS 文件正在更新，请稍后重新读取')
    digest=hashlib.sha256(raw).hexdigest()
    with LOCK:
        if digest==read('milk-file.json',{}).get('sha256'):return
        from io import BytesIO
        from zipfile import ZipFile
        try:
            with ZipFile(BytesIO(raw)) as z:
                if sum(i.file_size for i in z.infolist())>40*1024*1024:raise ValueError()
            wb=load_workbook(BytesIO(raw),read_only=True)
            valid=len(wb.sheetnames)==1 and wb.active.max_row<=20000;wb.close()
            if not valid:raise ValueError()
        except Exception:raise ValueError('NAS Excel 格式无效，本次不使用旧文件自动值')
        archive=DATA/'milk-archive';archive.mkdir(exist_ok=True)
        version=archive/(digest+'.xlsx');version.write_bytes(raw);version.chmod(0o600)
        p=DATA/'milk.xlsx';tmp=DATA/'milk-nas.tmp';tmp.write_bytes(raw);tmp.chmod(0o600);tmp.replace(p)
        save('milk-mappings.json',{})
        save('milk-file.json',{'name':source.name,'source':'NAS OneDrive','sourceUpdatedAt':datetime.fromtimestamp(after.st_mtime,timezone.utc).isoformat(),'uploadedAt':datetime.now(timezone.utc).isoformat(),'sha256':digest,'financialYear':'2026-04 / 2027-03'})

def workbook_preview():
    sync_nas()
    p=DATA/'milk.xlsx'
    if not p.exists():return {'file':None,'cells':[],'mappings':read('milk-mappings.json',{})}
    formulas=load_workbook(p,data_only=False,read_only=True); values=load_workbook(p,data_only=True,read_only=True)
    if len(formulas.sheetnames)!=1:raise ValueError('请上传只有一个工作表的奶粉文件')
    ws=formulas.active;vs=values.active;cells=[]
    if ws.max_row>20000:raise ValueError('工作表超过 20000 行')
    for row in ws.iter_rows(min_col=1,max_col=1):
        c=row[0]
        if c.value is None:continue
        cells.append({'cell':c.coordinate,'value':str(c.value),'cached':str(vs[c.coordinate].value) if vs[c.coordinate].value is not None else None,'isNumber':isinstance(c.value,(int,float)) or c.data_type=='f'})
    formulas.close();values.close()
    return {'file':read('milk-file.json',{}),'cells':cells,'mappings':read('milk-mappings.json',{})}

def milk_shop(month):
    import psycopg
    from core import milk_profit_from_rows
    first,end=utc_bounds(month)
    with psycopg.connect(host=os.environ.get('SHOP_DB_HOST','shop-db'),dbname='shop',user=os.environ.get('SHOP_DB_USER','postgres'),password=os.environ['SHOP_DB_PASSWORD'],connect_timeout=8,options='-c default_transaction_read_only=on -c statement_timeout=15000') as conn:
        conn.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
        has=conn.execute("SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='Order' AND column_name='receivedAmountNzd'").fetchone() is not None
        received='o."receivedAmountNzd"::text' if has else 'NULL'
        rows=conn.execute(f'''SELECT o."orderNo",o.status,o."latipayPaidAt" IS NOT NULL,o."milkCostNzd"::text,{received} FROM "Order" o WHERE o."orderNo" LIKE 'MILK-%%' AND o."createdAt">=%s AND o."createdAt"<%s ORDER BY o."createdAt"''',(first,end)).fetchall()
    return milk_profit_from_rows(rows,has)

def milk(month):
    from core import SHOP_MILK_FROM
    confirmed=read('milk-confirmed-profit.json',{})
    if month in confirmed:return money(confirmed[month])  # 用户亲口确认的奶粉利润（后台记录，不是猜测）
    if month>=SHOP_MILK_FROM:return milk_shop(month)
    sync_nas()
    p=DATA/'milk.xlsx';mapping=read('milk-mappings.json',{}).get(month)
    if not p.exists() or not mapping:raise ValueError('NAS 奶粉发货记录里没有该月份已确认的利润单元格（现有确认：2026-08、2026-09）；11 月起改读特产店')
    formulas=load_workbook(p,data_only=False,read_only=True);values=load_workbook(p,data_only=True,read_only=True)
    total=D(0);selected=set(mapping['cells'])
    if len(selected)!=len(mapping['cells']) or not selected:raise ValueError('单元格为空或重复')
    other={c for m,v in read('milk-mappings.json',{}).items() if m!=month for c in v['cells']}
    if selected&other:raise ValueError('利润单元格已归属其他月份，不能重复计入')
    for ref in selected:
        if not re.fullmatch(r'A[1-9][0-9]{0,4}',ref):raise ValueError('请选择明确的 A 列单元格')
        f=formulas.active[ref];v=values.active[ref].value
        if f.data_type=='f':
            # Conservative: do not combine formula totals and detail rows, including ranges/indirect references.
            if len(selected)>1:raise ValueError('含公式时只能选择一个已缓存的汇总单元格，避免重复累计')
        if isinstance(v,bool) or not isinstance(v,(int,float)):raise ValueError(ref+' 缺少数字或公式缓存；请在 Excel 重新计算并保存，或使用手动值')
        total+=number(v)
    formulas.close();values.close()
    return money(total)

SCOPES='openid offline_access accounting.contacts.read accounting.invoices.read accounting.payments.read accounting.banktransactions.read accounting.reports.profitandloss.read'
SESSION=requests.Session()

def shared_xero():return bool(os.environ.get('XERO_BROKER_URL'))

def broker_call(path, payload=None):
    url=os.environ['XERO_BROKER_URL'].rstrip('/')+path
    key=(DATA/'gst-broker-key').read_text().strip()
    headers={'Authorization':'Bearer '+key,'Accept':'application/json'}
    r=SESSION.get(url,headers=headers,timeout=75) if payload is None else SESSION.post(url,json=payload,headers=headers,timeout=75)
    if not r.ok:
        if r.status_code==409:raise ValueError('请通过共用工资 App 增加 Accounting 只读授权')
        if r.status_code==429:raise ValueError('Xero 请求频率受限，请稍后重新读取；本次自动值未使用旧值')
        raise ValueError('共用 Xero 只读请求失败（HTTP '+str(r.status_code)+'）；请稍后重试，本次未使用旧自动值')
    return r.json()

def broker_draft(payload):
    """向共用 broker 提交“创建 Xero 草稿发票”。broker 只会建 DRAFT；这里把失败原因翻成能直接看懂的话。"""
    url=os.environ['XERO_BROKER_URL'].rstrip('/')+'/invoice-draft'
    key=(DATA/'gst-broker-key').read_text().strip()
    try:r=SESSION.post(url,json=payload,headers={'Authorization':'Bearer '+key,'Accept':'application/json'},timeout=75)
    except requests.RequestException:raise ValueError('请求 Xero 超时或中断，发票可能已经创建：请先到 Xero 里确认；同样内容再点一次开票是安全的，不会重复创建')
    if r.ok:return r.json()
    try:j=r.json()
    except Exception:j={}
    if r.status_code==409:raise ValueError('还没有开票权限：请到“设置 → Xero 连接”重新授权一次')
    if r.status_code==429:raise ValueError('Xero 请求频率受限，请稍后再试；这张发票没有创建')
    if r.status_code==422:raise ValueError('Xero 没有接受这张发票：'+'；'.join(str(m) for m in (j.get('messages') or ['请检查内容'])))
    if r.status_code==400:raise ValueError('发票内容不符合要求，没有发送到 Xero')
    raise ValueError('Xero 暂时没有正常响应（HTTP '+str(r.status_code)+'）。这张发票可能没有创建，请先到 Xero 里确认；同样内容再点一次是安全的，不会重复创建')

def broker_approve(invoice_id):
    """批准 Xero 里的一张销售发票草稿（broker 会先确认它确实是销售草稿）。"""
    url=os.environ['XERO_BROKER_URL'].rstrip('/')+'/invoice-approve'
    key=(DATA/'gst-broker-key').read_text().strip()
    try:r=SESSION.post(url,json={'invoiceId':invoice_id},headers={'Authorization':'Bearer '+key,'Accept':'application/json'},timeout=75)
    except requests.RequestException:raise ValueError('请求 Xero 超时或中断，批准结果不确定：请先到 Xero 里看这张发票有没有被批准')
    if r.ok:return True
    try:j=r.json()
    except Exception:j={}
    if r.status_code==409:raise ValueError('这张发票在 Xero 里已经不是草稿了，没有再批准' if j.get('error')=='NOT_A_SALES_DRAFT' else '还没有开票权限：请到“设置 → Xero 连接”重新授权一次')
    if r.status_code==429:raise ValueError('Xero 请求频率受限，批准没有成功')
    if r.status_code==422:raise ValueError('Xero 没有批准这张发票：'+'；'.join(str(m) for m in (j.get('messages') or ['请到 Xero 里检查'])))
    raise ValueError('Xero 批准没有成功（HTTP '+str(r.status_code)+'）')

def broker_email(invoice_id):
    """让 Xero 把已批准的发票用 Xero 里的邮件模板发给联系人。"""
    url=os.environ['XERO_BROKER_URL'].rstrip('/')+'/invoice-email'
    key=(DATA/'gst-broker-key').read_text().strip()
    try:r=SESSION.post(url,json={'invoiceId':invoice_id},headers={'Authorization':'Bearer '+key,'Accept':'application/json'},timeout=75)
    except requests.RequestException:raise ValueError('请求 Xero 超时或中断，邮件可能已经发出：请先在 Xero 的发票历史里确认，再决定是否手动发送，避免客户收到两封')
    if r.ok:return True
    try:j=r.json()
    except Exception:j={}
    if r.status_code==409:raise ValueError('还没有开票权限：请到“设置 → Xero 连接”重新授权一次')
    if r.status_code==422:raise ValueError('Xero 没能发送邮件：'+'；'.join(str(m) for m in (j.get('messages') or ['请检查联系人邮箱'])))
    raise ValueError('Xero 邮件发送没有成功（HTTP '+str(r.status_code)+'）')

def broker_status():
    try:return broker_call('/status')
    except Exception:return {'shared':True,'authorized':False,'error':'共用 Xero 服务暂不可用'}

def xero_config():
    c=read('xero-config.json',{})
    if not c:raise ValueError('Xero 独立只读授权尚未配置')
    return c

def token_request(payload):
    c=xero_config()
    r=SESSION.post('https://identity.xero.com/connect/token',data=payload,auth=(c['clientId'],c['clientSecret']),timeout=25)
    if not r.ok:raise ValueError('Xero 授权或刷新失败，请重新授权（未读取业务数据）')
    t=r.json();t['expiresAt']=time.time()+t['expires_in'];save('xero-token.json',t);return t

def xero_get(path,params=None,connections=False):
    if shared_xero():
        if connections:raise ValueError('共用连接使用工资助手已确认的公司，无需重新选择公司')
        return broker_call('/read',{'path':path,'params':params or {}})
    with LOCK:
        t=read('xero-token.json',{})
        if not t:raise ValueError('Xero 尚未授权')
        if t['expiresAt']<time.time()+60:t=token_request({'grant_type':'refresh_token','refresh_token':t['refresh_token']})
        headers={'Authorization':'Bearer '+t['access_token'],'Accept':'application/json'}
        if not connections:
            tenant=read('xero-tenant.json',{}).get('tenantId')
            if not tenant:raise ValueError('请先选择 Xero 公司')
            headers['xero-tenant-id']=tenant
        url='https://api.xero.com/connections' if connections else 'https://api.xero.com/api.xro/2.0/'+path
        r=SESSION.get(url,params=params,headers=headers,timeout=25)
        if not r.ok:raise ValueError(f'Xero 只读请求失败 HTTP {r.status_code}；请检查授权范围或稍后重试')
        return r.json()

def paged(path,key,where=None):
    result=[]
    for page in range(1,101):
        params={'page':page,'pageSize':100}
        if where:params['where']=where
        rows=xero_get(path,params).get(key)
        if not isinstance(rows,list):raise ValueError('Xero 返回数据结构异常')
        result.extend(rows)
        if len(rows)<100:return result
    raise ValueError('Xero 超过分页上限，未计算不完整数据')

def xero_date(raw):
    match=re.match(r'/Date\((-?\d+)(?:[+-]\d+)?\)/',str(raw))
    if match:return datetime.fromtimestamp(int(match[1])/1000,timezone.utc).date()
    try:return date.fromisoformat(str(raw)[:10])
    except ValueError:raise ValueError('Xero 日期格式缺失或无法识别')

def freight_codes(document):
    lines=document.get('LineItems')
    if not isinstance(lines,list) or not lines or any(not x.get('AccountCode') for x in lines):
        raise ValueError('E2 单据科目缺失，不能确认 code 220 运费')
    codes=sorted({str(x['AccountCode']) for x in lines})
    if '220' in codes and len(codes)>1:
        raise ValueError('E2 单据同时包含 code 220 与其他科目，付款分摊需核对')
    return codes

def freight(month):
    first,end=bounds(month)
    contacts=paged('Contacts','Contacts','Name="E2 trading ltd"')
    contacts=[c for c in contacts if c.get('Name','').strip().casefold()=='e2 trading ltd']
    if len(contacts)!=1:raise ValueError('E2 trading ltd 联系人不唯一或未找到')
    contact=contacts[0]['ContactID']
    datewhere=f'Date>=DateTime({first.year},{first.month},{first.day})&&Date<DateTime({end.year},{end.month},{end.day})'
    candidates=[];seen=set();invoice_cache={}
    for p in paged('Payments','Payments',datewhere):
        if p.get('Status')!='AUTHORISED':continue
        doc=p.get('Invoice') or {};iid=doc.get('InvoiceID')
        if not iid:continue
        # Payments already supplies invoice contact; fetch full lines only for E2.
        known_contact=(doc.get('Contact') or {}).get('ContactID')
        if known_contact and known_contact!=contact:continue
        if iid not in invoice_cache:
            docs=xero_get('Invoices/'+iid).get('Invoices',[])
            if len(docs)!=1:raise ValueError('付款关联发票无法唯一确认')
            invoice_cache[iid]=docs[0]
        inv=invoice_cache[iid]
        if inv.get('Contact',{}).get('ContactID')!=contact:continue
        d=xero_date(p.get('Date'))
        if not first<=d<end:continue
        if inv.get('CurrencyCode')!='NZD':raise ValueError('E2 付款存在非 NZD 交易，不能直接相加')
        pid=p['PaymentID']
        if pid in seen:raise ValueError('Xero 付款重复')
        seen.add(pid);candidates.append({'id':pid,'date':str(d),'type':p.get('PaymentType'),'amount':money(p['Amount']),'document':inv.get('InvoiceNumber',''),'accountCodes':freight_codes(inv)})
    for b in paged('BankTransactions','BankTransactions',datewhere+f'&&Contact.ContactID==Guid("{contact}")'):
        if b.get('Status')!='AUTHORISED' or b.get('Contact',{}).get('ContactID')!=contact:continue
        d=xero_date(b.get('Date'))
        if not first<=d<end:continue
        if b.get('CurrencyCode')!='NZD':raise ValueError('E2 银行交易存在非 NZD 金额')
        candidates.append({'id':b['BankTransactionID'],'date':str(d),'type':b.get('Type'),'amount':money(b['Total']),'document':b.get('Reference',''),'accountCodes':freight_codes(b)})
    # Selection is deliberately withheld until actual records identify the correct direction/type.
    if any(c['type'] not in ('ACCPAYPAYMENT','ACCRECPAYMENT','SPEND','RECEIVE') for c in candidates):
        raise ValueError('E2 交易包含未识别类型，需核对实际交易后再统计')
    chosen=read('xero-freight-types.json',[])
    if not chosen:return {'value':None,'candidates':candidates,'error':'请根据实际 E2 交易核对并确认纳入的交易类型'}
    if not set(chosen)<=set(['ACCPAYPAYMENT','ACCRECPAYMENT','SPEND','RECEIVE']):raise ValueError('代理运费类型无效')
    included=[x for x in candidates if x['type'] in chosen and x['accountCodes']==['220']]
    return {'value':money(sum((number(x['amount']) for x in included),D(0))),'candidates':candidates,'types':chosen,'error':None}

# 奶粉直邮：付给上家 TN 的采购付款，目前全部记在科目 211「Purchase - Milk Powder」。
# 只读：按日期区间取 BankTransactions，再按联系人 + 状态 + 科目过滤；绝不写入 Xero。
# 用户 2026-10-03 口径：奶粉成本以上家实际付款为准（无 GST，289 就是 289）。
# 查询接口只给麦子后台用（/api/internal/tn-purchases），返回明细而不是只返回合计，
# 让麦子那边能在「发货日 ± 几天」的窗口里人工指定到底对应哪一笔。
TN_CONTACT_ID='d8f09ade-93ca-4667-98e8-a6916d6db7af'
TN_ACCOUNT_CODE='211'

def tn_purchases(first,last):
    if last<first:raise ValueError('结束日期早于开始日期')
    if (last-first).days>31:raise ValueError('查询区间最多 31 天')
    end=last+timedelta(days=1)
    where=f'Date>=DateTime({first.year},{first.month},{first.day})&&Date<DateTime({end.year},{end.month},{end.day})'
    payments=[];skipped=[]
    for b in paged('BankTransactions','BankTransactions',where):
        if (b.get('Contact') or {}).get('ContactID')!=TN_CONTACT_ID:continue
        summary={'id':b.get('BankTransactionID'),'date':str(xero_date(b.get('Date'))),'type':b.get('Type')}
        if b.get('Status')!='AUTHORISED':
            skipped.append({**summary,'reason':'状态为 '+str(b.get('Status'))});continue
        lines=b.get('LineItems')
        codes=sorted({str(x.get('AccountCode')) for x in lines if isinstance(x,dict) and x.get('AccountCode')}) if isinstance(lines,list) else []
        if codes!=[TN_ACCOUNT_CODE]:
            skipped.append({**summary,'reason':'科目 '+('、'.join(codes) if codes else '缺失')+' 不是 '+TN_ACCOUNT_CODE+'，需人工核对'});continue
        if b.get('CurrencyCode')!='NZD':
            skipped.append({**summary,'reason':'币种 '+str(b.get('CurrencyCode'))+' 不是 NZD，不能直接相加'});continue
        day=xero_date(b.get('Date'))
        if not first<=day<=last:continue
        payments.append({'id':b.get('BankTransactionID'),'date':str(day),'amount':money(b.get('Total')),'type':b.get('Type'),'reference':b.get('Reference',''),'accountCodes':codes})
    payments.sort(key=lambda x:(x['date'],str(x['id'])))
    return {'from':str(first),'to':str(last),'contactId':TN_CONTACT_ID,'accountCode':TN_ACCOUNT_CODE,'payments':payments,'skipped':skipped}

def cost(month):
    first,end=bounds(month)
    report=xero_get('Reports/ProfitAndLoss',{'fromDate':str(first),'toDate':str(end-timedelta(days=1)),'standardLayout':'true','paymentsOnly':'false'})
    return report_cost(report)
