"""家庭办公室费用：按财年（4月至次年3月）逐月记录，存数据卷 home-office.json。
财年以结束年份命名：2026 = 2025年4月至2026年3月。空白=尚未录入，0 是有效输入。"""
import json, re
from pathlib import Path
from core import money, number
import sources as s

FIELDS=['electric','ev','gas','insurance','mortgage','rates']
FILE='home-office.json'
SEED=Path(__file__).with_name('home_office_seed.json')

def year_months(year):
    return [f'{year-1}-{m:02d}' for m in range(4,13)]+[f'{year}-{m:02d}' for m in range(1,4)]

def check_year(year):
    year=int(year)
    if not 2024<=year<=2040:raise ValueError('财年超出范围')
    return year

def blank(year):return [{'month':m,**{f:None for f in FIELDS}} for m in year_months(year)]

def load():
    with s.LOCK:
        data=s.read(FILE,None)
        if data is None:
            data=json.loads(SEED.read_text()) if SEED.exists() else {}
            s.save(FILE,data)
        return data

def view():
    data=load();years={}
    last=max([2027]+[int(y) for y in data])
    for y in range(2024,last+1):
        saved={r['month']:r for r in data.get(str(y),[])}
        years[str(y)]=[{'month':m,**{f:(saved.get(m) or {}).get(f) for f in FIELDS}} for m in year_months(y)]
    return {'years':years}

def clean_rows(year,rows):
    expect=year_months(year)
    if not isinstance(rows,list) or [r.get('month') for r in rows]!=expect:raise ValueError('月份与财年不匹配')
    out=[]
    for r in rows:
        item={'month':r['month']}
        for f in FIELDS:
            v=r.get(f)
            if v is None or str(v).strip()=='':item[f]=None;continue
            n=number(v)
            if n<0:raise ValueError('金额不能为负数')
            item[f]=money(n)
        out.append(item)
    return out

def save_year(year,rows):
    year=check_year(year);rows=clean_rows(year,rows)
    with s.LOCK:
        data=load();data[str(year)]=rows;s.save(FILE,data)
    return view()

LABELS=['电费','EV charge','煤气','保险','房屋贷款','地税']

def export_book(year):
    """导出所选财年为Excel；金额为数字，空白保持空白，合计用公式。"""
    from io import BytesIO
    from openpyxl import Workbook
    from openpyxl.styles import Font,Alignment
    year=check_year(year);rows=view()['years'][str(year)]
    wb=Workbook();ws=wb.active;ws.title=str(year)
    ws.append([f'家庭办公室费用 · {year}财年（{year-1}年4月至{year}年3月）· NZD'])
    ws.append(['月份']+LABELS+['合计'])
    for i,r in enumerate(rows,start=3):
        ws.append([r['month']]+[None if r[f] is None else float(r[f]) for f in FIELDS]+[f'=SUM(B{i}:G{i})'])
    ws.append(['全年合计']+[f'=SUM({c}3:{c}14)' for c in 'BCDEFGH'])
    ws['A1'].font=Font(bold=True,size=13)
    for c in ws[2]+ws[15]:c.font=Font(bold=True)
    for row in ws.iter_rows(min_row=3,max_row=15,min_col=2,max_col=8):
        for c in row:c.number_format='#,##0.00'
    ws.column_dimensions['A'].width=12
    for c in 'BCDEFGH':ws.column_dimensions[c].width=14
    ws.freeze_panes='B3'
    out=BytesIO();wb.save(out);out.seek(0);return out
