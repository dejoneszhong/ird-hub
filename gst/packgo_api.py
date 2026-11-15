"""Private, authenticated, GET-only PackGo Accounting facade."""
import os, secrets, re, time
from pathlib import Path
from datetime import datetime, date, timedelta
from zoneinfo import ZoneInfo
from flask import Flask, request, jsonify
import sources as s
import requests
from decimal import Decimal
app=Flask(__name__)
KEY=s.DATA/'packgo-broker-key'
with s.LOCK:
    if not KEY.exists():
        with open(KEY,'x',opener=lambda p,f:os.open(p,f,0o600)) as f:f.write(secrets.token_hex(32))
class Limit(Exception):pass
class Upstream(Exception):pass

def today():return datetime.now(ZoneInfo('Pacific/Auckland')).date()
def window():
    end=today()-timedelta(days=1);start=end-timedelta(days=4)
    first=request.args.get('from',start.isoformat());last=request.args.get('to',end.isoformat())
    if not re.fullmatch(r'\d{4}-\d{2}-\d{2}',first) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}',last):raise ValueError()
    first=date.fromisoformat(first);last=date.fromisoformat(last)
    if first<start or last>end or first>last:raise ValueError()
    return first,last

def budget():
    now=time.time()
    with s.LOCK:
        recent=[t for t in s.read('packgo-rate.json',[]) if now-t<86400]
        if sum(now-t<60 for t in recent)>=20 or len(recent)>=500:raise Limit()
        s.save('packgo-rate.json',recent+[now])

def upstream(path,params):
    budget()
    key=Path('/run/secrets/gst-broker-key').read_text().strip()
    r=requests.post(os.environ['XERO_BROKER_URL'].rstrip('/')+'/read',json={'path':path,'params':params},headers={'Authorization':'Bearer '+key,'Accept':'application/json'},timeout=75)
    if r.status_code==429:raise Limit()
    if not r.ok:raise Upstream()
    return r.json(parse_float=Decimal)

@app.before_request
def authenticate():
    if request.path=='/healthz':return
    provided=request.headers.get('Authorization','')
    if len(provided)>256 or not secrets.compare_digest(provided.encode(),('Bearer '+KEY.read_text().strip()).encode()):return jsonify(error='UNAUTHORIZED'),401
    if request.method!='GET':return jsonify(error='READ_ONLY'),405

@app.after_request
def no_cache(response):
    response.headers['Cache-Control']='no-store'
    return response

@app.errorhandler(Exception)
def failed(exc):
    if isinstance(exc,Limit):
        r=jsonify(error='RATE_LIMITED');r.status_code=429;r.headers['Retry-After']='60';return r
    if isinstance(exc,ValueError):return jsonify(error='INVALID_QUERY_OR_UPSTREAM_DATA'),400
    from werkzeug.exceptions import HTTPException
    if isinstance(exc,HTTPException):return jsonify(error='ROUTE_DENIED'),exc.code
    return jsonify(error='UPSTREAM_UNAVAILABLE'),502

@app.get('/healthz')
def health():return {'status':'ok'}

UUID=r'[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}'
@app.get('/v1/payments')
def payments():
    if set(request.args)-{'from','to','page'} or any(len(request.args.getlist(k))!=1 for k in request.args):raise ValueError()
    first,last=window();page=request.args.get('page','1')
    if not re.fullmatch(r'[1-9][0-9]?',page) or int(page)>20:raise ValueError()
    end=last+timedelta(days=1)
    where=f'Date>=DateTime({first.year},{first.month},{first.day})&&Date<DateTime({end.year},{end.month},{end.day})'
    with s.LOCK:
        rows=upstream('Payments',{'where':where,'page':int(page),'pageSize':50}).get('Payments')
        if not isinstance(rows,list) or len(rows)>50:raise ValueError()
        out=[];grants=s.read('packgo-invoices.json',{})
        grants={k:v for k,v in grants.items() if v>=today().isoformat()}
        for row in rows:
            d=s.xero_date(row.get('Date'))
            if not first<=d<=last:raise ValueError()
            invoice_id=row.get('Invoice',{}).get('InvoiceID')
            if invoice_id and re.fullmatch(UUID,invoice_id):grants[invoice_id.lower()]=today().isoformat()
            out.append({k:row.get(k) for k in ('PaymentID','Date','Status','PaymentType','Amount','BankAmount','CurrencyRate','Reference')})
            out[-1]['Invoice']={'InvoiceID':invoice_id}
        s.save('packgo-invoices.json',grants)
    more=len(rows)==50
    return {'from':first.isoformat(),'to':last.isoformat(),'timezone':'Pacific/Auckland','page':int(page),'pageSize':50,'hasMore':more,'nextPage':int(page)+1 if more and int(page)<20 else None,'truncated':more and int(page)==20,'Payments':out}

@app.get('/v1/invoices/<invoice_id>')
def invoice(invoice_id):
    if request.args or not re.fullmatch(UUID,invoice_id):raise ValueError()
    invoice_id=invoice_id.lower()
    with s.LOCK:
        if s.read('packgo-invoices.json',{}).get(invoice_id,'')<today().isoformat():return jsonify(error='INVOICE_NOT_IN_PAYMENT_WINDOW'),403
        rows=upstream('Invoices/'+invoice_id,{}).get('Invoices')
    if not isinstance(rows,list) or len(rows)!=1 or str(rows[0].get('InvoiceID','')).lower()!=invoice_id:raise ValueError()
    row=rows[0]
    out={k:row.get(k) for k in ('InvoiceID','InvoiceNumber','Reference','Type','Status','CurrencyCode','Total','AmountPaid','AmountDue','LineAmountTypes')}
    out['LineItems']=[{k:line.get(k) for k in ('Description','AccountCode','Quantity','UnitAmount','LineAmount','TaxAmount')} for line in row.get('LineItems',[])]
    return {'Invoices':[out]}
