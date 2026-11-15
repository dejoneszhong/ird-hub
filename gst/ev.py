"""EV charge：Home Assistant 每天把车库 EV 插座的月度电量（白天/夜间分开）推送过来，
这里只保存电量并按单价给出金额建议；填不填进报表仍由用户在页面上决定。

金额 = (白天电量 × 白天单价 + 夜间电量 × 夜间单价) ÷ 100 × 1.15
单价是 Genesis 账单上的 c/kWh（不含 GST），报表里的电费是含 GST 的账单金额，所以这里也乘 1.15。
"""
import re
from datetime import datetime
from decimal import Decimal, ROUND_HALF_UP, InvalidOperation
from zoneinfo import ZoneInfo
import sources as s

READINGS='ev-readings.json'
RATES='ev-rates.json'
# Genesis 账单 2026-10-27：EV Low Day 31.78 c/kWh、EV Low Night 15.87 c/kWh（不含 GST）
DEFAULT_RATES={'day':'31.78','night':'15.87'}
GST=Decimal('1.15')
_MON=re.compile(r'^\d{4}-(0[1-9]|1[0-2])$')

def _dec(v,label,limit):
    try:n=Decimal(str(v).strip())
    except (InvalidOperation,AttributeError):raise ValueError(label+'不是数字')
    if not n.is_finite() or n<0 or n>limit:raise ValueError(label+'超出范围')
    return n

def rates():
    return s.read(RATES,DEFAULT_RATES)

def save_rates(payload):
    clean={k:format(_dec((payload or {}).get(k),label,Decimal('500')).quantize(Decimal('0.0001')).normalize(),'f') for k,label in (('day','白天单价'),('night','夜间单价'))}
    with s.LOCK:s.save(RATES,clean)
    return view()

def amount(day_kwh,night_kwh,r):
    cents=Decimal(day_kwh)*Decimal(r['day'])+Decimal(night_kwh)*Decimal(r['night'])
    return str((cents/100*GST).quantize(Decimal('0.01'),rounding=ROUND_HALF_UP))

def record(payload):
    """保存一个月的电量。已收到整月数（final）后，不再被“本月至今”的数覆盖。"""
    p=payload or {}
    month=str(p.get('month',''))
    if not _MON.match(month):raise ValueError('月份格式不对')
    day=_dec(p.get('dayKwh'),'白天电量',Decimal('5000'));night=_dec(p.get('nightKwh'),'夜间电量',Decimal('5000'))
    final=p.get('final') is True
    with s.LOCK:
        data=s.read(READINGS,{})
        old=data.get(month)
        if old and old.get('final') and not final:return {'ok':True,'kept':True}
        data[month]={'dayKwh':str(day.quantize(Decimal('0.001'))),'nightKwh':str(night.quantize(Decimal('0.001'))),'final':final,
                     'receivedAt':datetime.now(ZoneInfo('Pacific/Auckland')).strftime('%Y-%m-%d %H:%M')}
        s.save(READINGS,data)
    return {'ok':True}

def view():
    r=rates();out={}
    for month,v in s.read(READINGS,{}).items():
        out[month]={**v,'amount':amount(v['dayKwh'],v['nightKwh'],r)}
    return {'rates':r,'readings':out}
