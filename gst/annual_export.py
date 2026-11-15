"""Yearly income export sourced only from the live NAS annual workbook."""
from io import BytesIO
from openpyxl import Workbook
from openpyxl.styles import Font,PatternFill,Alignment
from core import number
from history_import import read_annual

MONTH_NAMES=('January','February','March','April','May','June','July','August','September','October','November','December')

def annual_book(data,year):
    source=read_annual()
    available={2026}|{r['financialYear'] for r in source['rows'].values()}
    if year not in available:raise ValueError('该财年尚无可导出的数据')
    selected=[f'{year+(m>12):04d}-{(m-1)%12+1:02d}' for m in range(4,16)]
    wb=Workbook();monthly=wb.active;monthly.title='月度收入';periods=wb.create_sheet('双月汇总');notes=wb.create_sheet('原表来源')
    monthly.append([f'{year}年财务年度 GST return · NZD（{year}-04至{year+1}-03）'])
    monthly.append(['唯一来源：NAS GST RETURN - Annual.xlsx。计算结果不会自动纳入，须先由用户填入原表；空白月份不填0。'])
    monthly.append(['月份','Sales-Milk Powder','Sales-Overseas','合计','状态','来源工作表','来源单元格'])
    periods.append(['申报周期','Sales-Milk Powder','Sales-Overseas','合计','数据状态'])
    notes.append(['来源','文件','源文件更新时间','读取时间','SHA256'])
    notes.append([source['source'],source['sourceName'],source['sourceUpdatedAt'],source['importedAt'],source['sha256']])
    notes.append(['数据说明','只读NAS原表C/D两项最终收入，不叠加计算快照或历史导入副本。'])
    notes.append(['申报说明','原表有金额不代表App已核实IRD申报；由会计确认。'])
    amounts={}
    def amount(value):return number(value) if value is not None else '待补充'
    for month in selected:
        y,m=map(int,month.split('-'));label=MONTH_NAMES[m-1]+'-'+str(y)[-2:]
        row=source['rows'].get(month)
        if row:
            totals={'milk':row['milk'],'health':row['health'],'all':None if row['milk'] is None or row['health'] is None else number(row['milk'])+number(row['health'])}
            monthly.append([label,amount(totals['milk']),amount(totals['health']),amount(totals['all']),'原表金额齐全' if totals['all'] is not None else '原表待补充',row['sheet'],row['milkCell']+' / '+row['healthCell']])
        else:
            totals=dict.fromkeys(('milk','health','all'));monthly.append([label,'待补充','待补充','待补充','原表未填写',None,None])
        amounts[month]=totals
    def total(months,key):
        values=[amounts[m][key] for m in months]
        return '待补充' if any(v is None for v in values) else sum((number(v) for v in values),number(0))
    for i in range(0,12,2):
        pair=selected[i:i+2];values=[total(pair,k) for k in ('milk','health','all')]
        periods.append([' / '.join(pair),*values,'待补充' if '待补充' in values else '原表金额齐全'])
    values=[total(selected,k) for k in ('milk','health','all')]
    periods.append(['财年合计',*values,'待补充' if '待补充' in values else '原表金额齐全'])
    monthly.append(['财年合计',*values,'待补充' if '待补充' in values else '原表金额齐全'])
    for ws in wb:
        header=3 if ws==monthly else 1;ws.freeze_panes=f'A{header+1}';ws.auto_filter.ref=f'A{header}:{ws.cell(ws.max_row,ws.max_column).coordinate}'
        for cell in ws[header]:cell.font=Font(bold=True,color='FFFFFF');cell.fill=PatternFill('solid',fgColor='256050')
        for row in ws:
            for cell in row:
                if cell.data_type=='f':cell.data_type='s'
                if isinstance(cell.value,(int,float)) or cell.value.__class__.__name__=='Decimal':cell.number_format='"NZD "#,##0.00'
                cell.alignment=Alignment(vertical='top',wrap_text=True)
        for column in ws.columns:ws.column_dimensions[column[0].column_letter].width=26
    output=BytesIO();wb.save(output);output.seek(0);return output
