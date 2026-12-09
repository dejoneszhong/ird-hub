from datetime import date, datetime, timezone
from decimal import Decimal, ROUND_HALF_UP, ROUND_CEILING, InvalidOperation
from zoneinfo import ZoneInfo
import re

KEYS = ['milk_profit', 'milk_cost', 'goods', 'deduction', 'freight']
LABELS = ['奶粉利润', '奶粉成本', '麦子商品收入', '钱芳扣减', '运费']
# 运费收入口径（用户 2026-12-10）：从该月起 = 订单上客户实付的运费（按下单月份），不再读 E2 运费、不再扣钱芳差价；
# 此前月份（2026-10/11 已申报）保持旧口径：E2 code 220 实际付款 − 钱芳差价。
SHOP_FREIGHT_FROM='2026-12'
D = Decimal

def number(value):
    try: n = D(str(value))
    except (InvalidOperation, ValueError): raise ValueError('金额必须是有效数字')
    if not n.is_finite(): raise ValueError('金额必须是有限数字')
    return n

def money(value): return str(number(value).quantize(D('.01'), rounding=ROUND_HALF_UP))

FIRST_YEAR=2026  # 本工具从 2026 年起使用

def months(start, count):
    """申报期月份列表。年份不写死：从 2026 年起到新西兰当前年份的次年。"""
    m=re.fullmatch(r'(\d{4})-(0[1-9]|1[0-2])', str(start))
    last=datetime.now(ZoneInfo('Pacific/Auckland')).year+1
    if not m or not FIRST_YEAR<=int(m[1])<=last: raise ValueError(f'月份须在 {FIRST_YEAR}-01 至 {last}-12 之间')
    year, month = int(m[1]), int(m[2])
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

def shop_billed_deduction(row,weight,floor_w,fee,mine=D(7),diff=D(2)):
    """钱芳订单运费与“商品重量×费率”对不上时的第二道核对。返回 (扣减金额, 说明, 店里计费重量)；金额为 None 时说明是待核对原因。

    店里的计费重量可以高于商品重量，原因只有两种，都以店里的记录为准、不自己猜：
    - 后台手工改过订单重量（weightOverrideKg）：计费重量 = 改后重量按 0.1kg 进位、最低 1kg；
    - 装箱最低计费：每个箱子至少计 1kg，所以计费重量最多 = 商品件数。
    代买商品按自己的单价另收，单价 0 表示这件不收运费；起步差额算在网站商品上。
    扣减按实际收费记录（用户 2026-12-01）：只算真正按钱芳价 mine（现为 $7/kg）收了运费的重量，每 kg 扣
    diff = 上家价 − 钱芳价（两个价在麦子后台钱芳客户页填；下面说的 $7 即 mine）；
    按 $11 收的部分不扣。同一单里网站商品与代买可以是不同单价，分开算。运费是国际运费，不含 GST。
    """
    specials=[(number(i['unitWeightKg'])*i['quantity'],number(i['customerShippingRate'])) for i in row['special']]
    sp_weight=sum((w for w,_ in specials),D(0))
    sp_fee=sum((number(money(w*r)) for w,r in specials),D(0))
    stored=row.get('standardShippingFee')
    std=number(stored) if stored not in (None,'') else fee-sp_fee
    def mismatch(low=None,high=None):
        """待核对提示：写明重量、运费和具体对不上的地方。"""
        kg=lambda w:format(D(w).normalize(),'f')+'kg'
        parts=['商品 '+kg(weight)+'（应计费 '+(kg(low) if low==high else kg(low)+'～'+kg(high))+'）' if low is not None else '商品 '+kg(weight),'订单运费 '+money(fee)]
        rates=sorted({number(i['customerShippingRate']) for i in row['special']})
        if any(r==0 for r in rates):parts.append('代买运费单价为 0')
        if fee<=0:parts.append('没有收运费')
        elif std<=0:parts.append('网站商品部分运费为 0')
        elif std+sp_fee!=fee:parts.append('网站部分 '+money(std)+' + 代买部分 '+money(sp_fee)+' 不等于订单运费')
        else:
            if len([r for r in rates if r!=0])>1 or any(r not in (0,mine,11) for r in rates):
                parts.append('代买单价 '+'、'.join(money(r) for r in rates))
            fits=['按 $'+str(r)+' 为 '+kg((std/r+sp_weight).quantize(D('0.001'))) for r in (mine,11)]
            parts.append('运费反算计费重量：'+'，'.join(fits)+('；代买单价 '+'、'.join(money(r) for r in rates if r!=0) if any(r!=0 for r in rates) else ''))
        return '运费对不上：'+'，'.join(parts)
    only_special=not row['normal'] and std==0 and sp_weight>0 and fee>0 and all(r in (mine,11) for _,r in specials)
    if not only_special and (std<=0 or std+sp_fee!=fee):return None,mismatch(floor_w,floor_w),None
    override=row.get('weightOverrideKg')
    if override not in (None,''):
        if number(override)<=0:return None,'后台填写的订单重量无效，需手动核对',None
        low=high=billable(number(override));why='后台改过订单重量'
    else:
        pieces=sum(i['quantity'] for i in row['normal'])+sum(i['quantity'] for i in row['special'])
        low=floor_w;high=max(floor_w,D(pieces));why='装箱最低计费'
    def plain(v):return D(format(v.normalize(),'f'))
    def result(at7,billed):
        if at7==0:return D(0),'原价 $11/kg，不扣减（'+why+'，计费 '+str(billed)+'kg）',billed
        shown=plain(at7.quantize(D('0.001')))
        return number(money(at7*diff)),'$'+str(plain(mine))+'/kg，'+why+'：店里计费 '+str(billed)+'kg，其中按 $'+str(plain(mine))+' 收费 '+str(shown)+'kg × '+money(diff),billed
    if only_special:
        # 整单只有代买：起步差额按各行重量加权的单价收（商城 composeShippingFees），$7 部分按重量占比算
        raw=sum((w*r for w,r in specials),D(0))
        billed=plain((fee*sp_weight/raw).quantize(D('0.1')))
        if low<=billed<=high and abs(billed*raw/sp_weight-fee)<=D('0.01'):
            return result(billed*sum((w for w,r in specials if r==mine),D(0))/sp_weight,billed)
        return None,mismatch(low,high),None
    for rate in (mine,11):                            # 网站商品的费率
        kg=std/rate                                   # 网站商品按这个费率收了多少 kg
        if kg*1000!=(kg*1000).to_integral_value():continue
        billed=plain(kg+sp_weight);kg=plain(kg)
        if billed*10!=(billed*10).to_integral_value() or not low<=billed<=high:continue
        if any(r not in (0,mine,11) for _,r in specials):continue
        at7=(kg if rate==mine else D(0))+sum((w for w,r in specials if r==mine),D(0))
        return result(plain(at7),billed)
    return None,mismatch(low,high),None

# 麦子后台钱芳客户页没填过时的默认值：钱芳 7、上家 9（用户 2026-12-01：历史也一律按差价 2）
DEFAULT_QIANFANG_RATES=[{'from':'1970-01-01T00:00:00.000Z','customerRate':7,'agentRate':9}]

def qianfang_rate_at(rates,created_at):
    """按订单下单时间（UTC）取价，返回 (钱芳价, 差价)。"""
    rates=sorted(rates or DEFAULT_QIANFANG_RATES,key=lambda r:r['from'])
    chosen=rates[0]
    for r in rates:
        if r['from'][:19]<=str(created_at or '9999')[:19]:chosen=r
    mine=number(str(chosen['customerRate']))
    return mine,number(str(chosen['agentRate']))-mine

def order_figures(rows,rates=None,deduct=True):
    """deduct=False（运费按实收的月份）：不算钱芳扣减，另返回订单实收运费合计 shipping。"""
    goods=D(0); deduction=D(0); shipping=D(0); details=[]; goods_errors=[]; deduction_errors=[]
    for row in rows:
        detail=dict(row)
        if str(row['orderNo']).upper().startswith('MILK-'):
            # 奶粉直邮单是人民币单，利润单独按纽币实收取数，不能混入麦子商品收入。
            detail['excluded']='奶粉直邮单（利润单独取数）';detail['deduction']='0.00';details.append(detail);continue
        if row['status']=='CANCELLED':
            detail['excluded']='取消订单';detail['deduction']='0.00';details.append(detail);continue
        goods+=number(row['subtotal']);shipping+=number(row['shippingFee'])
        if any(not i['isFinalized'] for i in row['special']):goods_errors.append(row['orderNo']+' 代买货值尚未完善')
        weight=sum((number(i['weight'])*i['quantity'] for i in row['normal']),D(0))+sum((number(i['unitWeightKg'])*i['quantity'] for i in row['special']),D(0))
        charged=billable(weight) if weight>0 else D(0)
        detail.update(actualWeight=str(weight),billableWeight=str(charged),deduction='0.00',rateDecision='非钱芳')
        if not deduct:detail['rateDecision']='运费按实收'
        elif row['name']=='钱芳':
            fee=number(row['shippingFee']);mine,diff=qianfang_rate_at(rates,row.get('createdAt'));shown_rate=format(mine.normalize(),'f')
            if weight<=0:
                deduction_errors.append(row['orderNo']+' 重量缺失');detail['rateDecision']='待核对';detail['deduction']=None
            elif fee==number(money(charged*mine)) and all(number(i['customerShippingRate'])==mine for i in row['special']):
                # Order weight is authoritative. Multiple waybills do not multiply the weight/minimum.
                amount=number(money(charged*diff));deduction+=amount;detail['deduction']=money(amount);detail['rateDecision']='$'+shown_rate+'/kg，按本订单重量计一次 × '+money(diff)
            elif fee==number(money(charged*11)) and all(number(i['customerShippingRate'])==11 for i in row['special']):detail['rateDecision']='原价 $11/kg，不扣减'
            else:
                # 商品重量对不上运费时，再按店里的实际计费方式（后台改重量 / 装箱最低计费 / 代买不收运费）核一遍。
                amount,note,billed=shop_billed_deduction(row,weight,charged,fee,mine,diff)
                if amount is None:
                    deduction_errors.append(row['orderNo']+' '+note);detail['rateDecision']='待核对';detail['deduction']=None
                else:
                    deduction+=amount;detail['deduction']=money(amount);detail['rateDecision']=note;detail['billableWeight']=str(billed)
        details.append(detail)
    return {'goods':None if goods_errors else money(goods),'shipping':None if goods_errors else money(shipping),'deduction':None if deduction_errors else money(deduction),'goodsCandidate':money(goods),'deductionCandidate':money(deduction),'errors':goods_errors+deduction_errors,'orders':details}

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

def effective(auto):
    """各项取自动值并算合计；任一项缺数（None）时相关合计为 None（待补充），不当作 0。手动值功能已于 2026-11-10 取消。"""
    out={k:{'auto':auto.get(k),'value':auto.get(k)} for k in KEYS}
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
