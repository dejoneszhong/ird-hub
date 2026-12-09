"""家庭办公室账单：读取 NAS 账单文件夹或上传的 PDF，尽量读出金额。读出的数字只是建议，必须由用户确认后才写入表格。"""
import os,re,time
from datetime import date,timedelta
from pathlib import Path

KINDS={'genesis':'Genesis 电费账单','rates':'地税账单'}
SOURCE_DIRS={'genesis':'Genesis','rates':'Hutt City Council','insurance':'AON Insurance','mortgage':'Home Loan'}  # NAS「Bills」共享里的子文件夹
MONEY=re.compile(r'(?<![\d.])\$\s?(-?\d{1,3}(?:,\d{3})*(?:\.\d{2})|-?\d+\.\d{2})')
MONTHS=['january','february','march','april','may','june','july','august','september','october','november','december']
MON3=[m[:3] for m in MONTHS]

def safe_name(name):
    base=re.sub(r'[^A-Za-z0-9._-]+','_',os.path.basename(name or 'bill.pdf')).strip('._') or 'bill'
    return (base if base.lower().endswith('.pdf') else base+'.pdf')[-80:]

def save_pdf(base,kind,filename,raw):
    if kind not in KINDS:raise ValueError('未知的账单类型')
    if not raw.startswith(b'%PDF'):raise ValueError('这不是有效的 PDF 文件')
    folder=Path(base)/kind/time.strftime('%Y');folder.mkdir(parents=True,exist_ok=True)
    target=folder/(time.strftime('%Y%m%d-%H%M%S-')+safe_name(filename));tmp=target.with_name('.'+target.name+'.tmp')
    tmp.write_bytes(raw);os.replace(tmp,target)
    return target

def list_source(base,kind,limit=6):
    """NAS 账单文件夹里该类账单的 PDF，新的在前。"""
    folder=Path(base)/SOURCE_DIRS[kind]
    if not folder.is_dir():return []
    files=[p for p in folder.iterdir() if p.is_file() and p.suffix.lower()=='.pdf' and not p.name.startswith('.')]
    files.sort(key=lambda p:p.stat().st_mtime,reverse=True)
    return [{'name':p.name,'modified':time.strftime('%Y-%m-%d %H:%M',time.localtime(p.stat().st_mtime))} for p in files[:limit]]

def read_source(base,kind,name):
    if kind not in SOURCE_DIRS:raise ValueError('未知的账单类型')
    if name!=os.path.basename(name) or not name.lower().endswith('.pdf') or name.startswith('.'):raise ValueError('文件名无效')
    path=Path(base)/SOURCE_DIRS[kind]/name
    if not path.is_file():raise ValueError('找不到这份账单')
    raw=path.read_bytes()
    if not raw.startswith(b'%PDF'):raise ValueError('这不是有效的 PDF 文件')
    return raw

def extract_text(raw,max_pages=12):
    from io import BytesIO
    from pypdf import PdfReader
    try:reader=PdfReader(BytesIO(raw))
    except Exception:raise ValueError('PDF 无法读取（可能已加密或损坏）')
    return '\n'.join((p.extract_text() or '') for p in reader.pages[:max_pages])

def amount_lines(text,limit=40):
    out=[];seen=set()
    for line in text.splitlines():
        line=' '.join(line.split())
        found=MONEY.findall(line)
        if not found:continue
        label=MONEY.sub('',line).strip(' :-|')[:70]
        key=(label,tuple(found))
        if key in seen:continue
        seen.add(key);out.append({'label':label,'amounts':[a.replace(',','') for a in found]})
        if len(out)>=limit:break
    return out

def guess_month(kind,text):
    """Genesis：账单覆盖期结束月；地税：发票日期前一天所在月（发票通常月初开、上月底寄出）；其他情况找“Month YYYY”。"""
    if kind=='genesis':
        m=re.search(r'period from\s+\d{1,2}\s+[A-Za-z]{3}\s+\d{4}\s+to\s+\d{1,2}\s+([A-Za-z]{3})\s+(\d{4})',text,re.I)
        if m and m.group(1).lower() in MON3:return f'{m.group(2)}-{MON3.index(m.group(1).lower())+1:02d}'
    if kind=='rates':
        m=re.search(r'Invoice Date:\s*(\d{1,2})/(\d{1,2})/(\d{4})',text,re.I)
        if m:
            d=date(int(m.group(3)),int(m.group(2)),int(m.group(1)))-timedelta(days=1);return f'{d.year}-{d.month:02d}'
    m=re.search(r'\b('+'|'.join(MONTHS)+r')\s+(20\d{2})\b',text,re.I)
    return f'{m.group(2)}-{MONTHS.index(m.group(1).lower())+1:02d}' if m else None

def _num(text,pattern):
    m=re.search(pattern,text,re.I|re.S)
    return m.group(1).replace(',','') if m else None

def suggest(kind,text):
    """按账单版式给出建议值；读不到就留空，不猜。Genesis 的 EV 电价行属于电费，按用户要求整体并入电费。"""
    res={}
    amt=r'\$\s?(-?[\d,]+\.\d{2})'
    if kind=='genesis':
        res['electric']=_num(text,r'Current Electricity Charges\s*'+amt)
        res['gas']=_num(text,r'Current Natural Gas Charges\s*'+amt)
        res['total']=_num(re.sub(r'\(This invoice includes GST of[^)]*\)','',text,flags=re.I),r'Total Amount Due[\s\S]{0,160}?'+amt)
        res['credit']=_num(text,r'Other Transactions\s*'+amt)
    else:
        res['rates']=_num(text,r'Total Due:\s*'+amt)
    return {k:v for k,v in res.items() if v}


# ---------------- 固定费用条款（保险、房贷）----------------
DEFAULT_TERMS={
    'insurance':{'monthly':'303.80','from':'2026-08','recheck':'2027-07-01','source':'Aon 政策变更函 2026-07-20：月保费 304.96 → 303.80，8 月扣款起生效'},
    'mortgage':{'partA':'836.00','partB':'62.00','anchor':'2026-11-06','everyDays':14,'from':'2026-11','recheckA':'2027-08-22','recheckB':'2027-02-22','recheck':'2027-02-22','source':'Westpac 账单 2026-11-10：每两周 836.00（固定至 2027-08-22）；另一部分 62.00（固定至 2027-02-22，用户说明）'},
}
_DATE=re.compile(r'^\d{4}-\d{2}-\d{2}$');_MON=re.compile(r'^\d{4}-(0[1-9]|1[0-2])$');_AMT=re.compile(r'^\d{1,7}(\.\d{1,2})?$')

def _amount(v,label):
    v=str(v if v is not None else '').strip().replace(',','')
    if not _AMT.match(v):raise ValueError(label+'金额格式不对')
    return f'{float(v):.2f}'

def _opt_date(v,label):
    v=str(v or '').strip()
    if v and not _DATE.match(v):raise ValueError(label+'日期格式不对')
    return v

def clean_terms(payload):
    i=payload.get('insurance') or {};m=payload.get('mortgage') or {}
    if not _MON.match(str(i.get('from',''))):raise ValueError('保险的适用月份格式不对')
    if not _MON.match(str(m.get('from',''))):raise ValueError('房贷的适用月份格式不对')
    anchor=str(m.get('anchor','')).strip()
    if not _DATE.match(anchor):raise ValueError('房贷最近一次还款日格式不对')
    every=int(m.get('everyDays') or 14)
    ra=_opt_date(m.get('recheckA'),'房贷主贷款固定到期');rb=_opt_date(m.get('recheckB'),'房贷另一部分固定到期')
    if not 1<=every<=45:raise ValueError('还款间隔天数不合理')
    return {'insurance':{'monthly':_amount(i.get('monthly'),'保险每月'),'from':i['from'],'recheck':_opt_date(i.get('recheck'),'保险复查'),'source':str(i.get('source',''))[:200]},
            'mortgage':{'partA':_amount(m.get('partA'),'房贷主贷款'),'partB':_amount(m.get('partB'),'房贷另一部分'),'anchor':anchor,'everyDays':every,'from':m['from'],'recheckA':ra,'recheckB':rb,'recheck':min([d for d in (ra,rb) if d] or ['']),'source':str(m.get('source',''))[:200]}}

def suggest_terms(kind,text):
    """从最新文件读出条款建议：保险读 Aon 变更函，房贷读 Westpac 账单里的还款记录。读不到就留空。"""
    from datetime import datetime
    if kind=='insurance':
        res={}
        m=re.search(r'Total DD Monthly (?:instalment|premium)\s*\$([\d,]+\.\d{2})',text,re.I)   # 月扣款合计：新旧版变更函都有（新版年保单里 adjusted from 是全年保费，不能用）
        if not m:m=re.search(r'monthly policy premium[^$]{0,60}adjusted from \$([\d,]+\.\d{2}) to \$([\d,]+\.\d{2})',text,re.I|re.S)
        if m:res['monthly']=m.group(m.lastindex).replace(',','')
        m=re.search(r'upcoming\s+([A-Za-z]+)\s+(20\d{2})\s+deduction',text,re.I)
        if m and m.group(1).lower() in MONTHS:res['from']=f'{m.group(2)}-{MONTHS.index(m.group(1).lower())+1:02d}'
        else:
            m=re.search(r'effective from:?\s*(\d{2})/(\d{2})/(20\d{2})',text,re.I)   # 年保单生效日；每月 20 日扣款，21 日起生效的从下个月扣款起算
            if m:
                y,mo,dd=int(m.group(3)),int(m.group(2)),int(m.group(1))
                if dd>20:mo+=1
                if mo>12:y,mo=y+1,1
                res['from']=f'{y}-{mo:02d}'
        if res.get('monthly'):res['source']='Aon 变更函：月保费调整为 '+res['monthly']
        return res
    lines=[' '.join(l.split()) for l in text.splitlines() if l.strip()];rows=[]
    for i,l in enumerate(lines):
        m=re.match(r'(\d{2} [A-Za-z]{3} 20\d{2}) Loan repayment',l)
        if not m:continue
        for j in range(i,min(i+4,len(lines))):
            a=re.fullmatch(r'\$([\d,]+\.\d{2})',lines[j])
            if a:
                try:rows.append((datetime.strptime(m.group(1),'%d %b %Y').date(),a.group(1).replace(',','')))
                except ValueError:pass
                break
    if not rows:return {}
    rows.sort();last_date,last_amt=rows[-1]
    gaps=sorted((rows[k][0]-rows[k-1][0]).days for k in range(max(1,len(rows)-5),len(rows)))
    res={'partA':last_amt,'anchor':last_date.isoformat(),'source':f'Westpac 账单：{last_date.isoformat()} 还款 {last_amt}'}
    if gaps:res['everyDays']=gaps[len(gaps)//2]
    return res
