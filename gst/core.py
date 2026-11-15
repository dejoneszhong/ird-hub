from datetime import date, datetime, timezone
from decimal import Decimal, ROUND_HALF_UP, ROUND_CEILING, InvalidOperation
from zoneinfo import ZoneInfo
import re

KEYS = ['milk_profit', 'milk_cost', 'goods', 'deduction', 'freight']
LABELS = ['奶粉利润', '奶粉成本', '麦子商品收入', '钱芳扣减', '代理运费']
D = Decimal

def number(value):
    try: n = D(str(value))
    except (InvalidOperation, ValueError): raise ValueError('金额必须是有效数字')
    if not n.is_finite(): raise ValueError('金额必须是有限数字')
    return n

def money(value): return str(number(value).quantize(D('.01'), rounding=ROUND_HALF_UP))

def months(start, count):
    if not re.fullmatch(r'2026-(0[1-9]|1[0-2])|2027-0[1-3]', start): raise ValueError('当前支持2026自然月及2027年1–3月')
    year, month = map(int,start.split('-'))
    if count not in (1,2): raise ValueError('请选择自然月或双月周期')
    if count == 2 and month not in (2,4,6,8,10,12): raise ValueError('双月周期须从 2、4、6、8、10、12 月开始')
    return [f'{year+(month+i-1)//12:04d}-{(month+i-1)%12+1:02d}' for i in range(count)]

def bounds(month):
    y,m=map(int,month.split('-')); end=date(y+(m==12),m%12+1,1)
    first=date(y,m,1)
    return first, end

def utc_bounds(month):
    first,end=bounds(month)
    return tuple(datetime.combine(d,datetime.min.time(),ZoneInfo('Pacific/Auckland')).astimezone(timezone.utc).replace(tzinfo=None) for d in (first,end))

def billable(weight, basis='actual'):
    w=number(weight)
    if w<=0:raise ValueError('运单重量须大于 0')
    if basis not in ('actual','billable'):raise ValueError('重量口径无效')
    if basis=='billable':
        if w<1 or w*10!=(w*10).to_integral_value():raise ValueError('计费重量应至少 1kg，且为 0.1kg 的整数倍')
        return w
    return max(D(1),(w*10).to_integral_value(rounding=ROUND_CEILING)/10)

def shop_billed_deduction(row,weight,floor_w,fee):
    """钱芳订单运费与“商品重量×费率”对不上时的第二道核对。返回 (扣减金额, 说明, 店里计费重量)；金额为 None 时说明是待核对原因。

    店里的计费重量可以高于商品重量，原因只有两种，都以店里的记录为准、不自己猜：
    - 后台手工改过订单重量（weightOverrideKg）：计费重量 = 改后重量按 0.1kg 进位、最低 1kg；
    - 装箱最低计费：每个箱子至少计 1kg，所以计费重量最多 = 商品件数。
    代买商品按自己的单价另收，单价 0 表示这件不收运费；起步差额算在网站商品上。
    扣减只算真正按 $7/kg 收了运费的重量：每 kg 扣 $2.50。
    """
    mismatch='运费为混合费率或与订单重量不一致，需手动核对'
    specials=[(number(i['unitWeightKg'])*i['quantity'],number(i['customerShippingRate'])) for i in row['special']]
    sp_weight=sum((w for w,_ in specials),D(0))
    sp_fee=sum((number(money(w*r)) for w,r in specials),D(0))
    stored=row.get('standardShippingFee')
    std=number(stored) if stored not in (None,'') else fee-sp_fee
    if std<=0 or std+sp_fee!=fee:return None,mismatch,None
    override=row.get('weightOverrideKg')
    if override not in (None,''):
        if number(override)<=0:return None,'后台填写的订单重量无效，需手动核对',None
        low=high=billable(number(override));why='后台改过订单重量'
    else:
        pieces=sum(i['quantity'] for i in row['normal'])+sum(i['quantity'] for i in row['special'])
        low=floor_w;high=max(floor_w,D(pieces));why='装箱最低计费'
    for rate in (7,11):
        kg=std/rate                                   # 网站商品按这个费率收了多少 kg
        if kg*10!=(kg*10).to_integral_value():continue
        billed=D(format((kg+sp_weight).normalize(),'f'));kg=D(format(kg.normalize(),'f'))
        if not low<=billed<=high:continue
        if any(r not in (0,rate) for _,r in specials):continue
        if rate==11:return D(0),'原价 $11/kg，不扣减（'+why+'，计费 '+str(billed)+'kg）',billed
        at7=D(format((kg+sum((w for w,r in specials if r==7),D(0))).normalize(),'f'))
        return number(money(at7*D('2.50'))),'$7/kg，'+why+'：店里计费 '+str(billed)+'kg，其中按 $7 收费 '+str(at7)+'kg',billed
    return None,mismatch,None

def order_figures(rows):
    goods=D(0); deduction=D(0); details=[]; goods_errors=[]; deduction_errors=[]
    for row in rows:
        detail=dict(row)
        if str(row['orderNo']).upper().startswith('MILK-'):
            # 奶粉直邮单是人民币单，利润单独按纽币实收取数，不能混入麦子商品收入。
            detail['excluded']='奶粉直邮单（利润单独取数）';detail['deduction']='0.00';details.append(detail);continue
        if row['status']=='CANCELLED':
            detail['excluded']='取消订单';detail['deduction']='0.00';details.append(detail);continue
        goods+=number(row['subtotal'])
        if any(not i['isFinalized'] for i in row['special']):goods_errors.append(row['orderNo']+' 代买货值尚未完善')
        weight=sum((number(i['weight'])*i['quantity'] for i in row['normal']),D(0))+sum((number(i['unitWeightKg'])*i['quantity'] for i in row['special']),D(0))
        charged=billable(weight) if weight>0 else D(0)
        detail.update(actualWeight=str(weight),billableWeight=str(charged),deduction='0.00',rateDecision='非钱芳')
        if row['name']=='钱芳':
            fee=number(row['shippingFee'])
            if weight<=0:
                deduction_errors.append(row['orderNo']+' 重量缺失');detail['rateDecision']='待核对';detail['deduction']=None
            elif fee==number(money(charged*7)) and all(number(i['customerShippingRate'])==7 for i in row['special']):
                # Order weight is authoritative. Multiple waybills do not multiply the weight/minimum.
                amount=number(money(charged*D('2.50')));deduction+=amount;detail['deduction']=money(amount);detail['rateDecision']='$7/kg，按本订单重量计一次'
            elif fee==number(money(charged*11)) and all(number(i['customerShippingRate'])==11 for i in row['special']):detail['rateDecision']='原价 $11/kg，不扣减'
            else:
                # 商品重量对不上运费时，再按店里的实际计费方式（后台改重量 / 装箱最低计费 / 代买不收运费）核一遍。
                amount,note,billed=shop_billed_deduction(row,weight,charged,fee)
                if amount is None:
                    deduction_errors.append(row['orderNo']+' '+note);detail['rateDecision']='待核对';detail['deduction']=None
                else:
                    deduction+=amount;detail['deduction']=money(amount);detail['rateDecision']=note;detail['billableWeight']=str(billed)
        details.append(detail)
    return {'goods':None if goods_errors else money(goods),'deduction':None if deduction_errors else money(deduction),'goodsCandidate':money(goods),'deductionCandidate':money(deduction),'errors':goods_errors+deduction_errors,'orders':details}

def report_cost(report):
    matches=[]
    def walk(rows):
        for r in rows:
            if r.get('RowType')=='Row':
                cells=r.get('Cells',[])
                if cells and cells[0].get('Value','').strip()=='Purchase - Milk Powder':
                    if len(cells)!=2: raise ValueError('损益表列数不明确，不能猜测成本列')
                    matches.append(cells[1].get('Value'))
            walk(r.get('Rows',[]))
    reports=report.get('Reports',[])
    if len(reports)!=1: raise ValueError('损益表数量不明确')
    walk(reports[0].get('Rows',[]))
    if len(matches)!=1: raise ValueError('未找到唯一 Purchase - Milk Powder 科目，不能视为零')
    return money(matches[0])

def effective(auto, overrides):
    out={}
    for k in KEYS:
        manual=overrides.get(k)
        out[k]={'auto':auto.get(k),'manual':manual,'value':manual if manual is not None else auto.get(k),'source':'手动' if manual is not None else '自动'}
    def total(keys,signs):
        if any(out[k]['value'] is None for k in keys):return None
        return money(sum((number(out[k]['value'])*s for k,s in zip(keys,signs)),D(0)))
    return out, {'milk':total(KEYS[:2],[1,1]),'health':total(KEYS[2:],[1,-1,1]),'all':total(KEYS,[1,1,1,-1,1])}


SHOP_MILK_FROM='2026-11'  # 从该月起奶粉利润读麦子特产店；此前月份仍用 NAS 奶粉发货记录

def milk_profit_from_rows(rows,has_received_column):
    """rows: (orderNo,status,paid,milkCostNzd,receivedAmountNzd)。利润＝纽币实收−纽币成本。
    取消单与未收款单不计；已收款但缺实收或成本时不猜，整月待补充。"""
    errors=[];profit=D(0);paid_orders=[r for r in rows if r[1]!='CANCELLED' and r[2]]
    if paid_orders and not has_received_column:
        raise ValueError('麦子特产店尚未提供纽币实收字段，奶粉利润暂不能自动取数')
    for no,_status,_paid,cost,received in paid_orders:
        if received is None:errors.append(f'{no} 纽币实收待补录')
        elif cost is None:errors.append(f'{no} 纽币成本待补录')
        else:profit+=number(received)-number(cost)
    if errors:raise ValueError('奶粉利润待补充：'+'；'.join(errors))
    return money(profit)
