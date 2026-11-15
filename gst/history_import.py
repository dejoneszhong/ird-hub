"""Import only the two final income columns from the user's annual workbook."""
import hashlib,re
from datetime import datetime,timezone
from io import BytesIO
from openpyxl import load_workbook
from core import money

def parse_history(raw):
    formulas=load_workbook(BytesIO(raw),data_only=False,read_only=True)
    values=load_workbook(BytesIO(raw),data_only=True,read_only=True)
    rows={};skipped=[]
    try:
        for sheet in formulas:
            match=re.fullmatch(r'GST RETURN - (20\d{2})',sheet.title)
            if not match:continue
            year=int(match[1])
            if sheet['C2'].value!='Sales-Milk Powder' or sheet['D2'].value!='Sales-Overseas':raise ValueError('历史表收入列标题不符')
            for r in range(3,15):
                dt=sheet.cell(r,2).value
                if not isinstance(dt,datetime):continue
                month=dt.strftime('%Y-%m')
                if not datetime(year,4,1)<=dt<datetime(year+1,4,1):raise ValueError('历史月份不在财年内')
                if month in rows:raise ValueError('历史月份重复')
                result={}
                for col,key in [('C','milk'),('D','health')]:
                    ref=f'{col}{r}';cell=sheet[ref];cached=values[sheet.title][ref].value
                    # Workbook's future rows contain formulas over entirely empty cells.
                    refs=re.findall(r'\$?([A-Z]+)\$?(\d+)',str(cell.value)) if cell.data_type=='f' else []
                    blank_formula=bool(refs) and all(sheet[f'{c}{n}'].value is None for c,n in refs)
                    result[key]=None if blank_formula or cached is None else money(cached)
                if all(v is None for v in result.values()):skipped.append(month);continue
                rows[month]={**result,'financialYear':year,'sheet':sheet.title,'milkCell':f'C{r}','healthCell':f'D{r}','milkFormula':str(sheet[f'C{r}'].value),'healthFormula':str(sheet[f'D{r}'].value)}
    finally:formulas.close();values.close()
    return {'sourceName':'GST RETURN - Annual.xlsx','sha256':hashlib.sha256(raw).hexdigest(),'importedAt':datetime.now(timezone.utc).isoformat(),'rows':rows,'skippedBlankMonths':skipped}

def read_annual():
    import os
    from pathlib import Path
    directory=os.environ.get('ANNUAL_NAS_DIR')
    if not directory:raise ValueError('NAS年度原表尚未接入')
    source=Path(directory)/'GST RETURN - Annual.xlsx'
    try:
        before=source.stat();raw=source.read_bytes();after=source.stat()
    except OSError:raise ValueError('NAS年度原表不可读取，请检查连接；不使用旧副本')
    if (before.st_mtime_ns,before.st_size)!=(after.st_mtime_ns,after.st_size):raise ValueError('NAS年度原表正在更新，请稍后重试')
    result=parse_history(raw)
    result['sourceName']=source.name;result['source']='NAS年度原表'
    result['sourceUpdatedAt']=datetime.fromtimestamp(after.st_mtime,timezone.utc).isoformat()
    return result
