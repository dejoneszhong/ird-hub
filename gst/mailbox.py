"""只读查收 Mainfreight 周账单邮件（用户 2026-12-10）：IMAP 只读打开“所有邮件”，按发件人和日期搜，取 TRAPRW 账单 PDF。

凭据文件两行：邮箱地址、Gmail 应用专用密码（服务器上 600 权限，不进仓库）。只读打开邮箱并用 BODY.PEEK，
不改已读状态、不删不移邮件。
"""
import email
import imaplib
import re
from datetime import date, timedelta
from email.header import decode_header, make_header

SENDER = 'nzwgn04accountquery@mainfreight.com'
HOST = 'imap.gmail.com'


def credentials(path):
    try:
        with open(path, encoding='utf-8') as f:
            parts = f.read().split()
    except FileNotFoundError:
        return None
    if len(parts) < 2 or '@' not in parts[0]:
        return None
    return parts[0], ''.join(parts[1:])   # 应用专用密码显示为 4 组，空格去掉


def _all_mail(m):
    """Gmail 的“所有邮件”文件夹名随界面语言变化，按 \\All 标记找。"""
    typ, rows = m.list()
    for raw in rows or []:
        line = raw.decode('utf-8', 'replace') if isinstance(raw, bytes) else str(raw)
        if '\\All' in line:
            name = re.search(r'"([^"]+)"\s*$', line) or re.search(r'(\S+)\s*$', line)
            if name:
                return '"' + name[1] + '"'
    return 'INBOX'


def _text(v):
    try:
        return str(make_header(decode_header(v or '')))
    except Exception:
        return str(v or '')


def statements(path, days=21, host=HOST, imap=imaplib.IMAP4_SSL):
    """返回 [{messageId, date, subject, filename, pdf}]，最旧的在前；没配置凭据返回 None。"""
    cred = credentials(path)
    if not cred:
        return None
    m = imap(host, 993, timeout=30)
    try:
        m.login(*cred)
        typ, _ = m.select(_all_mail(m), readonly=True)
        if typ != 'OK':
            raise RuntimeError('无法只读打开邮箱')
        since = (date.today() - timedelta(days=days)).strftime('%d-%b-%Y')
        typ, data = m.search(None, 'FROM', '"' + SENDER + '"', 'SINCE', since)
        out = []
        for num in (data[0].split() if data and data[0] else []):
            typ, parts = m.fetch(num, '(BODY.PEEK[])')
            raw = next((p[1] for p in parts or [] if isinstance(p, tuple)), None)
            if not raw:
                continue
            msg = email.message_from_bytes(raw)
            for part in msg.walk():
                name = _text(part.get_filename())
                if name.lower().endswith('.pdf') and 'TRAPRW' in name.upper():
                    out.append({'messageId': (msg.get('Message-ID') or '').strip(), 'date': msg.get('Date') or '',
                                'subject': _text(msg.get('Subject')), 'filename': name,
                                'pdf': part.get_payload(decode=True) or b''})
        return out
    finally:
        try:
            m.logout()
        except Exception:
            pass
