"""Mainfreight 周账单（Tax Invoice / Statement）PDF → 运单明细，供开票页生成转开给客户的发票（用户 2026-12-10）。

只读解析，不猜：每条运单的含税金额须与不含税 ×1.15 相符，所有运单含税合计须等于账单“This week's GST details”
里的 Charge (incl GST)；任何一处对不上就整份报错，让人手动处理。
"""
import re
from decimal import Decimal, InvalidOperation

REF = re.compile(r'^[A-Z]{2,5}\d{6,}$')            # 运单号，如 FWM64553880
DATE = re.compile(r'^\d{2}/\d{2}$')
BRANCH = re.compile(r'^[A-Z]{3} [A-Z]{3} \d{2}$')   # 如 AKL WGN 02
TAG = re.compile(r'^\[(R|S)\]\s*(.*)$')             # [R] 收件人 / [S] 发件人，后面可跟 Your Ref（如 TPL）
NUM = re.compile(r'^-?\d[\d,]*(\.\d+)?$')


def _dec(s):
    try:
        return Decimal(str(s).replace(',', ''))
    except InvalidOperation:
        raise ValueError('账单金额格式无法识别：' + str(s))


def parse(text):
    """返回 {week, weekEnding, totalIncl, rows:[{date, ref, route, name, yourRef, excl, incl}]}。"""
    tokens = [t.strip() for t in str(text or '').splitlines() if t.strip()]
    if not any('Mainfreight' in t for t in tokens[:20]):
        raise ValueError('这不是 Mainfreight 的账单')
    week = next((m[1] for t in tokens for m in [re.search(r'TRAPRW(\d{6})', t)] if m), '')
    ending = next((tokens[i + 1] for i, t in enumerate(tokens[:-1]) if t == 'Week Ending' and re.match(r'\d{1,2} \w+ \d{4}$', tokens[i + 1])), '')
    rows = []
    for i, t in enumerate(tokens):
        if not REF.match(t) or i == 0 or not DATE.match(tokens[i - 1]):
            continue
        j = i + 1
        route = tokens[j] if j < len(tokens) and BRANCH.match(tokens[j]) else ''
        if route:
            j += 1
        name = []
        your_ref = ''
        while j < len(tokens) and not TAG.match(tokens[j]) and not NUM.match(tokens[j]):
            name.append(tokens[j]); j += 1
        if j < len(tokens) and TAG.match(tokens[j]):
            your_ref = TAG.match(tokens[j])[2].strip(); j += 1
        nums = tokens[j:j + 7]   # 件数、体积、重量、燃油费、燃油比例%、不含税、含税
        if len(nums) != 7 or not nums[4].endswith('%') or not all(NUM.match(x) for x in nums[:4] + nums[5:]):
            raise ValueError('运单 ' + t + ' 的数字列无法识别，请手动开票')
        excl, incl = _dec(nums[5]), _dec(nums[6])
        if abs(excl * Decimal('1.15') - incl) > Decimal('0.02'):
            raise ValueError('运单 ' + t + ' 的含税金额与不含税金额对不上，请手动开票')
        rows.append({'date': tokens[i - 1], 'ref': t, 'route': route, 'name': ' '.join(name), 'yourRef': your_ref,
                     'excl': str(excl), 'incl': str(incl)})
    if not rows:
        raise ValueError('账单里没有找到运单')
    total = ''
    if 'Charge (incl GST)' in tokens:
        k = tokens.index('Charge (incl GST)')
        after = [x for x in tokens[k + 1:k + 6] if NUM.match(x)]
        if len(after) >= 3:
            total = after[2]   # 依次为 excl、GST、incl
    if not total:
        raise ValueError('没有找到账单的含税合计，无法核对，请手动开票')
    if sum((_dec(r['incl']) for r in rows), Decimal(0)) != _dec(total):
        raise ValueError('解析出的运单合计与账单含税合计 ' + total + ' 不一致，请手动开票')
    return {'week': week, 'weekEnding': ending, 'totalIncl': str(_dec(total)), 'rows': rows}
