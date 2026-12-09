"""复制文本后把计算结果填进 NAS 年度原表（用户 2026-12-07 要求，恢复此前取消的回填，但只填明细格）。

只写 `GST RETURN - 20xx` 表里对应月份的 I 保健品收入、J 运费收入、K 奶粉成本、L 奶粉收入 四格：
- I = 麦子商品收入 − 钱芳扣减，J = 代理运费，K = 奶粉成本，L = 奶粉利润。
- 原来是空的才填；已有一样的数不动；已有不一样的数不覆盖，整月跳过并说明。
- 只改 zip 里该工作表的 XML（及同步依赖它的缓存值 C、D、G 与 G15 合计），其余条目字节不变；公式不动，workbook 保持整表重算。
- 写之前备份原文件到数据卷；原表正被打开（有 ~$ 锁文件）时不写。
"""
import hashlib,json,os,re,uuid
from datetime import datetime,timezone
from decimal import Decimal as D
from io import BytesIO
from zipfile import ZipFile
import xml.etree.ElementTree as ET
from openpyxl import load_workbook
from core import money,number

NS='http://schemas.openxmlformats.org/spreadsheetml/2006/main'
REL='http://schemas.openxmlformats.org/officeDocument/2006/relationships'
ET.register_namespace('',NS)
Q=lambda t:'{'+NS+'}'+t
COLS=['I','J','K','L']

def month_values(row):
    """一个月的四个要填的数；有缺（None）返回 None。"""
    v={k:row['values'][k]['value'] for k in ('goods','deduction','freight','milk_cost','milk_profit')}
    if any(x is None for x in v.values()):return None
    return {'I':money(number(v['goods'])-number(v['deduction'])),'J':money(number(v['freight'])),'K':money(number(v['milk_cost'])),'L':money(number(v['milk_profit']))}

def plan(raw,snapshot):
    """对照原表给出：能填的月份、已一致的月份、跳过的月份（原因）。"""
    wb=load_workbook(BytesIO(raw),read_only=False,data_only=False)
    fills={};same=[];skipped=[]
    try:
        for row in snapshot['months']:
            month=row['month'];vals=month_values(row)
            if vals is None:skipped.append({'month':month,'reason':'金额未齐全'});continue
            y,m=map(int,month.split('-'));sheet=f'GST RETURN - {y if m>=4 else y-1}'
            if sheet not in wb.sheetnames:skipped.append({'month':month,'reason':'原表没有 '+sheet});continue
            ws=wb[sheet]
            if ws['C2'].value!='Sales-Milk Powder' or ws['D2'].value!='Sales-Overseas':skipped.append({'month':month,'reason':'原表列标题不符'});continue
            found=[r for r in range(3,15) if isinstance(ws.cell(r,2).value,datetime) and ws.cell(r,2).value.strftime('%Y-%m')==month]
            if len(found)!=1:skipped.append({'month':month,'reason':'原表月份找不到'});continue
            r=found[0];cur={c:ws[f'{c}{r}'].value for c in COLS}
            if any(isinstance(x,str) for x in cur.values()):skipped.append({'month':month,'reason':'原表这几格不是数字'});continue
            if all(x is None for x in cur.values()):fills[month]={'sheet':sheet,'row':r,'values':vals,'old':{}};continue
            if all(cur[c] is not None and D(str(cur[c])).quantize(D('0.01'))==D(vals[c]) for c in COLS):same.append(month);continue
            skipped.append({'month':month,'reason':'原表已有不同的数：'+'、'.join(f'{c}{r}={cur[c]}' for c in COLS if cur[c] is not None)+'，没有覆盖'})
    finally:wb.close()
    return fills,same,skipped

def patch(raw,fills):
    """只改对应工作表 XML 里的明细格和依赖它的缓存值。"""
    out=BytesIO()
    with ZipFile(BytesIO(raw)) as src,ZipFile(out,'w') as dst:
        book=ET.fromstring(src.read('xl/workbook.xml'));rels=ET.fromstring(src.read('xl/_rels/workbook.xml.rels'))
        targets={r.attrib['Id']:r.attrib['Target'] for r in rels}
        paths={}
        for s in book.find(Q('sheets')):
            t=targets[s.attrib['{'+REL+'}id']];paths[s.attrib['name']]='xl/'+t if not t.startswith('/') else t.lstrip('/')
        by_sheet={}
        for month,f in fills.items():by_sheet.setdefault(paths[f['sheet']],[]).append(f)
        for item in src.infolist():
            data=src.read(item.filename)
            if item.filename=='xl/workbook.xml':
                calc=book.find(Q('calcPr'))
                if calc is None:calc=ET.SubElement(book,Q('calcPr'))
                calc.attrib['fullCalcOnLoad']='1'
                data=ET.tostring(book,encoding='utf-8',xml_declaration=True)
            if item.filename in by_sheet:
                root=ET.fromstring(data);cells={c.attrib['r']:c for c in root.iter(Q('c'))}
                rows={r.attrib['r']:r for r in root.iter(Q('row'))}
                col_no=lambda ref:sum((ord(ch)-64)*26**i for i,ch in enumerate(reversed(re.match(r'[A-Z]+',ref).group(0))))
                def ensure(ref):
                    if ref in cells:return cells[ref]
                    row=rows.get(re.search(r'\d+',ref).group(0))
                    if row is None:raise ValueError('原表缺少行 '+ref)
                    c=ET.Element(Q('c'),{'r':ref});at=len(row)
                    for k,other in enumerate(row):
                        if col_no(other.attrib['r'])>col_no(ref):at=k;break
                    row.insert(at,c);cells[ref]=c;return c
                def setv(ref,value):
                    c=ensure(ref);c.attrib.pop('t',None)
                    for v in c.findall(Q('v')):c.remove(v)
                    for v in c.findall(Q('is')):c.remove(v)
                    ET.SubElement(c,Q('v')).text=value
                def getv(ref):
                    c=cells.get(ref);v=c.find(Q('v')) if c is not None else None
                    return D(v.text) if v is not None and v.text not in (None,'') else D(0)
                for f in by_sheet[item.filename]:
                    r=f['row']
                    for col in COLS:setv(f'{col}{r}',f['values'][col])
                    c,d=D(f['values']['K'])+D(f['values']['L']),D(f['values']['I'])+D(f['values']['J'])
                    setv(f'C{r}',format(c,'f'));setv(f'D{r}',format(d,'f'))
                    setv(f'G{r}',format(c+d+getv(f'E{r}')+getv(f'F{r}'),'f'))
                total=cells.get('G15')
                if total is not None and total.find(Q('f')) is not None:
                    setv('G15',format(sum((getv(f'G{r}') for r in range(3,15)),D(0)),'f'))
                data=ET.tostring(root,encoding='utf-8',xml_declaration=True)
            dst.writestr(item,data)
    return out.getvalue()

def fill(data,source,snapshot):
    """返回 {filled:[月], same:[月], skipped:[{month,reason}]}；有可填的月份才改文件。"""
    if not snapshot.get('complete'):raise ValueError('数据未完整，没有填入年度表')
    lock_file=source.parent/('~$'+source.name)
    if lock_file.exists():raise ValueError('年度表正在被打开，请关闭后再点复制')
    lock=source.parent/'.gst-annual-fill.lock'
    try:lock.mkdir()
    except FileExistsError:raise ValueError('年度表正在填入，请稍后重试')
    tmp=source.parent/('.gst-annual-'+uuid.uuid4().hex+'.tmp')
    try:
        before=source.stat();raw=source.read_bytes();after=source.stat()
        if (before.st_mtime_ns,before.st_size)!=(after.st_mtime_ns,after.st_size):raise ValueError('年度表正在更新，请稍后重试')
        fills,same,skipped=plan(raw,snapshot)
        if fills:
            digest=hashlib.sha256(raw).hexdigest()
            backup=data/'annual-fill-backups';backup.mkdir(exist_ok=True)
            original=backup/(digest+'.xlsx')
            if not original.exists():original.write_bytes(raw);original.chmod(0o600)
            updated=patch(raw,fills)
            load_workbook(BytesIO(updated),read_only=True).close()   # 能正常打开才替换
            tmp.write_bytes(updated);tmp.chmod(source.stat().st_mode&0o777)
            if hashlib.sha256(source.read_bytes()).hexdigest()!=digest:raise ValueError('年度表在填入期间被修改，请重试')
            os.replace(tmp,source)
            records=data/'annual-fill-records';records.mkdir(exist_ok=True)
            rec=records/(datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S')+'-'+uuid.uuid4().hex[:6]+'.json')
            rec.write_text(json.dumps({'at':datetime.now(timezone.utc).isoformat(),'backup':original.name,'snapshot':snapshot.get('id'),'filled':{m:{'sheet':f['sheet'],'row':f['row'],'values':f['values']} for m,f in fills.items()}},ensure_ascii=False,indent=1));rec.chmod(0o600)
        return {'filled':sorted(fills),'same':sorted(same),'skipped':skipped}
    finally:
        tmp.unlink(missing_ok=True);lock.rmdir()
