"""开票页的本地记忆与校验：联系人、发票号、常用开票内容和 code，保存在 gst-data 卷的 invoicing.json。
本模块不直接访问 Xero；与 Xero 的读写由 app.py 经共用 broker 完成。
"""
import re, csv, io, secrets
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP

MAX_CONTACTS = 2000
MAX_TEMPLATES = 50
MAX_CODES = 12
GST_RATE = Decimal('0.15')


def _text(v, label, limit, required=False):
    v = ' '.join(str(v or '').split())
    if required and not v:
        raise ValueError(f'{label}不能为空')
    if len(v) > limit:
        raise ValueError(f'{label}太长（最多 {limit} 个字）')
    return v


def _multiline(v, label, limit, required=False):
    """明细内容：每一行内部空白压成一个空格，空行去掉，行与行之间用换行（Xero 描述里会显示成多行）。"""
    v = '\n'.join(x for x in (' '.join(p.split()) for p in str(v or '').replace('\r', '').split('\n')) if x)
    if required and not v:
        raise ValueError(f'{label}不能为空')
    if len(v) > limit:
        raise ValueError(f'{label}太长（最多 {limit} 个字）')
    return v


MAX_DESC = 500  # 和 broker policy.ts 的行描述上限保持一致


def _tkey(desc):
    """常用内容按描述去重的键：忽略空白和大小写（含换行）。"""
    return ' '.join(str(desc or '').split()).lower()


def _money(v, label, allow_blank=False):
    v = str(v if v is not None else '').strip().replace(',', '')
    if v == '' and allow_blank:
        return ''
    try:
        d = Decimal(v)
    except InvalidOperation:
        raise ValueError(f'{label}金额格式不对')
    if d < 0 or d.as_tuple().exponent < -4:
        raise ValueError(f'{label}金额格式不对')
    return format(d.normalize(), 'f') if d == d.to_integral() else format(d, 'f')


def _code(v):
    v = str(v or '').strip()
    if v and not re.fullmatch(r'[A-Za-z0-9._-]{1,20}', v):
        raise ValueError('code 只能是字母、数字、点、横线或下划线（最多 20 位）')
    return v


def _date(v, label, blank=False):
    v = str(v or '').strip()
    if not v and blank:
        return ''
    if not re.fullmatch(r'\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])', v):
        raise ValueError(f'{label}日期格式不对')
    return v


def next_number(last):
    """INV-0012 -> INV-0013；保留前缀和前导零；没有数字则返回空。"""
    m = re.fullmatch(r'(.*?)(\d+)', str(last or '').strip())
    if not m:
        return ''
    digits = m.group(2)
    return m.group(1) + str(int(digits) + 1).zfill(len(digits))


def clean_template(t):
    return {
        'description': _multiline(t.get('description'), '开票内容', MAX_DESC, True),
        'code': _code(t.get('code')),
        'unitAmount': _money(t.get('unitAmount'), '单价', True),
        'quantity': _money(t.get('quantity') or '1', '数量'),
    }


def clean_contact(c, existing=None):
    existing = existing or {}
    out = {
        'id': existing.get('id') or str(c.get('id') or '') or secrets.token_hex(6),
        'name': _text(c.get('name'), '联系人名称', 120, True),
        'email': _text(c.get('email'), '邮箱', 120),
        'lastInvoice': _text(c.get('lastInvoice'), '上次发票号', 40),
        'xeroId': existing.get('xeroId', ''),
        'codes': [_code(x) for x in (existing.get('codes') or [])][:MAX_CODES],
        'templates': existing.get('templates') or [],
    }
    if out['email'] and not re.fullmatch(r'[^@\s]+@[^@\s]+\.[^@\s]+', out['email']):
        raise ValueError('邮箱格式不对')
    if 'templates' in c:
        seen, tpl = set(), []
        for t in c['templates']:
            t = clean_template(t)
            k = _tkey(t['description'])
            if k not in seen:
                seen.add(k)
                tpl.append(t)
        out['templates'] = tpl[:MAX_TEMPLATES]
    return out


TAX_MODES = ('Exclusive', 'Inclusive', 'NoTax')
Q2 = Decimal('0.01')


def line_amounts(qty, price, disc, gst, mode):
    """一行的金额，规则和页面、Xero 一致：base = 数量×单价×(1-折扣)。
    不含税：net=base，税=net×15%；含税：gross=base，税=gross×15/115；不计税：税 0。返回 (net, tax)。"""
    base = qty * price * (Decimal(100) - disc) / Decimal(100)
    if mode == 'NoTax' or not gst:
        net = base.quantize(Q2, ROUND_HALF_UP)
        return net, Decimal('0.00')
    if mode == 'Inclusive':
        gross = base.quantize(Q2, ROUND_HALF_UP)
        tax = (gross * Decimal(15) / Decimal(115)).quantize(Q2, ROUND_HALF_UP)
        return gross - tax, tax
    net = base.quantize(Q2, ROUND_HALF_UP)
    return net, (net * GST_RATE).quantize(Q2, ROUND_HALF_UP)


# Xero 科目表快照（2026-11-16）：成本/费用类科目不能带销项 GST（OUTPUT2），否则 Xero 会拒收。科目表有变动时更新这里。
COST_ACCOUNTS = {'210': 'Purchases', '211': 'Purchase - Milk Powder', '212': 'Overseas Purchase', '220': 'Freight Cost', '221': 'Direct Overseas Freight Cost', '222': 'Customs Clearance', '250': 'Opening Stock', '252': 'Opening Work in Progress', '259': 'Stock Variance', '260': 'Closing Stock', '262': 'Closing Work in Progress', '285': 'Accident Compensation Levy', '287': 'Accountancy Fees', '289': 'Advertising', '300': 'Bad Debts', '302': 'Bank Charges', '303': 'Body Corporate', '304': 'Credit Card Charges', '310': 'Commission', '313': 'Computer Expenses', '320': "Directors' Fees", '325': 'Donations', '326': 'Entertainment Deductible', '327': 'Entertainment Non Deductible', '329': 'Freight & Courier', '335': 'General Expenses', '336': 'Home Office Costs', '340': 'Insurance', '351': 'Interest on Loans', '353': 'Interest on Overdraft', '359': 'Interest Other', '361': 'Equipment Hire', '376': 'Legal Expenses', '382': 'Licences & Registrations', '384': 'Light Power & Heating', '406': 'Minor Assets', '410': 'Motor Vehicle Expenses', '414': 'Printing & Stationery', '425': 'Office Expense', '440': 'Rates', '441': 'Rent', '450': 'Repairs & Maintenance', '452': 'Resource Material', '454': 'Security', '462': 'Subscriptions', '464': 'Telephone, Tolls & Internet', '469': 'Travel Local', '470': 'Travel Overseas', '473': 'Kiwisaver', '474': 'Wages & Salaries', '475': 'Shareholder Employee Salaries', '476': 'Non-deductible Subsidy Salary', '477': 'Depreciation', '478': 'Loss on Sale of Fixed Assets', '480': 'Tax Expense', '485': 'Non Deductible Expenses', '486': 'Staff Welfare / Employee Benefits', '500': 'Stripe Fees'}


def cost_account_error(code, gst, mode):
    if gst and mode != 'NoTax' and code in COST_ACCOUNTS:
        return f'科目 {code}（{COST_ACCOUNTS[code]}）是成本/费用类科目，不能带销项 GST：请改用收入科目（如 223 Local Freight），或取消这一行的 GST'
    return ''


def clean_invoice(inv, contact):
    mode = inv.get('taxMode') or 'Exclusive'
    if mode not in TAX_MODES:
        raise ValueError('税的算法不对')
    lines = []
    for ln in inv.get('lines') or []:
        desc = _multiline(ln.get('description'), '开票内容', MAX_DESC, True)
        qty = Decimal(_money(ln.get('quantity') or '1', '数量'))
        if qty <= 0:
            raise ValueError('数量要大于 0')
        price = Decimal(_money(ln.get('unitAmount'), '单价'))
        disc = Decimal(_money(ln.get('discount') or '0', '折扣'))
        if disc > 100:
            raise ValueError('折扣不能超过 100%')
        gst = bool(ln.get('gst', True))
        err = cost_account_error(_code(ln.get('code')), gst, mode)
        if err:
            raise ValueError(err)
        net, tax = line_amounts(qty, price, disc, gst, mode)
        lines.append({'description': desc, 'code': _code(ln.get('code')), 'quantity': _money(qty, '数量'),
                      'unitAmount': _money(price, '单价'), 'discount': _money(disc, '折扣'), 'gst': gst, 'net': str(net), 'tax': str(tax)})
    if not lines:
        raise ValueError('至少要有一行开票内容')
    if len(lines) > 100:
        raise ValueError('一张发票最多 100 行')
    sub = sum(Decimal(x['net']) for x in lines)
    tax = sum(Decimal(x['tax']) for x in lines)
    number = _text(inv.get('number'), '发票号', 40, True)
    return {
        'id': secrets.token_hex(6), 'contactId': contact['id'], 'contactName': contact['name'], 'number': number,
        'date': _date(inv.get('date'), '开票'), 'due': _date(inv.get('due'), '到期', True),
        'reference': _text(inv.get('reference'), '参考', 80), 'taxMode': mode, 'lines': lines,
        'subtotal': str(sub), 'gst': str(tax), 'total': str(sub + tax), 'xero': 'local',
    }


def remember(contact, invoice):
    """保存发票后的记忆：发票号、code 的最近使用顺序、常用开票内容（按描述合并）。"""
    contact['lastInvoice'] = invoice['number']
    for ln in invoice['lines']:
        if ln['code']:
            contact['codes'] = ([ln['code']] + [c for c in contact['codes'] if c != ln['code']])[:MAX_CODES]
        key = _tkey(ln['description'])
        tpl = {'description': ln['description'], 'code': ln['code'], 'unitAmount': ln['unitAmount'], 'quantity': ln['quantity']}
        contact['templates'] = [t for t in contact['templates'] if _tkey(t['description']) != key]
        contact['templates'].insert(0, tpl)
    contact['templates'] = contact['templates'][:MAX_TEMPLATES]
    return contact


def contacts_csv(contacts):
    out = io.StringIO()
    w = csv.writer(out)
    w.writerow(['ContactName', 'EmailAddress', 'LastInvoiceNumber', 'NextInvoiceNumber', 'AccountCodes'])
    for c in sorted(contacts.values(), key=lambda x: x['name'].lower()):
        w.writerow([c['name'], c['email'], c['lastInvoice'], next_number(c['lastInvoice']), ' '.join(c['codes'])])
    return '﻿' + out.getvalue()


def merge_xero_contacts(contacts, xero_list):
    """把 Xero 的联系人并进本地：已有的（按 Xero ID，其次按名称）只补 Xero ID 和空邮箱，
    不动发票号、code、常用内容；没有的新增。返回 (新增数, 更新数)。"""
    by_xero = {c['xeroId']: c for c in contacts.values() if c.get('xeroId')}
    by_name = {c['name'].lower(): c for c in contacts.values()}
    added = updated = 0
    for x in xero_list:
        name = ' '.join(str(x.get('Name') or '').split())[:120]
        xid = str(x.get('ContactID') or '')
        if not name or not xid or x.get('ContactStatus', 'ACTIVE') != 'ACTIVE':
            continue
        email = ' '.join(str(x.get('EmailAddress') or '').split())[:120]
        if email and not re.fullmatch(r'[^@\s]+@[^@\s]+\.[^@\s]+', email):
            email = ''
        c = by_xero.get(xid) or by_name.get(name.lower())
        if c:
            changed = False
            if not c.get('xeroId'):
                c['xeroId'] = xid; changed = True
            if email and not c['email']:
                c['email'] = email; changed = True
            updated += 1 if changed else 0
        else:
            if len(contacts) >= MAX_CONTACTS:
                raise ValueError('联系人太多了')
            c = {'id': secrets.token_hex(6), 'name': name, 'email': email, 'lastInvoice': '', 'xeroId': xid, 'codes': [], 'templates': []}
            contacts[c['id']] = c
            by_xero[xid] = c; by_name[name.lower()] = c
            added += 1
    return added, updated


def xero_draft_body(inv, contact, email=''):
    """GST 站的发票 -> broker 的草稿请求。联系人有 Xero ID 就用 ID；没有就给名称（和邮箱），由 Xero 匹配或新建。"""
    import hashlib, json
    body = {'number': inv['number'], 'date': inv['date'], 'taxMode': inv['taxMode'],
            'lines': [dict({'description': ln['description'], 'quantity': float(ln['quantity']), 'unitAmount': float(ln['unitAmount']), 'gst': bool(ln['gst'])},
                           **({'accountCode': ln['code']} if ln['code'] else {}),
                           **({'discount': float(ln['discount'])} if Decimal(ln.get('discount') or '0') > 0 else {})) for ln in inv['lines']]}
    if contact.get('xeroId'):
        body['contactId'] = contact['xeroId']
    else:
        body['contactName'] = contact['name']
        if email:
            body['contactEmail'] = email
    if inv['due']:
        body['dueDate'] = inv['due']
    if inv['reference']:
        body['reference'] = inv['reference']
    # 同样内容重试得到同一个幂等键（Xero 不会重复创建）；内容改了就是新键
    body['idempotencyKey'] = hashlib.sha256(json.dumps(body, sort_keys=True).encode()).hexdigest()[:64]
    return body


def next_from_xero(numbers):
    """从 Xero 最近的销售发票号（新到旧）里推出下一个连续号：
    取最新一张的前缀，在同前缀里找最大数字 +1，保留位数。"""
    parsed = []
    for n in numbers:
        m = re.fullmatch(r'(.*?)(\d+)', str(n or '').strip())
        if m:
            parsed.append((m.group(1), m.group(2)))
    if not parsed:
        return ''
    prefix = parsed[0][0]
    same = [d for p, d in parsed if p == prefix]
    top = max(same, key=lambda d: int(d))
    return prefix + str(int(top) + 1).zfill(len(top))


def xero_history(contact_invoices):
    """某联系人在 Xero 的历史发票 -> (最新发票号, 之前开过的内容)。内容按描述去重，新的在前。"""
    last, seen, items = '', set(), []
    for inv in contact_invoices:
        if not last and inv.get('InvoiceNumber'):
            last = str(inv['InvoiceNumber'])[:40]
        for ln in inv.get('LineItems') or []:
            try:
                desc = _multiline_loose(ln.get('Description'))[:MAX_DESC]
                if not desc or _tkey(desc) in seen:
                    continue
                seen.add(_tkey(desc))
                items.append(clean_template({'description': desc, 'code': ln.get('AccountCode') or '',
                                             'unitAmount': ln.get('UnitAmount') if ln.get('UnitAmount') is not None else '',
                                             'quantity': ln.get('Quantity') or 1}))
            except ValueError:
                continue
    return last, items


def merge_templates(contact, items):
    have = {_tkey(t['description']) for t in contact['templates']}
    added = 0
    for t in items:
        if _tkey(t['description']) not in have and len(contact['templates']) < MAX_TEMPLATES:
            contact['templates'].append(t)
            have.add(_tkey(t['description']))
            added += 1
            if t['code'] and t['code'] not in contact['codes'] and len(contact['codes']) < MAX_CODES:
                contact['codes'].append(t['code'])
    return added


MAX_TERMS = 300
MAX_TERM_DEPTH = 3
MAX_TERM_SIBLINGS = 60


def clean_terms(tree):
    """关联词：最多三级的菜单树。没有下级的节点就是“开票内容”（描述/code/单价/数量/GST），开票页点它加一行。"""
    count = [0]

    def walk(nodes, depth):
        if not isinstance(nodes, list):
            raise ValueError('关联词格式不对')
        if len(nodes) > MAX_TERM_SIBLINGS:
            raise ValueError('同一级最多 60 项')
        out, seen = [], set()
        for n in nodes:
            if not isinstance(n, dict):
                raise ValueError('关联词格式不对')
            count[0] += 1
            if count[0] > MAX_TERMS:
                raise ValueError('关联词最多 300 项')
            name = _text(n.get('name'), '菜单名称', 40, True)
            if name.lower() in seen:
                raise ValueError('同一级里「' + name + '」重复了')
            seen.add(name.lower())
            kids = n.get('children') or []
            node = {'id': re.sub(r'[^0-9a-zA-Z]', '', str(n.get('id') or ''))[:16] or secrets.token_hex(4), 'name': name, 'children': [],
                    'join': 'lines' if n.get('join') == 'lines' else ''}
            if kids:
                if depth >= MAX_TERM_DEPTH:
                    raise ValueError('菜单最多三级')
                node['children'] = walk(kids, depth + 1)
                node['description'] = _text(n.get('description'), '开票内容', 200)
            else:
                node.update({
                    'description': _text(n.get('description'), '开票内容', 200),
                    'code': _code(n.get('code')),
                    'unitAmount': _money(n.get('unitAmount'), '单价', True),
                    'quantity': _money(n.get('quantity') or '1', '数量'),
                    'gst': bool(n.get('gst', True)),
                    'suffix': n.get('suffix') if n.get('suffix') in ('lastweek', 'pickweek', 'pickdate', 'pickday') else '',
                })
            out.append(node)
        return out

    return walk(tree, 1)


MAX_DRAFTS = 200


def clean_draft(d):
    """保存草稿：允许没填完（以后继续补），只做长度/格式清理，不要求金额合法。"""
    lines = []
    for ln in (d.get('lines') or [])[:100]:
        lines.append({
            'description': _multiline_loose(ln.get('description'))[:MAX_DESC],
            'code': str(ln.get('code') or '').strip()[:20],
            'quantity': str(ln.get('quantity') or '1').strip()[:40],
            'unitAmount': str(ln.get('unitAmount') or '').strip()[:60],
            'discount': str(ln.get('discount') or '').strip()[:40],
            'gst': bool(ln.get('gst', True)),
        })
    mode = d.get('taxMode') if d.get('taxMode') in TAX_MODES else 'Inclusive'
    date = str(d.get('date') or '').strip()
    due = str(d.get('due') or '').strip()
    sched = str(d.get('scheduleAt') or '').strip()
    out = {
        'id': re.sub(r'[^0-9a-zA-Z]', '', str(d.get('id') or ''))[:16] or secrets.token_hex(6),
        'contactId': re.sub(r'[^0-9a-zA-Z]', '', str(d.get('contactId') or ''))[:16],
        'contactName': ' '.join(str(d.get('contactName') or '').split())[:120],
        'email': ' '.join(str(d.get('email') or '').split())[:120],
        'number': ' '.join(str(d.get('number') or '').split())[:40],
        'date': date if re.fullmatch(r'\d{4}-\d{2}-\d{2}', date) else '',
        'due': due if re.fullmatch(r'\d{4}-\d{2}-\d{2}', due) else '',
        'reference': ' '.join(str(d.get('reference') or '').split())[:80],
        'taxMode': mode, 'lines': lines,
        'scheduleAt': sched if re.fullmatch(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}', sched) else '',
    }
    try:
        total = Decimal(str(d.get('total') or '0'))
        out['total'] = str(total.quantize(Q2, ROUND_HALF_UP)) if 0 <= total < Decimal('1000000000') else '0.00'
    except InvalidOperation:
        out['total'] = '0.00'
    if not (out['contactName'] or out['number'] or any(x['description'] or x['unitAmount'] for x in lines)):
        raise ValueError('草稿还是空的：先填一点内容再保存')
    out['saved'] = datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    return out


def _multiline_loose(v):
    """草稿用：不报错，只整理空白和空行。"""
    return '\n'.join(x for x in (' '.join(p.split()) for p in str(v or '').replace('\r', '').split('\n')) if x)


def _content(lines, limit=200):
    text = '；'.join(x for x in (' / '.join(p.strip() for p in str(l.get('description') or '').split('\n') if p.strip()) for l in lines) if x)
    return text if len(text) <= limit else text[:limit - 1] + '…'


def history_rows(drafts, invoices, scheduled=()):
    """历史发票：本地草稿 + 本页开出的发票（按开票日期新到旧）。"""
    rows = []
    for d in drafts:
        rows.append({'kind': 'draft', 'id': d['id'], 'contactName': d['contactName'], 'date': d['date'], 'due': d['due'], 'number': d['number'],
                     'content': _content(d['lines']), 'total': d.get('total', '0.00'), 'status': 'localdraft', 'draft': d, 'xeroUrl': ''})
    for i in invoices:
        rows.append({'kind': 'invoice', 'id': i['id'], 'xeroId': i.get('xeroId', ''), 'contactName': i['contactName'], 'date': i['date'], 'due': i['due'], 'number': i['number'],
                     'content': _content(i['lines']), 'total': i['total'], 'status': i.get('xero') or 'local', 'xeroUrl': i.get('xeroUrl', ''), 'note': i.get('note', '')})
    for j in scheduled:
        if j['type'] == 'issue':
            pl = j['payload']
            try:
                lines = [{'description': str(x.get('description') or ''), 'unitAmount': x.get('unitAmount')} for x in pl.get('lines') or []]
                total = str(sum((sum(line_amounts(Decimal(str(x.get('quantity') or '1')), Decimal(str(x.get('unitAmount') or '0')), Decimal(str(x.get('discount') or '0')), bool(x.get('gst', True)), pl.get('taxMode') if pl.get('taxMode') in TAX_MODES else 'Exclusive')) for x in pl.get('lines') or []), Decimal('0')))
            except Exception:
                lines, total = [], '0.00'
            row = {'contactName': pl.get('contactName') or '', 'date': pl.get('date') or '', 'due': pl.get('due') or '', 'number': pl.get('number') or '', 'content': _content(lines), 'total': total, 'xeroId': ''}
        else:
            ref = next((i for i in invoices if i.get('xeroId') == j['xeroId']), None) or {}
            row = {'contactName': ref.get('contactName', ''), 'date': ref.get('date', ''), 'due': ref.get('due', ''), 'number': ref.get('number', ''), 'content': _content(ref.get('lines') or []), 'total': ref.get('total', '0.00'), 'xeroId': j['xeroId']}
        rows.append({**row, 'kind': 'scheduled', 'id': 's' + j['id'], 'jobId': j['id'], 'status': 'sched' + j['status'], 'atNz': j['atNz'], 'error': j.get('error', ''), 'xeroUrl': ''})
    rows.sort(key=lambda r: (r['date'] or '0000', r['number']), reverse=True)
    return rows
