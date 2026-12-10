from datetime import datetime, timedelta
import unittest, tempfile, os, json
from pathlib import Path
from unittest.mock import patch
os.environ['DATA_DIR']=tempfile.mkdtemp(prefix='gst-test-')
from core import *
import sources as s
from app import app
from openpyxl import Workbook

class CostAccountTests(unittest.TestCase):
    """成本/费用类科目带销项 GST 会被 Xero 拒收：开票前先挡住。"""
    def inv(self,code,gst=True,mode='Inclusive'):
        return {'taxMode':mode,'number':'INV-1','date':'2026-11-16','lines':[{'description':'x','code':code,'quantity':'1','unitAmount':'30','gst':gst}]}
    def test_cost_account_with_gst_rejected(self):
        import invoicing
        with self.assertRaises(ValueError) as cm:invoicing.clean_invoice(self.inv('220'),{'id':'c','name':'n'})
        self.assertIn('220',str(cm.exception));self.assertIn('223',str(cm.exception))
    def test_allowed_cases(self):
        import invoicing
        c={'id':'c','name':'n'}
        invoicing.clean_invoice(self.inv('223'),c)
        invoicing.clean_invoice(self.inv('202'),c)
        invoicing.clean_invoice(self.inv('220',gst=False),c)
        invoicing.clean_invoice(self.inv('220',mode='NoTax'),c)
        invoicing.clean_invoice(self.inv('999'),c)

class MoneyTests(unittest.TestCase):
    def test_zero_is_value(self):
        v,t=effective({**dict.fromkeys(KEYS,'12.34'),'milk_profit':'0.00'})
        self.assertEqual(v['milk_profit']['value'],'0.00');self.assertEqual(t['milk'],'12.34')
    def test_missing_not_zero(self):
        v,t=effective({'goods':'10','deduction':'0'});self.assertIsNone(t['health']);self.assertIsNone(t['all'])
    def test_nonfinite_rejected(self):
        for n in ['NaN','Infinity','-Infinity','bad']:
            with self.assertRaises(ValueError):money(n)
    def test_decimal_rounding(self):self.assertEqual(money('32.535'),'32.54')
    def test_periods(self):
        self.assertEqual(months('2026-12',2),['2026-12','2027-01']);self.assertEqual(months('2027-01',1),['2027-01']);self.assertEqual(months('2027-02',2),['2027-02','2027-03'])
        self.assertEqual(months('2027-04',2),['2027-04','2027-05'])  # 2027-04 起不能再报错
        for m,n in [('2026-09',2),('2025-09',1),('2027-01',2),('2026-00',1),('2099-02',2),('26-02',1)]:
            with self.assertRaises(ValueError):months(m,n)
    def test_dst_boundaries(self):
        first,end=utc_bounds('2026-09');self.assertEqual(str(first),'2026-08-31 12:00:00');self.assertEqual(str(end),'2026-09-30 11:00:00')

class OrderTests(unittest.TestCase):
    def row(self,**kwargs):
        return {'orderNo':'A','status':'PENDING_PAYMENT','subtotal':'10.25','name':'钱芳','shippingFee':'7.00','normal':[{'weight':'.36','quantity':1}],'special':[],'shipments':[{'trackingNo':'WAYBILL-A'}],**kwargs}
    def test_unpaid_included_and_min_weight(self):
        r=order_figures([self.row()]);self.assertEqual(r['goods'],'10.25');self.assertEqual(r['deduction'],'2.00')
    def test_cancelled_excluded(self):
        r=order_figures([self.row(status='CANCELLED')]);self.assertEqual(r['goods'],'0.00');self.assertEqual(r['deduction'],'0.00')
    def test_special_weight_and_rounding(self):
        r=order_figures([self.row(normal=[{'weight':'1.75','quantity':1}],special=[{'unitWeightKg':'.2','quantity':1,'customerShippingRate':'7','isFinalized':True}],shippingFee='14')]);self.assertEqual(r['deduction'],'4.00');self.assertEqual(r['orders'][0]['billableWeight'],'2')
    def test_full_rate_no_deduction(self):self.assertEqual(order_figures([self.row(shippingFee='11')])['deduction'],'0.00')
    def test_mixed_rate_unresolved(self):
        r=order_figures([self.row(shippingFee='8')]);self.assertIsNone(r['deduction'])
    def test_mixed_7_and_11_deducts_only_the_7_part(self):
        # 网站 0.8kg×7 + 代买 0.2kg×11
        sp=[{'unitWeightKg':'.2','quantity':1,'customerShippingRate':'11','isFinalized':True}]
        r=order_figures([self.row(normal=[{'weight':'.8','quantity':1}],special=sp,shippingFee='7.80',standardShippingFee='5.60')])
        self.assertEqual(r['errors'],[]);self.assertEqual(r['deduction'],'1.60')
    def test_website_11_with_special_7_deducts_special_only(self):
        sp=[{'unitWeightKg':'.5','quantity':1,'customerShippingRate':'7','isFinalized':True}]
        r=order_figures([self.row(normal=[{'weight':'.5','quantity':1}],special=sp,shippingFee='9.00',standardShippingFee='5.50')])
        self.assertEqual(r['errors'],[]);self.assertEqual(r['deduction'],'1.00')
    def test_special_only_mixed_rates_split_by_weight(self):
        sp=[{'unitWeightKg':'.2','quantity':1,'customerShippingRate':rate,'isFinalized':True} for rate in ('7','11')]
        r=order_figures([self.row(normal=[],special=sp,shippingFee='9.00',standardShippingFee='0')])
        self.assertEqual(r['errors'],[]);self.assertEqual(r['deduction'],'1.00')
    def test_zero_shipping_special_only_still_unresolved(self):
        sp=[{'unitWeightKg':'.2','quantity':3,'customerShippingRate':'0','isFinalized':True}]
        r=order_figures([self.row(normal=[],special=sp,shippingFee='0',standardShippingFee='0')]);self.assertIsNone(r['deduction'])
    def test_rates_from_shop_setting_apply_by_order_time(self):
        rates=[{'from':'1970-01-01T00:00:00.000Z','customerRate':7,'agentRate':9},{'from':'2026-12-10T00:00:00.000Z','customerRate':7.5,'agentRate':10}]
        old=order_figures([self.row(createdAt='2026-12-09T10:00:00.1')],rates)
        new=order_figures([self.row(createdAt='2026-12-10T10:00:00.1',shippingFee='7.50')],rates)
        self.assertEqual(old['deduction'],'2.00');self.assertEqual(new['deduction'],'2.50')
    def test_unfinalized_goods_unresolved(self):
        r=order_figures([self.row(special=[{'unitWeightKg':'0','quantity':1,'customerShippingRate':'7','isFinalized':False}])]);self.assertIsNone(r['goods'])
    def test_split_waybills_do_not_change_order_weight(self):
        a=order_figures([self.row(shipments=[{'trackingNo':'W1'}])])
        b=order_figures([self.row(shipments=[{'trackingNo':'W1'},{'trackingNo':'W2'}])])
        self.assertEqual(a['deduction'],'2.00');self.assertEqual(b['deduction'],a['deduction'])
    def test_separate_orders_each_get_minimum(self):
        a=self.row(orderNo='A',normal=[{'weight':'.15','quantity':1}])
        b=self.row(orderNo='B',normal=[{'weight':'.40','quantity':1}])
        self.assertEqual(order_figures([a,b])['deduction'],'4.00')
    def test_round_each_order_before_sum(self):
        a=self.row(orderNo='A',normal=[{'weight':'1.01','quantity':1}],shippingFee='7.70')
        b=self.row(orderNo='B',normal=[{'weight':'1.01','quantity':1}],shippingFee='7.70')
        self.assertEqual(order_figures([a,b])['deduction'],'4.40')
    def test_order_weight_authoritative_before_waybill_recorded(self):
        self.assertEqual(order_figures([self.row(shipments=[])])['deduction'],'2.00')
    def test_manual_order_weight_override(self):
        # 真实订单 8287：商品 1.2kg + 代买 0.2kg（不收运费），后台改重量为 1.5kg → 网站商品按 1.3kg×7 收 9.10
        r=order_figures([self.row(normal=[{'weight':'.3','quantity':4}],special=[{'unitWeightKg':'.2','quantity':1,'customerShippingRate':'0','isFinalized':True}],shippingFee='9.10',standardShippingFee='9.10',weightOverrideKg='1.500')])
        self.assertEqual(r['errors'],[]);self.assertEqual(r['deduction'],'2.60');self.assertEqual(r['orders'][0]['billableWeight'],'1.5')
    def test_override_must_match_fee(self):
        r=order_figures([self.row(shippingFee='9.10',standardShippingFee='9.10',weightOverrideKg='2')]);self.assertIsNone(r['deduction'])
    def test_box_minimum_weight(self):
        # 真实订单 8842：8 件共 1.6kg，装 2 箱，每箱最低 1kg → 按 2kg×7 收 14.00
        r=order_figures([self.row(normal=[{'weight':'.2','quantity':8}],shippingFee='14.00',standardShippingFee='14.00',weightOverrideKg=None)])
        self.assertEqual(r['errors'],[]);self.assertEqual(r['deduction'],'4.00');self.assertEqual(r['orders'][0]['billableWeight'],'2')
    def test_box_minimum_cannot_exceed_piece_count(self):
        r=order_figures([self.row(normal=[{'weight':'.8','quantity':2}],shippingFee='21.00')]);self.assertIsNone(r['deduction'])
    def test_fee_below_item_weight_unresolved(self):
        r=order_figures([self.row(normal=[{'weight':'.5','quantity':6}],shippingFee='14.00')]);self.assertIsNone(r['deduction'])
    def test_box_minimum_full_rate_no_deduction(self):
        r=order_figures([self.row(normal=[{'weight':'.2','quantity':8}],shippingFee='22.00')]);self.assertEqual(r['deduction'],'0.00');self.assertEqual(r['errors'],[])
    def test_exact_customer_name(self):self.assertEqual(order_figures([self.row(name='钱芳芳')])['deduction'],'0.00')

class ReportTests(unittest.TestCase):
    def report(self,rows):return {'Reports':[{'Rows':[{'RowType':'Section','Rows':rows}]}]}
    def row(self,v):return {'RowType':'Row','Cells':[{'Value':'Purchase - Milk Powder'},{'Value':v}]}
    def test_leaf_only(self):
        self.assertEqual(report_cost(self.report([self.row('100.25'),{'RowType':'SummaryRow','Cells':[{'Value':'Purchase - Milk Powder'},{'Value':'999'}]}])),'100.25')
    def test_missing_and_duplicate_rejected(self):
        for rows in [[],[self.row('1'),self.row('2')]]:
            with self.assertRaises(ValueError):report_cost(self.report(rows))

class WorkbookTests(unittest.TestCase):
    def setUp(self):
        self.old=s.DATA;s.DATA=Path(tempfile.mkdtemp(prefix='gst-book-'));wb=Workbook();ws=wb.active;ws.title='Year 2023';ws['A31']=datetime(2026,8,1);ws['A32']=32.54;ws['A33']=30;ws['A34']=65.78;ws['A35']='=SUM(A32:A34)';wb.save(s.DATA/'milk.xlsx')
    def tearDown(self):s.DATA=self.old
    def test_explicit_mapping_ignores_wrong_heading(self):
        s.save('milk-mappings.json',{'2026-09':{'cells':['A32','A33','A34']}});self.assertEqual(s.milk('2026-09'),'128.32')
    def test_multiple_month_duplicate_rejected(self):
        s.save('milk-mappings.json',{'2026-08':{'cells':['A32']},'2026-09':{'cells':['A32']}})
        with self.assertRaises(ValueError):s.milk('2026-09')
    def test_formula_summary_plus_detail_rejected(self):
        s.save('milk-mappings.json',{'2026-09':{'cells':['A32','A35']}})
        with self.assertRaises(ValueError):s.milk('2026-09')
    def test_formula_without_cache_rejected(self):
        s.save('milk-mappings.json',{'2026-09':{'cells':['A35']}})
        with self.assertRaises(ValueError):s.milk('2026-09')

class NasTests(unittest.TestCase):
    def test_nas_refresh_invalidates_mapping_and_missing_does_not_use_copy(self):
        from openpyxl import Workbook
        old=s.DATA;s.DATA=Path(tempfile.mkdtemp(prefix='gst-nas-data-'))
        directory=Path(tempfile.mkdtemp(prefix='gst-nas-source-'));source=directory/'奶粉发货记录2026.xlsx'
        try:
            wb=Workbook();wb.active['A33']=32.54;wb.save(source)
            with patch.dict(os.environ,{'MILK_NAS_DIR':str(directory)}):
                s.sync_nas();s.save('milk-mappings.json',{'2026-09':{'cells':['A33']}})
                self.assertEqual(s.milk('2026-09'),'32.54')
                s.sync_nas();self.assertTrue(s.read('milk-mappings.json',{}))
                wb.active['A33']=40;wb.save(source);s.sync_nas()
                self.assertEqual(s.read('milk-mappings.json',{}),{})
                s.save('milk-mappings.json',{'2026-09':{'cells':['A33']}});source.unlink()
                with self.assertRaises(ValueError):s.milk('2026-09')
                self.assertTrue((s.DATA/'milk.xlsx').exists())
        finally:s.DATA=old

class XeroProtocolTests(unittest.TestCase):
    def test_payment_dates_not_invoice_dates(self):
        self.assertEqual(str(s.xero_date('/Date(1788220800000+0000)/')),'2026-09-01')
    def test_contacts_match_case_insensitively_and_payment_amount(self):
        old=s.DATA;s.DATA=Path(tempfile.mkdtemp(prefix='gst-xero-'))
        try:
            def records(path,key,where=None):
                if path=='Contacts':
                    self.assertEqual(where,'Name="E2 trading ltd"');return [{'Name':'E2 Trading Ltd','ContactID':'C1'}]
                if path=='Payments':return [{'PaymentID':'P1','Status':'AUTHORISED','Invoice':{'InvoiceID':'I1'},'Date':'2026-09-03','Amount':'25.50','PaymentType':'ACCPAYPAYMENT'},{'PaymentID':'P2','Status':'DELETED','Invoice':{'InvoiceID':'I1'},'Date':'2026-09-04','Amount':'99.00','PaymentType':'ACCPAYPAYMENT'}]
                return []
            invoice={'Invoices':[{'Contact':{'ContactID':'C1'},'CurrencyCode':'NZD','InvoiceNumber':'INV','Total':'999.00','LineItems':[{'AccountCode':'220'}]}]}
            with patch('sources.paged',side_effect=records),patch('sources.xero_get',return_value=invoice):
                result=s.freight('2026-09');self.assertIsNone(result['value']);self.assertEqual(len(result['candidates']),1)
                s.save('xero-freight-types.json',['ACCPAYPAYMENT']);result=s.freight('2026-09');self.assertEqual(result['value'],'25.50')
        finally:s.DATA=old
    def test_unrelated_payments_do_not_fetch_invoices(self):
        old=s.DATA;s.DATA=Path(tempfile.mkdtemp(prefix='gst-filter-'))
        try:
            s.save('xero-freight-types.json',['ACCPAYPAYMENT'])
            def rows(path,key,where=None):
                if path=='Contacts':return [{'Name':'E2 trading ltd','ContactID':'C1'}]
                if path=='Payments':return [{'Status':'AUTHORISED','Invoice':{'InvoiceID':'other','Contact':{'ContactID':'C2'}}}]
                return []
            with patch('sources.paged',side_effect=rows),patch('sources.xero_get') as get:
                self.assertEqual(s.freight('2026-09')['value'],'0.00');get.assert_not_called()
        finally:s.DATA=old
    def test_freight_account_codes(self):
        self.assertEqual(s.freight_codes({'LineItems':[{'AccountCode':'210'}]}),['210'])
        self.assertEqual(s.freight_codes({'LineItems':[{'AccountCode':'220'}]}),['220'])
        with self.assertRaises(ValueError):s.freight_codes({'LineItems':[{'AccountCode':'220'},{'AccountCode':'210'}]})
        with self.assertRaises(ValueError):s.freight_codes({'LineItems':[]})
    def test_non_nzd_rejected(self):
        def records(path,key,where=None):
            if path=='Contacts':return [{'Name':'E2 trading ltd','ContactID':'C1'}]
            if path=='Payments':return [{'PaymentID':'P1','Status':'AUTHORISED','Invoice':{'InvoiceID':'I1'},'Date':'2026-09-03','Amount':'25','PaymentType':'ACCPAYPAYMENT'}]
            return []
        with patch('sources.paged',side_effect=records),patch('sources.xero_get',return_value={'Invoices':[{'Contact':{'ContactID':'C1'},'CurrencyCode':'USD'}]}):
            with self.assertRaises(ValueError):s.freight('2026-09')

class APITests(unittest.TestCase):
    def setUp(self):
        self.old=s.DATA;s.DATA=Path(tempfile.mkdtemp(prefix='gst-api-'));app.config['TESTING']=True;self.c=app.test_client();self.c.get('/')
        with self.c.session_transaction() as session:self.csrf=session['csrf']
    def tearDown(self):s.DATA=self.old
    def post(self,url,p):return self.c.post(url,json=p,headers={'X-CSRF-Token':self.csrf})
    def test_csrf_required(self):self.assertEqual(self.c.post('/api/calculate',json={}).status_code,403)
    def test_recalculate_fresh_and_failure_no_stale(self):
        with patch('sources.shop',return_value={'goods':'695.42','deduction':'18.50','orders':[],'errors':[]}),patch('sources.milk',return_value='128.32'),patch('sources.cost',return_value='100'),patch('sources.freight',return_value={'value':'10','candidates':[]}):
            a=self.post('/api/calculate',{'start':'2026-09','count':1}).get_json();self.assertEqual(a['totals']['health'],'686.92');self.assertTrue(a['complete']);self.assertEqual(a['accountantTable'][1],['September-26','228.32','686.92']);self.assertIn('Sales-Milk Powder\tSales-Overseas',a['accountantTsv'])
        with patch('sources.shop',side_effect=RuntimeError('secret must not escape')),patch('sources.milk',return_value='128.32'),patch('sources.cost',side_effect=ValueError('尚未授权')),patch('sources.freight',side_effect=ValueError('尚未授权')):
            b=self.post('/api/calculate',{'start':'2026-09','count':1}).get_json();self.assertIsNone(b['months'][0]['values']['goods']['auto']);self.assertFalse(b['complete']);self.assertNotIn('secret must not escape',json.dumps(b));self.assertNotEqual(a['id'],b['id']);self.assertEqual(b['accountantTable'][1][1:],["待补充","待补充"]);self.assertIn('尚未授权',b['text']);self.assertIn('code 220',b['text']);self.assertIn(b['id'],b['text']);self.assertIn('尚未上传',b['text'])
    def test_home_office_seed_save_and_validation(self):
        v=self.c.get('/api/home-office').get_json()['years']
        self.assertEqual(sorted(v)[:4],['2024','2025','2026','2027']);self.assertEqual(v['2026'][0]['month'],'2025-04');self.assertEqual(v['2026'][-1]['electric'],None)
        self.assertTrue(all(r['electric'] is None for r in v['2027']))
        rows=v['2027'];rows[0]['electric']='0';rows[1]['gas']='12.345'
        r=self.post('/api/home-office',{'year':2027,'rows':rows});self.assertEqual(r.status_code,200)
        y=r.get_json()['years']['2027'];self.assertEqual(y[0]['electric'],'0.00');self.assertEqual(y[1]['gas'],'12.35');self.assertIsNone(y[2]['gas'])
        self.assertEqual(self.post('/api/home-office',{'year':2027,'rows':rows[:3]}).status_code,400)
        rows[0]['gas']='-1';self.assertEqual(self.post('/api/home-office',{'year':2027,'rows':rows}).status_code,400)
        rows[0]['gas']='abc';self.assertEqual(self.post('/api/home-office',{'year':2027,'rows':rows}).status_code,400)
    def test_home_office_export(self):
        r=self.c.get('/api/home-office/export?year=2026');self.assertEqual(r.status_code,200)
        from openpyxl import load_workbook;from io import BytesIO
        ws=load_workbook(BytesIO(r.data)).active;self.assertEqual(ws['A3'].value,'2025-04');self.assertEqual(ws['G3'].value,'=SUM(B3:F3)');self.assertEqual(ws['A15'].value,'全年合计')

class AnnualExportTests(unittest.TestCase):
    def setUp(self):
        self.old=s.DATA;s.DATA=Path(tempfile.mkdtemp(prefix='gst-annual-'));self.c=app.test_client()
        self.nas=Path(tempfile.mkdtemp(prefix='gst-annual-nas-'));self.source=self.nas/'GST RETURN - Annual.xlsx'
        self.env=patch.dict(os.environ,{'ANNUAL_NAS_DIR':str(self.nas)});self.env.start()
        self.wb=Workbook();w=self.wb.active;w.title='GST RETURN - 2026';w['C2']='Sales-Milk Powder';w['D2']='Sales-Overseas'
        for row,i in enumerate(range(4,16),3):w.cell(row,2,datetime(2026+(i>12),(i-1)%12+1,1))
        w['C3']=0;w['D3']=25.50;w['C12']=12;w['D12']=30;self.wb.save(self.source)
    def tearDown(self):self.env.stop();s.DATA=self.old
    def book(self):
        from io import BytesIO
        from openpyxl import load_workbook
        with patch('sources.xero_get',side_effect=AssertionError('export must not query Xero')):
            r=self.c.get('/api/export/annual?year=2026')
        self.assertEqual(r.status_code,200);self.assertEqual(r.headers['Cache-Control'],'no-store');return load_workbook(BytesIO(r.data))
    def test_crossyear_zero_and_missing_months(self):
        w=self.book();m=w['月度收入'];self.assertEqual(m.max_row,16);self.assertEqual(m['B4'].value,0)
        self.assertEqual(m['A13'].value,'January-27');self.assertEqual(m['B13'].value,12)
        self.assertEqual(m['B9'].value,'待补充');self.assertEqual(w['双月汇总']['A7'].value,'2027-02 / 2027-03');self.assertEqual(w['双月汇总']['B8'].value,'待补充')
    def test_live_nas_changes_and_no_snapshot_or_import_overlay(self):
        s.save('historical-income.json',{'rows':{'2026-04':{'milk':'999','health':'999'}}})
        s.save('last.json',{'totals':{'milk':'999'}});s.save('overrides.json',{'2026-04':{'goods':'999'}})
        self.assertEqual(self.book()['月度收入']['C4'].value,25.5)
        self.wb.active['D3']=99;self.wb.save(self.source)
        self.assertEqual(self.book()['月度收入']['C4'].value,99)
        h=self.c.get('/api/history').get_json();self.assertEqual(h['rows']['2026-04']['health'],'99.00')
    def test_missing_nas_no_saved_fallback(self):
        s.save('historical-income.json',{'rows':{'2026-04':{'milk':'999','health':'999'}}});self.source.unlink()
        self.assertEqual(self.c.get('/api/export/annual?year=2026').status_code,400);self.assertEqual(self.c.get('/api/history').status_code,400)
    def test_import_excludes_other_business_and_blank_formula_rows(self):
        from history_import import parse_history
        from io import BytesIO
        self.wb.active['C4']='=K4+L4';self.wb.active['D4']='=I4+J4';self.wb.active['B23']=datetime(2026,7,16);self.wb.active['C23']=500;self.wb.active['D23']=100
        buf=BytesIO();self.wb.save(buf);h=parse_history(buf.getvalue());self.assertNotIn('2026-05',h['rows']);self.assertNotIn('2026-07',h['rows']);self.assertEqual(h['rows']['2026-04']['milk'],'0.00')
    def test_invalid_year(self):self.assertEqual(self.c.get('/api/export/annual?year=2025').status_code,400)

class SharedSourceTests(unittest.TestCase):
    def test_shared_get_uses_broker_without_standalone_token(self):
        with patch.dict(os.environ,{'XERO_BROKER_URL':'http://broker:8093'}),patch('sources.broker_call',return_value={'Payments':[]}) as call:
            self.assertEqual(s.xero_get('Payments',{'page':1}),{'Payments':[]})
            call.assert_called_once_with('/read',{'path':'Payments','params':{'page':1}})
    def test_shared_status_missing_grant_not_connected(self):
        c=app.test_client()
        with patch.dict(os.environ,{'XERO_BROKER_URL':'http://broker:8093'}),patch('sources.broker_status',return_value={'shared':True,'authorized':False}):
            result=c.get('/api/state').get_json()['xero'];self.assertTrue(result['shared']);self.assertFalse(result['authorized'])
    def test_shared_company_selection_cannot_override_payroll_tenant(self):
        c=app.test_client();c.get('/')
        with c.session_transaction() as sess:csrf=sess['csrf']
        with patch.dict(os.environ,{'XERO_BROKER_URL':'http://broker:8093'}):
            r=c.post('/api/xero/company',json={'tenantId':'different-tenant'},headers={'X-CSRF-Token':csrf});self.assertEqual(r.status_code,404)  # 独立授权与选公司已删除
            r=c.post('/api/xero/config',json={'clientId':'x','clientSecret':'y'},headers={'X-CSRF-Token':csrf});self.assertEqual(r.status_code,404)
    def test_no_broker_url_fails_without_standalone_token(self):
        with patch.dict(os.environ,{'XERO_BROKER_URL':''}):
            with self.assertRaises(ValueError):s.xero_get('Payments',{'page':1})

class TnPurchaseTests(unittest.TestCase):
    TN='d8f09ade-93ca-4667-98e8-a6916d6db7af'
    def row(self,**kw):
        base={'BankTransactionID':'B0','Status':'AUTHORISED','Type':'SPEND','CurrencyCode':'NZD','Contact':{'ContactID':self.TN},'Date':'2026-09-21T00:00:00','Total':289.00,'Reference':'','LineItems':[{'AccountCode':'211'}]}
        base.update(kw);return base
    def test_only_tn_211_authorised_in_window(self):
        rows=[
            self.row(BankTransactionID='B2',Date='2026-09-19T00:00:00',Total=115),
            self.row(BankTransactionID='B1',Date='2026-09-21T00:00:00',Total=289),
            self.row(BankTransactionID='B3',Contact={'ContactID':'0099'},Total=1),
            self.row(BankTransactionID='B4',LineItems=[{'AccountCode':'210'}],Total=935.47),
            self.row(BankTransactionID='B5',LineItems=[{'AccountCode':'211'},{'AccountCode':'220'}],Total=2),
            self.row(BankTransactionID='B6',CurrencyCode='USD',Total=3),
            self.row(BankTransactionID='B7',Status='DELETED',Total=4),
            self.row(BankTransactionID='B8',Date='2026-09-25T00:00:00',Total=5),
        ]
        with patch('sources.paged',return_value=rows) as call:
            out=s.tn_purchases(date(2026,9,16),date(2026,9,22))
        self.assertEqual([p['id'] for p in out['payments']],['B2','B1'])
        self.assertEqual(out['payments'][1]['amount'],'289.00')
        self.assertEqual(out['accountCode'],'211')
        self.assertEqual(call.call_args[0][2],'Date>=DateTime(2026,9,16)&&Date<DateTime(2026,9,23)')
        self.assertEqual(sorted(x['id'] for x in out['skipped']),['B4','B5','B6','B7'])
        self.assertNotIn('B3',[x['id'] for x in out['skipped']])
        self.assertIn('211',[x for x in out['skipped'] if x['id']=='B4'][0]['reason'])
        self.assertIn('NZD',[x for x in out['skipped'] if x['id']=='B6'][0]['reason'])
    def test_range_limit(self):
        with patch('sources.paged',return_value=[]):
            with self.assertRaises(ValueError):s.tn_purchases(date(2026,9,1),date(2026,10,15))
            with self.assertRaises(ValueError):s.tn_purchases(date(2026,9,22),date(2026,9,16))

class InternalEndpointTests(unittest.TestCase):
    def setUp(self):
        self.old=s.DATA;s.DATA=Path(tempfile.mkdtemp(prefix='gst-int-'));app.config['TESTING']=True;self.c=app.test_client()
    def tearDown(self):s.DATA=self.old
    def test_token_required_and_rows_returned(self):
        url='/api/internal/tn-purchases?from=2026-09-16&to=2026-09-22'
        self.assertEqual(self.c.get(url).status_code,401)
        self.assertEqual(self.c.get(url,headers={'X-Internal-Token':'wrong'}).status_code,401)
        (s.DATA/'shop-broker-key').write_text('k'*64)
        with patch('sources.paged',return_value=[]):
            ok=self.c.get(url,headers={'X-Internal-Token':'k'*64})
        self.assertEqual(ok.status_code,200);self.assertEqual(ok.get_json()['payments'],[])
        self.assertEqual(self.c.get('/api/internal/tn-purchases?from=2026-09-16',headers={'X-Internal-Token':'k'*64}).status_code,400)

if __name__=='__main__':unittest.main()


class MilkShopTests(unittest.TestCase):
    def test_milk_orders_are_not_goods_revenue(self):
        rows=[{'orderNo':'MILK-20261104-2476','status':'PAID','subtotal':'765.20','shippingFee':'0','name':'客户','normal':[],'special':[],'shipments':[]},
              {'orderNo':'MIW-1','status':'PAID','subtotal':'100.00','shippingFee':'0','name':'客户','normal':[{'quantity':1,'weight':'1'}],'special':[],'shipments':[]}]
        self.assertEqual(order_figures(rows)['goods'],'100.00')

    def test_profit_is_received_minus_cost_for_paid_orders(self):
        rows=[('MILK-1','PAID',True,'100.00','130.50'),('MILK-2','PAID',True,'50.00','60.00'),('MILK-3','CANCELLED',True,None,None),('MILK-4','PAID',False,None,None)]
        self.assertEqual(milk_profit_from_rows(rows,True),'40.50')
        self.assertEqual(milk_profit_from_rows([],True),'0.00')

    def test_missing_receipt_or_cost_is_not_guessed(self):
        with self.assertRaisesRegex(ValueError,'纽币实收待补录'):milk_profit_from_rows([('MILK-1','PAID',True,'1.00',None)],True)
        with self.assertRaisesRegex(ValueError,'纽币成本待补录'):milk_profit_from_rows([('MILK-1','PAID',True,None,'2.00')],True)
        with self.assertRaisesRegex(ValueError,'尚未提供纽币实收字段'):milk_profit_from_rows([('MILK-1','PAID',True,'1.00',None)],False)

    def test_source_switches_at_2026_11(self):
        with patch.object(s,'milk_shop',return_value='9.00') as shop:
            self.assertEqual(s.milk('2026-11'),'9.00');shop.assert_called_once_with('2026-11')

    def test_user_confirmed_milk_profit_is_used(self):
        old=s.DATA;s.DATA=Path(tempfile.mkdtemp(prefix='gst-milkfix-'))
        try:
            s.save('milk-confirmed-profit.json',{'2026-10':'60','2026-12':0});self.assertEqual(s.milk('2026-10'),'60.00');self.assertEqual(s.milk('2026-12'),'0.00')
        finally:s.DATA=old


class AutosaveTests(unittest.TestCase):
    def test_autosave_creates_then_skips_until_source_changes(self):
        from io import BytesIO
        import app as appmod
        base=Path(tempfile.mkdtemp(prefix='gst-autosave-'));out=base/'out';out.mkdir();src=base/'src.xlsx';src.write_bytes(b'one')
        rows={'2026-04':{'financialYear':2026,'milk':'1','health':'2'}}
        with patch.dict(os.environ,{'EXPORT_DIR':str(out)}),patch.object(appmod,'annual_source',return_value=src),patch('history_import.read_annual',return_value={'rows':rows}),patch('annual_export.annual_book',side_effect=lambda d,y:BytesIO(b'book%d'%y)),patch.object(s,'DATA',Path(tempfile.mkdtemp(prefix='gst-as-data-'))):
            first=appmod.autosave_exports();self.assertTrue(any(f['status']=='已新建' for f in first['files']))
            self.assertEqual((out/'GST-return-FY2026-2027.xlsx').read_bytes(),b'book2026')
            second=appmod.autosave_exports();self.assertTrue(all(f['status']=='已是最新' for f in second['files']))
            src.write_bytes(b'two');third=appmod.autosave_exports();self.assertTrue(any(f['status']=='已更新' for f in third['files']))


class BillTests(unittest.TestCase):
    GEN='Covers the 32 day period from 24 Sep 2026 to 25 Oct 2026\nA Current Electricity Charges $ 261.57\nB Current Natural Gas Charges $ 155.51\nD Other Transactions $ 10.00 cr\nTotal Amount Due by 11 Nov 2026\n(This invoice includes GST of $54.39)\n$ 407.08\nEV Low Night 455 @ 15.87 c/unit 72.21\n'
    HUTT='Invoice Date: 01/11/2026\nDUE BY\n01 December 2026\nTotal Due: $1,145.66\n'

    def test_genesis_suggestions_follow_real_layout(self):
        import bills
        self.assertEqual(bills.guess_month('genesis',self.GEN),'2026-10')
        sug=bills.suggest('genesis',self.GEN);self.assertEqual(sug['electric'],'261.57');self.assertEqual(sug['gas'],'155.51');self.assertEqual(sug['total'],'407.08');self.assertEqual(sug['credit'],'10.00')
        self.assertEqual(bills.suggest('genesis','nothing'),{})

    def test_rates_suggestions_follow_real_layout(self):
        import bills
        self.assertEqual(bills.guess_month('rates',self.HUTT),'2026-10')
        self.assertEqual(bills.suggest('rates',self.HUTT),{'rates':'1145.66'})

    def test_save_rejects_non_pdf_and_unknown_kind(self):
        import bills
        base=tempfile.mkdtemp(prefix='gst-bills-')
        with self.assertRaises(ValueError):bills.save_pdf(base,'genesis','a.pdf',b'not a pdf')
        with self.assertRaises(ValueError):bills.save_pdf(base,'other','a.pdf',b'%PDF-1.4')
        path=bills.save_pdf(base,'genesis','../../evil name.pdf',b'%PDF-1.4 x');self.assertTrue(path.exists());self.assertEqual(path.parent.parent.name,'genesis');self.assertNotIn('..',path.name)

    def test_source_folder_listing_and_path_safety(self):
        import bills
        base=Path(tempfile.mkdtemp(prefix='gst-src-'));(base/'Genesis').mkdir();(base/'Genesis'/'a.pdf').write_bytes(b'%PDF-1.4 a');(base/'Genesis'/'.hidden.pdf').write_bytes(b'%PDF');(base/'Genesis'/'note.txt').write_text('x')
        self.assertEqual([f['name'] for f in bills.list_source(base,'genesis')],['a.pdf']);self.assertEqual(bills.list_source(base,'rates'),[])
        self.assertTrue(bills.read_source(base,'genesis','a.pdf').startswith(b'%PDF'))
        for bad in ('../a.pdf','sub/a.pdf','.hidden.pdf','note.txt','missing.pdf'):
            with self.assertRaises(ValueError):bills.read_source(base,'genesis',bad)

    def test_endpoints(self):
        import bills
        from io import BytesIO
        base=tempfile.mkdtemp(prefix='gst-bills-up-');src=Path(tempfile.mkdtemp(prefix='gst-src2-'));(src/'Hutt City Council').mkdir();(src/'Hutt City Council'/'1195400.pdf').write_bytes(b'%PDF-1.4 h')
        c=app.test_client();c.get('/')
        with c.session_transaction() as sess:csrf=sess['csrf']
        with patch.dict(os.environ,{'BILLS_DIR':base,'BILLS_SRC':str(src)}),patch.object(bills,'extract_text',side_effect=lambda raw:self.GEN if b'fake' in raw else self.HUTT):
            r=c.post('/api/home-office/upload',data={'kind':'genesis','file':(BytesIO(b'%PDF-1.4 fake'),'bill.pdf')},headers={'X-CSRF-Token':csrf},content_type='multipart/form-data')
            self.assertEqual(r.status_code,200);self.assertEqual(r.get_json()['suggest']['gas'],'155.51')
            bad=c.post('/api/home-office/upload',data={'kind':'genesis','file':(BytesIO(b'x'),'bill.txt')},headers={'X-CSRF-Token':csrf},content_type='multipart/form-data');self.assertEqual(bad.status_code,400)
            self.assertEqual(c.get('/api/home-office/bills').get_json()['files']['rates'][0]['name'],'1195400.pdf')
            j=c.post('/api/home-office/bills/read',json={'kind':'rates','name':'1195400.pdf'},headers={'X-CSRF-Token':csrf}).get_json();self.assertEqual(j['suggest']['rates'],'1145.66');self.assertEqual(j['month'],'2026-10')
            self.assertEqual(c.post('/api/home-office/bills/read',json={'kind':'rates','name':'../x.pdf'},headers={'X-CSRF-Token':csrf}).status_code,400)


class TermsTests(unittest.TestCase):
    AON='As a result of the changes, the total monthly policy premium you pay has adjusted from $304.96 to $303.80. The\nenclosed Current Position document includes a breakdown for your upcoming August 2026 deduction.\n'
    LOAN='10 Nov 2026\n06 Nov 2026 Interest 0502 0384905-91 Debit Interest $522.67\n06 Nov 2026 Loan repayment 0502 0384905-00 LOAN\nREPAYMENT\n$836.00\n23 Oct 2026 Loan repayment 0502 0384905-00 LOAN\nREPAYMENT\n$836.00\n09 Oct 2026 Loan repayment 0502 0384905-00 LOAN\nREPAYMENT\n$836.00\n25 Sep 2026 Loan repayment x\nREPAYMENT\n$836.00\n'

    def test_parse_aon_letter_and_loan_statement(self):
        import bills
        self.assertEqual(bills.suggest_terms('insurance',self.AON),{'monthly':'303.80','from':'2026-08','source':'Aon 变更函：月保费调整为 303.80'})
        loan=bills.suggest_terms('mortgage',self.LOAN);self.assertEqual((loan['partA'],loan['anchor'],loan['everyDays']),('836.00','2026-11-06',14))
        self.assertEqual(bills.suggest_terms('mortgage','nothing'),{})

    def test_clean_terms_validates(self):
        import bills
        ok=bills.clean_terms(bills.DEFAULT_TERMS);self.assertEqual(ok['mortgage']['partB'],'62.00');self.assertEqual((ok['mortgage']['recheckA'],ok['mortgage']['recheckB'],ok['mortgage']['recheck']),('2027-08-22','2027-02-22','2027-02-22'))
        import copy
        for path,bad in ((('insurance','monthly'),'abc'),(('insurance','from'),'2026-13'),(('mortgage','anchor'),'06/11/2026'),(('mortgage','recheckA'),'soon'),(('mortgage','recheckB'),'2027/02/22')):
            t=copy.deepcopy(bills.DEFAULT_TERMS);t[path[0]][path[1]]=bad
            with self.assertRaises(ValueError):bills.clean_terms(t)

    def test_terms_endpoints_and_defaults(self):
        import bills
        old=s.DATA;s.DATA=Path(tempfile.mkdtemp(prefix='gst-terms-'))
        try:
            c=app.test_client();c.get('/')
            with c.session_transaction() as sess:csrf=sess['csrf']
            self.assertEqual(c.get('/api/home-office/terms').get_json()['insurance']['monthly'],'303.80')
            t=bills.DEFAULT_TERMS|{'insurance':bills.DEFAULT_TERMS['insurance']|{'monthly':'310'}}
            r=c.post('/api/home-office/terms',json=t,headers={'X-CSRF-Token':csrf});self.assertEqual(r.status_code,200)
            self.assertEqual(c.get('/api/home-office/terms').get_json()['insurance']['monthly'],'310.00')
            self.assertEqual(c.post('/api/home-office/terms',json={},headers={'X-CSRF-Token':csrf}).status_code,400)
        finally:s.DATA=old


class InvoiceTests(unittest.TestCase):
    def test_next_number_keeps_prefix_and_padding(self):
        import invoicing
        self.assertEqual(invoicing.next_number('INV-0012'),'INV-0013')
        self.assertEqual(invoicing.next_number('INV-0099'),'INV-0100')
        self.assertEqual(invoicing.next_number('7'),'8')
        self.assertEqual(invoicing.next_number('abc'),'')
        self.assertEqual(invoicing.next_number(''),'')

    def test_invoice_totals_and_validation(self):
        import invoicing
        c={'id':'c1','name':'A'}
        inv=invoicing.clean_invoice({'number':'INV-1','date':'2026-11-10','lines':[{'description':'Freight','code':'200','quantity':'2','unitAmount':'10.10','gst':True},{'description':'Fee','quantity':'1','unitAmount':'5','gst':False}]},c)
        self.assertEqual((inv['subtotal'],inv['gst'],inv['total']),('25.20','3.03','28.23'))
        for bad in ({'number':'','date':'2026-11-10','lines':[{'description':'x','unitAmount':'1'}]},{'number':'1','date':'10/11/2026','lines':[{'description':'x','unitAmount':'1'}]},{'number':'1','date':'2026-11-10','lines':[]},{'number':'1','date':'2026-11-10','lines':[{'description':'x','unitAmount':'abc'}]},{'number':'1','date':'2026-11-10','lines':[{'description':'x','unitAmount':'1','code':'bad code!'}]}):
            with self.assertRaises(ValueError):invoicing.clean_invoice(bad,c)

    def test_endpoints_remember_number_codes_and_templates(self):
        old=s.DATA;s.DATA=Path(tempfile.mkdtemp(prefix='gst-inv-'))
        try:
            c=app.test_client();c.get('/')
            with c.session_transaction() as sess:h={'X-CSRF-Token':sess['csrf']}
            ct=c.post('/api/invoice/contact',json={'name':'Acme Ltd','email':'a@b.co','lastInvoice':'INV-0041'},headers=h).get_json()
            self.assertEqual(c.get('/api/invoice').get_json()['next'][ct['id']],'INV-0042')
            body={'contactId':ct['id'],'number':'INV-0042','date':'2026-11-10','due':'2026-11-24','lines':[{'description':'Freight','code':'200','quantity':'1','unitAmount':'100','gst':True},{'description':'Handling','code':'201','quantity':'2','unitAmount':'5'}]}
            r=c.post('/api/invoice/save',json=body,headers=h);self.assertEqual(r.status_code,200);self.assertEqual(r.get_json()['next'],'INV-0043')
            d=c.get('/api/invoice').get_json();k=d['contacts'][0]
            self.assertEqual((k['lastInvoice'],k['codes'],[t['description'] for t in k['templates']]),('INV-0042',['201','200'],['Handling','Freight']))
            self.assertEqual(c.post('/api/invoice/save',json=body,headers=h).status_code,400)  # 同一联系人发票号不能重复
            self.assertEqual(c.post('/api/invoice/contact',json={'name':'acme ltd'},headers=h).status_code,400)
            self.assertIn('Acme Ltd',c.get('/api/invoice/contacts.csv').get_data(as_text=True))
            self.assertEqual(c.post('/api/invoice/xero',json={},headers=h).status_code,400)
            self.assertEqual(c.post('/api/invoice/contact/delete',json={'id':ct['id']},headers=h).status_code,200)
            self.assertEqual(c.get('/api/invoice').get_json()['contacts'],[])
        finally:s.DATA=old


class PasskeyTests(unittest.TestCase):
    def setUp(self):
        self.old=s.DATA;s.DATA=Path(tempfile.mkdtemp(prefix='gst-auth-'))
        self.c=app.test_client();self.c.get('/')
        with self.c.session_transaction() as sess:self.h={'X-CSRF-Token':sess['csrf']}
    def tearDown(self):
        s.DATA=self.old;os.environ.pop('AUTH_DISABLE',None)

    def test_register_options_and_no_gate_by_default(self):
        o=self.c.post('/api/auth/register/options',json={},headers=self.h).get_json()
        self.assertEqual(o['authenticatorSelection']['userVerification'],'required');self.assertTrue(o['challenge'])
        self.assertEqual(self.c.get('/api/invoice').status_code,200)  # 没启用时不挡
        self.assertEqual(self.c.post('/api/auth/enable',json={'enabled':True},headers=self.h).status_code,400)  # 没指纹不能启用

    def test_gate_blocks_until_login_and_keeps_open_paths(self):
        import passkeys
        s.save('auth.json',{'enabled':True,'credentials':[{'id':'abc','publicKey':'x','signCount':0,'name':'iPhone','created':'2026-11-10'}]})
        c=app.test_client()
        r=c.get('/');self.assertEqual((r.status_code,r.headers['Location']),(302,'/login'))
        self.assertEqual(c.get('/api/invoice').status_code,401)
        self.assertEqual(c.get('/login').status_code,200);self.assertEqual(c.get('/static/style.css').status_code,200)
        self.assertEqual(c.get('/healthz').status_code,200)
        self.assertNotEqual(c.get('/api/internal/x').status_code,302)
        self.assertEqual(c.post('/api/auth/login/verify',json={'credential':{'id':'zzz'}},headers={'X-CSRF-Token':c.get('/login').get_data(as_text=True) and ''}).status_code,403)  # 没有 CSRF 也进不去
        os.environ['AUTH_DISABLE']='1';self.assertEqual(c.get('/api/invoice').status_code,200)  # 紧急开关

    def test_enable_keeps_current_browser_in_and_last_key_protected(self):
        s.save('auth.json',{'enabled':False,'credentials':[{'id':'abc','publicKey':'x','signCount':0,'name':'iPhone','created':'2026-11-10'}]})
        self.assertEqual(self.c.post('/api/auth/enable',json={'enabled':True},headers=self.h).status_code,200)
        self.assertEqual(self.c.get('/api/invoice').status_code,200)  # 刚启用的浏览器不被锁
        self.assertEqual(self.c.post('/api/auth/delete',json={'id':'abc'},headers=self.h).status_code,400)  # 启用中不能删最后一个
        self.c.post('/api/auth/enable',json={'enabled':False},headers=self.h)
        self.assertEqual(self.c.post('/api/auth/delete',json={'id':'abc'},headers=self.h).status_code,200)
        self.assertEqual(self.c.get('/api/auth/status').get_json()['credentials'],[])


class XeroContactsTests(unittest.TestCase):
    def test_merge_keeps_local_memory_and_adds_new(self):
        import invoicing
        contacts={'a':{'id':'a','name':'Acme Ltd','email':'','lastInvoice':'INV-5','xeroId':'','codes':['200'],'templates':[{'description':'x'}]}}
        added,updated=invoicing.merge_xero_contacts(contacts,[
            {'ContactID':'X1','Name':'acme ltd','EmailAddress':'a@b.co','ContactStatus':'ACTIVE'},
            {'ContactID':'X2','Name':'New Co','EmailAddress':'bad','ContactStatus':'ACTIVE'},
            {'ContactID':'X3','Name':'Gone','ContactStatus':'ARCHIVED'}])
        self.assertEqual((added,updated),(1,1));a=contacts['a']
        self.assertEqual((a['xeroId'],a['email'],a['lastInvoice'],a['codes']),('X1','a@b.co','INV-5',['200']))
        new=[c for c in contacts.values() if c['name']=='New Co'][0];self.assertEqual((new['xeroId'],new['email']),('X2',''))
        self.assertEqual(len(contacts),2)

    def test_endpoint_paginates_and_saves(self):
        old=s.DATA,s.xero_get;s.DATA=Path(tempfile.mkdtemp(prefix='gst-xc-'));calls=[]
        def fake(path,params=None,connections=False):
            calls.append(params['page']);return {'Contacts':[{'ContactID':f'X{params["page"]}-{i}','Name':f'C{params["page"]}-{i}','ContactStatus':'ACTIVE'} for i in range(100 if params['page']==1 else 3)]}
        s.xero_get=fake
        try:
            c=app.test_client();c.get('/')
            with c.session_transaction() as sess:h={'X-CSRF-Token':sess['csrf']}
            r=c.post('/api/invoice/xero/contacts',json={},headers=h).get_json()
            self.assertEqual((r['downloaded'],r['added'],calls),(103,103,[1,2]))
        finally:s.DATA,s.xero_get=old


class XeroDraftTests(unittest.TestCase):
    def setUp(self):
        self.old=(s.DATA,s.broker_draft,s.broker_status);s.DATA=Path(tempfile.mkdtemp(prefix='gst-draft-'))
        s.xero_get=lambda path,params=None,connections=False:{'Invoices':[]}   # Xero 里还没有这个发票号
        self.sent=[];s.broker_status=lambda:{'authorized':True,'invoiceWrite':True}
        def fake(body):
            self.sent.append(body);return {'ok':True,'invoiceId':'ce710cd5-faba-4f8a-9546-a8be4b33c668','invoiceNumber':body['number'],'status':'DRAFT'}
        s.broker_draft=fake
        self.c=app.test_client();self.c.get('/')
        with self.c.session_transaction() as sess:self.h={'X-CSRF-Token':sess['csrf']}
    def tearDown(self):s.DATA,s.broker_draft,s.broker_status=self.old

    def body(self,cid,number='INV-0042'):
        return {'contactId':cid,'number':number,'date':'2026-11-10','due':'','reference':'','lines':[{'description':'Freight','code':'200','quantity':'2','unitAmount':'10.10','gst':True},{'description':'Fee','quantity':'1','unitAmount':'5','gst':False}]}

    def test_draft_flow_remembers_and_sends_only_draft_fields(self):
        import invoicing
        cid=self.c.post('/api/invoice/contact',json={'name':'Acme','lastInvoice':'INV-0041'},headers=self.h).get_json()['id']
        # 本地联系人还没有 Xero ID：按名称交给 Xero 匹配/新建（不再拦）
        self.assertEqual(self.c.post('/api/invoice/xero',json=self.body(cid,'INV-0040'),headers=self.h).status_code,200)
        self.assertEqual((self.sent[0]['contactName'],'contactId' in self.sent[0]),('Acme',False))
        d=s.read('invoicing.json',{});d['contacts'][cid]['xeroId']='ce710cd5-faba-4f8a-9546-a8be4b33c668';s.save('invoicing.json',d)
        self.assertTrue(self.c.get('/api/invoice').get_json()['xero']['draft'])
        r=self.c.post('/api/invoice/xero',json=self.body(cid),headers=self.h);self.assertEqual(r.status_code,200)
        sent=self.sent[1];self.assertEqual(set(sent),{'contactId','number','date','taxMode','lines','idempotencyKey'});self.assertEqual(sent['lines'][0],{'description':'Freight','quantity':2.0,'unitAmount':10.1,'gst':True,'accountCode':'200'})
        inv=r.get_json()['invoice'];self.assertEqual((inv['xero'],r.get_json()['next']),('draft','INV-0043'))
        self.assertEqual(self.c.post('/api/invoice/xero',json=self.body(cid),headers=self.h).status_code,400)  # 同号不能再开
        self.assertEqual(len(self.sent),2)
        self.assertEqual(invoicing.xero_draft_body(inv,{'name':'Acme','xeroId':sent['contactId']})['idempotencyKey'],sent['idempotencyKey'])  # 同内容同幂等键

    def test_xero_failure_leaves_nothing_local(self):
        cid=self.c.post('/api/invoice/contact',json={'name':'Acme'},headers=self.h).get_json()['id']
        d=s.read('invoicing.json',{});d['contacts'][cid]['xeroId']='ce710cd5-faba-4f8a-9546-a8be4b33c668';s.save('invoicing.json',d)
        def boom(body):raise ValueError('Xero 没有接受这张发票：x')
        s.broker_draft=boom
        self.assertEqual(self.c.post('/api/invoice/xero',json=self.body(cid),headers=self.h).status_code,400)
        self.assertEqual(self.c.get('/api/invoice').get_json()['invoices'],[])


class XeroNumberingTests(unittest.TestCase):
    def test_next_from_xero_uses_newest_prefix_and_max_number(self):
        import invoicing
        self.assertEqual(invoicing.next_from_xero(['INV-0102','INV-0101','INV-0099']),'INV-0103')
        self.assertEqual(invoicing.next_from_xero(['INV-0099','INV-0100']),'INV-0101')  # 不假设顺序，取同前缀最大
        self.assertEqual(invoicing.next_from_xero(['A-5','INV-0100','A-4']),'A-6')  # 以最新一张的前缀为准
        self.assertEqual(invoicing.next_from_xero(['abc','']),'');self.assertEqual(invoicing.next_from_xero([]),'')

    def test_history_gives_last_number_and_unique_lines(self):
        import invoicing
        last,items=invoicing.xero_history([
            {'InvoiceNumber':'INV-9','LineItems':[{'Description':'Freight','AccountCode':'200','UnitAmount':10.5,'Quantity':2},{'Description':'','UnitAmount':1}]},
            {'InvoiceNumber':'INV-8','LineItems':[{'Description':'freight','AccountCode':'201','UnitAmount':9},{'Description':'Handling','UnitAmount':None}]}])
        self.assertEqual(last,'INV-9');self.assertEqual([i['description'] for i in items],['Freight','Handling'])
        self.assertEqual((items[0]['code'],items[0]['unitAmount'],items[0]['quantity']),('200','10.5','2'))


class XeroIssueTests(unittest.TestCase):
    def setUp(self):
        self.old=(s.DATA,s.broker_draft,s.broker_status,s.broker_email,s.xero_get,s.broker_approve);s.DATA=Path(tempfile.mkdtemp(prefix='gst-issue-'))
        self.sent=[];self.mail=[];self.appr=[];s.broker_approve=lambda i:self.appr.append(i) or True;s.broker_status=lambda:{'authorized':True,'invoiceWrite':True}
        s.broker_draft=lambda b:(self.sent.append(b),{'ok':True,'invoiceId':'ce710cd5-faba-4f8a-9546-a8be4b33c668','status':'DRAFT'})[1]
        s.broker_email=lambda i:self.mail.append(i) or True
        self.xero_rows=[]   # Xero 里已有的销售发票
        def fake_get(path,params=None,connections=False):
            where=(params or {}).get('where','');rows=self.xero_rows
            if 'InvoiceNumber==' in where:rows=[r for r in rows if r['InvoiceNumber']==where.split('InvoiceNumber==')[1].strip('"')]
            return {'Invoices':rows}
        s.xero_get=fake_get;__import__('sys').modules['app']._ORG_NEXT['at']=0
        self.c=app.test_client();self.c.get('/')
        with self.c.session_transaction() as sess:self.h={'X-CSRF-Token':sess['csrf']}
        self.cid=self.c.post('/api/invoice/contact',json={'name':'Acme Ltd','email':'a@b.co'},headers=self.h).get_json()['id']
        d=s.read('invoicing.json',{});d['contacts'][self.cid]['xeroId']='ce710cd5-faba-4f8a-9546-a8be4b33c668';s.save('invoicing.json',d)
    def tearDown(self):s.DATA,s.broker_draft,s.broker_status,s.broker_email,s.xero_get,s.broker_approve=self.old

    def body(self,mode,number='INV-7'):
        return {'mode':mode,'contactId':self.cid,'number':number,'date':'2026-11-10','lines':[{'description':'Freight','quantity':'1','unitAmount':'100','gst':True}]}

    def test_draft_with_schedule_auto_sends_when_due(self):
        import app as A
        nz=datetime.now(A.NZ)+timedelta(hours=2);at=nz.strftime('%Y-%m-%dT%H:%M')
        body={'contactId':self.cid,'contactName':'Acme Ltd','email':'a@b.co','number':'INV-7','date':'2026-11-10','taxMode':'Inclusive','total':'100','lines':[{'description':'Freight','quantity':'1','unitAmount':'100','gst':True}]}
        r=self.c.post('/api/invoice/draft',json=dict(body,scheduleAt=at),headers=self.h).get_json()
        self.assertEqual((r['job']['payload']['mode'],r['job']['atNz']),('send',at.replace('T',' ')))
        d=s.read('invoicing.json',{});self.assertEqual(d['drafts'],[])   # 草稿转成定时任务
        self.assertEqual((self.sent,self.mail),([],[]))   # 登记时不上传
        d['scheduled'][0]['at']='2000-01-01T00:00:00Z';s.save('invoicing.json',d)
        A._run_scheduled()
        self.assertEqual((len(self.sent),len(self.appr),len(self.mail)),(1,1,1));self.assertEqual(s.read('invoicing.json',{})['scheduled'],[])
        # 时间已过或内容不全：草稿照样保存，不登记，说明原因
        r=self.c.post('/api/invoice/draft',json=dict(body,number='INV-8',scheduleAt='2020-01-01T09:00'),headers=self.h).get_json()
        self.assertIn('晚于现在',r['scheduleError']);self.assertNotIn('job',r)
        d=s.read('invoicing.json',{});self.assertEqual((len(d['drafts']),d['scheduled']),(1,[]))

    def test_manual_is_draft_and_never_emails(self):
        r=self.c.post('/api/invoice/xero',json=self.body('manual'),headers=self.h).get_json()
        self.assertEqual((r['invoice']['xero'],r['sent'],self.mail,self.appr),('draft',False,[],[]));self.assertNotIn('approve',self.sent[0])

    def test_send_approves_then_emails(self):
        r=self.c.post('/api/invoice/xero',json=self.body('send'),headers=self.h).get_json()
        self.assertEqual((r['invoice']['xero'],r['sent'],len(self.mail),len(self.appr)),('sent',True,1,1));self.assertNotIn('approve',self.sent[0])  # 永远先建草稿
        self.assertEqual(self.c.get('/api/invoice').get_json()['invoices'][0]['xero'],'sent')

    def test_number_taken_in_xero_with_same_content_is_not_duplicated(self):
        self.xero_rows=[{'InvoiceNumber':'INV-7','Status':'AUTHORISED','Total':115,'Contact':{'Name':'acme ltd'},'LineItems':[{'Description':'Freight'}]}]
        r=self.c.post('/api/invoice/xero',json=self.body('send'),headers=self.h)
        self.assertEqual(r.status_code,400);self.assertIn('内容相同',r.get_json()['error']);self.assertEqual((self.sent,self.mail),([],[]))

    def test_number_taken_in_xero_with_other_content_gets_new_number(self):
        self.xero_rows=[{'InvoiceNumber':'INV-7','Status':'AUTHORISED','Total':59.66,'Contact':{'Name':'Other'},'LineItems':[{'Description':'x'}]},
                        {'InvoiceNumber':'INV-9','Status':'AUTHORISED','Total':1,'Contact':{'Name':'Other'},'LineItems':[]}]
        r=self.c.post('/api/invoice/xero',json=self.body('send'),headers=self.h).get_json()
        self.assertEqual(r['renumbered'],{'from':'INV-7','to':'INV-10'});self.assertEqual(r['invoice']['number'],'INV-10')
        self.assertIn('INV-7',r['invoice']['note']);self.assertEqual(self.sent[0]['number'],'INV-10');self.assertEqual(len(self.mail),1)

    def test_voided_same_number_is_not_reusable(self):
        self.xero_rows=[{'InvoiceNumber':'INV-7','Status':'VOIDED','Total':115,'Contact':{'Name':'Acme Ltd'},'LineItems':[{'Description':'Freight'}]}]
        r=self.c.post('/api/invoice/xero',json=self.body('manual'),headers=self.h).get_json()
        self.assertEqual(r['renumbered']['from'],'INV-7')

    def test_send_needs_email_and_bad_mode_rejected(self):
        d=s.read('invoicing.json',{});d['contacts'][self.cid]['email']='';s.save('invoicing.json',d)
        self.assertEqual(self.c.post('/api/invoice/xero',json=self.body('send'),headers=self.h).status_code,400);self.assertEqual(self.sent,[])
        self.assertEqual(self.c.post('/api/invoice/xero',json=self.body('nope'),headers=self.h).status_code,400)

    def test_email_failure_keeps_approved_record_and_warns(self):
        def fail(i):raise ValueError('Xero 没能发送邮件：x')
        s.broker_email=fail
        r=self.c.post('/api/invoice/xero',json=self.body('send'),headers=self.h).get_json()
        self.assertEqual((r['invoice']['xero'],r['sent']),('approved',False));self.assertIn('没能发送',r['emailError'])
        self.assertEqual(self.c.post('/api/invoice/xero',json=self.body('send'),headers=self.h).status_code,400)  # 同号不能再开

    def test_approve_failure_keeps_draft_and_never_emails(self):
        def no(i):raise ValueError('Xero 没有批准这张发票：x')
        s.broker_approve=no
        r=self.c.post('/api/invoice/xero',json=self.body('send'),headers=self.h).get_json()
        self.assertEqual((r['invoice']['xero'],r['sent'],self.mail),('draft',False,[]));self.assertIn('没有批准',r['approveError'])
        self.assertEqual(self.c.get('/api/invoice').get_json()['invoices'][0]['xero'],'draft')
        self.assertEqual(self.c.post('/api/invoice/xero',json=self.body('send'),headers=self.h).status_code,400)  # 这个号已用掉，不重复开


    def test_lookup_returns_org_next_last_and_remembers_lines(self):
        calls=[]
        def fake(path,params=None,connections=False):
            calls.append(params)
            if 'Contact.ContactID' in params['where']:return {'Invoices':[{'InvoiceNumber':'INV-0050','LineItems':[{'Description':'Freight','AccountCode':'200','UnitAmount':12,'Quantity':1}]}]}
            return {'Invoices':[{'InvoiceNumber':'INV-0060'},{'InvoiceNumber':'INV-0059'}]}
        s.xero_get=fake;import app as appmod;appmod._ORG_NEXT['at']=0
        r=self.c.post('/api/invoice/xero/lookup',json={'contactId':self.cid},headers=self.h).get_json()
        self.assertEqual((r['next'],r['last'],r['added']),('INV-0061','INV-0050',1))
        self.assertEqual(r['contact']['templates'][0]['description'],'Freight');self.assertEqual(r['contact']['lastInvoice'],'INV-0050')
        self.assertTrue(all(p['where'].startswith('Type=="ACCREC"') for p in calls))


class BrokerTimeoutTests(unittest.TestCase):
    def test_timeouts_become_clear_messages(self):
        import requests
        old=s.SESSION.post
        def boom(*a,**k):raise requests.Timeout()
        s.SESSION.post=boom
        try:
            os.environ['XERO_BROKER_URL']='http://broker.invalid';(s.DATA/'gst-broker-key').write_text('k'*40)
            with self.assertRaisesRegex(ValueError,'可能已经创建'):s.broker_draft({})
            with self.assertRaisesRegex(ValueError,'可能已经发出'):s.broker_email('ce710cd5-faba-4f8a-9546-a8be4b33c668')
        finally:s.SESSION.post=old;os.environ.pop('XERO_BROKER_URL',None)


class InvoiceSheetTests(unittest.TestCase):
    def test_tax_modes_and_discount_amounts(self):
        import invoicing
        c={'id':'c1','name':'A'}
        def tot(mode,**kw):
            ln={'description':'x','quantity':'1','unitAmount':'115','gst':True}|kw
            i=invoicing.clean_invoice({'number':'1','date':'2026-11-10','taxMode':mode,'lines':[ln]},c);return (i['subtotal'],i['gst'],i['total'])
        self.assertEqual(tot('Inclusive'),('100.00','15.00','115.00'))   # 含税：115 里含 15
        self.assertEqual(tot('Exclusive'),('115.00','17.25','132.25'))
        self.assertEqual(tot('NoTax'),('115.00','0.00','115.00'))
        self.assertEqual(tot('Exclusive',gst=False),('115.00','0.00','115.00'))
        self.assertEqual(tot('Exclusive',discount='10'),('103.50','15.53','119.03'))
        with self.assertRaises(ValueError):tot('Weird')
        with self.assertRaises(ValueError):tot('Exclusive',discount='101')

    def test_draft_body_uses_id_or_name(self):
        import invoicing
        inv=invoicing.clean_invoice({'number':'1','date':'2026-11-10','taxMode':'Inclusive','lines':[{'description':'x','quantity':'1','unitAmount':'10','discount':'5','gst':True}]},{'id':'c','name':'N'})
        b=invoicing.xero_draft_body(inv,{'name':'New Co','xeroId':''},'a@b.co')
        self.assertEqual((b['contactName'],b['contactEmail'],'contactId' in b,b['taxMode'],b['lines'][0]['discount']),('New Co','a@b.co',False,'Inclusive',5.0))
        b=invoicing.xero_draft_body(inv,{'name':'New Co','xeroId':'X1'},'a@b.co')
        self.assertEqual((b['contactId'],'contactName' in b),('X1',False))


class NewContactIssueTests(unittest.TestCase):
    def setUp(self):
        self.old=(s.DATA,s.broker_draft,s.broker_status,s.broker_email,s.xero_get,s.broker_approve);s.DATA=Path(tempfile.mkdtemp(prefix='gst-newc-'))
        s.xero_get=lambda path,params=None,connections=False:{'Invoices':[]}   # Xero 里还没有这个发票号
        self.sent=[];s.broker_status=lambda:{'authorized':True,'invoiceWrite':True}
        s.broker_draft=lambda b:(self.sent.append(b),{'ok':True,'invoiceId':'ce710cd5-faba-4f8a-9546-a8be4b33c668','status':'DRAFT','contactId':'11111111-2222-3333-4444-555555555555'})[1]
        s.broker_approve=lambda i:True;s.broker_email=lambda i:True
        self.c=app.test_client();self.c.get('/')
        with self.c.session_transaction() as sess:self.h={'X-CSRF-Token':sess['csrf']}
    def tearDown(self):s.DATA,s.broker_draft,s.broker_status,s.broker_email,s.xero_get,s.broker_approve=self.old

    def body(self,**kw):
        return {'mode':'manual','contactName':'  Brand New  Ltd ','contactEmail':'x@y.co','taxMode':'Inclusive','number':'INV-1','date':'2026-11-10','lines':[{'description':'Freight','code':'200','quantity':'1','unitAmount':'115','gst':True}]}|kw

    def test_unknown_name_becomes_new_saved_contact_after_xero_success(self):
        r=self.c.post('/api/invoice/xero',json=self.body(),headers=self.h);self.assertEqual(r.status_code,200)
        sent=self.sent[0];self.assertEqual((sent['contactName'],sent['contactEmail'],'contactId' in sent),('Brand New Ltd','x@y.co',False))
        k=self.c.get('/api/invoice').get_json()['contacts'];self.assertEqual(len(k),1)
        self.assertEqual((k[0]['name'],k[0]['email'],k[0]['xeroId'],k[0]['lastInvoice']),('Brand New Ltd','x@y.co','11111111-2222-3333-4444-555555555555','INV-1'))
        # 再开一张：同名（大小写不同）命中已保存的联系人，用 Xero ID，不再新建
        r=self.c.post('/api/invoice/xero',json=self.body(contactName='brand new ltd',number='INV-2'),headers=self.h);self.assertEqual(r.status_code,200)
        self.assertEqual((self.sent[1]['contactId'],'contactName' in self.sent[1]),('11111111-2222-3333-4444-555555555555',False));self.assertEqual(len(self.c.get('/api/invoice').get_json()['contacts']),1)

    def test_failure_does_not_save_the_new_contact(self):
        def boom(b):raise ValueError('Xero 没有接受这张发票：x')
        s.broker_draft=boom
        self.assertEqual(self.c.post('/api/invoice/xero',json=self.body(),headers=self.h).status_code,400)
        self.assertEqual(self.c.get('/api/invoice').get_json()['contacts'],[])
        self.assertEqual(self.c.post('/api/invoice/xero',json=self.body(contactName=''),headers=self.h).status_code,400)
        self.assertEqual(self.c.post('/api/invoice/xero',json=self.body(mode='send',contactEmail=''),headers=self.h).status_code,400)  # 新联系人直接发送要邮箱

    def test_lookup_without_contact_gives_org_next(self):
        s.xero_get=lambda path,params=None,connections=False:{'Invoices':[{'InvoiceNumber':'INV-0912'}]}
        import app as appmod;appmod._ORG_NEXT['at']=0
        self.assertEqual(self.c.post('/api/invoice/xero/lookup',json={},headers=self.h).get_json()['next'],'INV-0913')


class TermsTreeTests(unittest.TestCase):
    def test_clean_terms_levels_leaf_fields_and_limits(self):
        import invoicing
        tree=[{'name':'运费','children':[{'name':'空运','children':[{'name':'1kg 起','description':'Air freight','code':'200','unitAmount':'12.5'}]},{'name':'海运','unitAmount':'3'}]},{'name':'杂费'}]
        out=invoicing.clean_terms(tree)
        leaf=out[0]['children'][0]['children'][0]
        self.assertEqual((leaf['description'],leaf['code'],leaf['unitAmount'],leaf['quantity'],leaf['gst']),('Air freight','200','12.5','1',True))
        self.assertEqual(out[0]['children'][1]['suffix'],'');self.assertEqual(invoicing.clean_terms([{'name':'Week','suffix':'lastweek'},{'name':'X','suffix':'evil'}])[1]['suffix'],'')
        self.assertEqual(invoicing.clean_terms([{'name':'Week','suffix':'lastweek'}])[0]['suffix'],'lastweek')
        for v in ('pickweek','pickdate'):self.assertEqual(invoicing.clean_terms([{'name':'Week','suffix':v}])[0]['suffix'],v)
        self.assertEqual(out[0]['children'][1]['description'],'');self.assertEqual(out[1]['children'],[]);self.assertTrue(out[0]['id'])
        deep=[{'name':'a','children':[{'name':'b','children':[{'name':'c','children':[{'name':'d'}]}]}]}]
        for bad in (deep,[{'name':''}],[{'name':'x'},{'name':'X'}],[{'name':'x','code':'bad code!'}],[{'name':'x','unitAmount':'abc'}],'nope'):
            with self.assertRaises(ValueError):invoicing.clean_terms(bad)

    def test_terms_endpoints_roundtrip_and_do_not_touch_contacts(self):
        old=s.DATA;s.DATA=Path(tempfile.mkdtemp(prefix='gst-terms-tree-'))
        try:
            c=app.test_client();c.get('/')
            with c.session_transaction() as sess:h={'X-CSRF-Token':sess['csrf']}
            self.assertEqual(c.get('/api/invoice/terms').get_json()['terms'],[])
            cid=c.post('/api/invoice/contact',json={'name':'Acme'},headers=h).get_json()['id']
            r=c.post('/api/invoice/terms',json={'terms':[{'name':'运费','children':[{'name':'空运','unitAmount':'10'}]}]},headers=h);self.assertEqual(r.status_code,200)
            self.assertEqual(c.get('/api/invoice/terms').get_json()['terms'][0]['children'][0]['unitAmount'],'10')
            self.assertEqual([x['id'] for x in c.get('/api/invoice').get_json()['contacts']],[cid])
            c.post('/api/invoice/contact',json={'name':'Beta'},headers=h)  # 保存联系人不能冲掉关联词
            self.assertEqual(len(c.get('/api/invoice/terms').get_json()['terms']),1)
            self.assertEqual(c.post('/api/invoice/terms',json={'terms':[{'name':''}]},headers=h).status_code,400)
        finally:s.DATA=old


class HistoryAndDraftTests(unittest.TestCase):
    def setUp(self):
        self.old=(s.DATA,s.broker_draft,s.broker_status,s.broker_email,s.xero_get,s.broker_approve);s.DATA=Path(tempfile.mkdtemp(prefix='gst-hist-'))
        self.appr=[];self.mail=[];s.broker_status=lambda:{'authorized':True,'invoiceWrite':True}
        s.broker_draft=lambda b:{'ok':True,'invoiceId':'ce710cd5-faba-4f8a-9546-a8be4b33c668','status':'DRAFT','contactId':'11111111-2222-3333-4444-555555555555'}
        s.broker_approve=lambda i:self.appr.append(i) or True;s.broker_email=lambda i:self.mail.append(i) or True
        s.xero_get=lambda path,params=None,connections=False:{'Invoices':[]}   # Xero 里还没有这个发票号
        self.c=app.test_client();self.c.get('/')
        with self.c.session_transaction() as sess:self.h={'X-CSRF-Token':sess['csrf']}
    def tearDown(self):s.DATA,s.broker_draft,s.broker_status,s.broker_email,s.xero_get,s.broker_approve=self.old

    def draft(self,**kw):
        return {'contactName':'Acme Ltd','email':'a@b.co','number':'INV-5','date':'2026-11-10','due':'2026-11-24','taxMode':'Inclusive','total':'149.9','lines':[{'description':'Mainfreight Week 202645','unitAmount':'88.86+61.04','quantity':'1','code':'202','gst':True}]}|kw

    def test_save_update_delete_draft_allows_incomplete_and_rejects_empty(self):
        r=self.c.post('/api/invoice/draft',json=self.draft(),headers=self.h).get_json()['draft']
        self.assertEqual((r['lines'][0]['unitAmount'],r['total']),('88.86+61.04','149.90'))  # 算式原样保留，以后继续编辑
        r2=self.c.post('/api/invoice/draft',json=self.draft(id=r['id'],number='INV-6'),headers=self.h).get_json()['draft']
        rows=self.c.get('/api/invoice/history').get_json()['rows'];self.assertEqual((len(rows),rows[0]['number'],rows[0]['status'],rows[0]['kind']),(1,'INV-6','localdraft','draft'))
        self.assertEqual([x['number'] for x in self.c.get('/api/invoice').get_json()['drafts']],['INV-6'])  # 发票页下面列的就是本地草稿
        self.assertEqual(self.c.post('/api/invoice/draft',json={'contactName':'','lines':[]},headers=self.h).status_code,400)
        self.assertEqual(self.c.post('/api/invoice/draft/delete',json={'id':r2['id']},headers=self.h).status_code,200)
        self.assertEqual(self.c.get('/api/invoice/history').get_json()['rows'],[])

    def test_issuing_from_a_draft_removes_it(self):
        did=self.c.post('/api/invoice/draft',json=self.draft(),headers=self.h).get_json()['draft']['id']
        body={'mode':'send','draftId':did,'contactName':'Acme Ltd','contactEmail':'a@b.co','taxMode':'Inclusive','number':'INV-5','date':'2026-11-10','lines':[{'description':'x','quantity':'1','unitAmount':'149.9','gst':True}]}
        self.assertEqual(self.c.post('/api/invoice/xero',json=body,headers=self.h).status_code,200)
        rows=self.c.get('/api/invoice/history').get_json()['rows'];self.assertEqual([(r['kind'],r['status']) for r in rows],[('invoice','sent')])
        self.assertEqual(self.c.get('/api/invoice').get_json()['drafts'],[])  # 开票成功后草稿从发票页下面消失

    def test_save_draft_never_calls_xero_and_old_sync_data_is_dropped(self):
        calls=[];s.broker_draft=lambda b:calls.append(b);s.broker_approve=lambda i:calls.append(i);s.broker_email=lambda i:calls.append(i);s.xero_get=lambda *a,**k:calls.append(a)
        self.c.post('/api/invoice/draft',json=self.draft(),headers=self.h)
        self.assertEqual(calls,[])  # 保存草稿：只存本地，不碰 Xero
        self.assertEqual(self.c.post('/api/invoice/xero/sync',json={},headers=self.h).status_code,404)  # 同步功能已终止
        d=s.read('invoicing.json',{});d['xeroInvoices']=[{'xeroId':'x'}];d['xeroSyncedAt']='2026-11-11T00:00:00Z';s.save('invoicing.json',d)  # 模拟已同步的旧数据
        self.assertEqual(self.c.get('/api/invoice/history').get_json()['rows'][0]['kind'],'draft')  # 历史页不显示它
        self.c.post('/api/invoice/contact',json={'name':'Zed'},headers=self.h)  # 任何一次保存都会把旧同步数据清掉
        left=s.read('invoicing.json',{});self.assertNotIn('xeroInvoices',left);self.assertNotIn('xeroSyncedAt',left);self.assertEqual(len(left['drafts']),1)

    def test_send_existing_approves_then_emails_and_handles_states(self):
        r=self.c.post('/api/invoice/xero',json={'mode':'manual','contactName':'Acme Ltd','contactEmail':'a@b.co','taxMode':'Inclusive','number':'INV-9','date':'2026-11-10','lines':[{'description':'x','quantity':'1','unitAmount':'10','gst':True}]},headers=self.h).get_json()
        xid=r['invoice']['xeroId']
        out=self.c.post('/api/invoice/send-existing',json={'xeroId':xid},headers=self.h).get_json()
        self.assertEqual((out['sent'],self.appr,self.mail),(True,[xid],[xid]));self.assertEqual(self.c.get('/api/invoice/history').get_json()['rows'][0]['status'],'sent')
        self.assertEqual(self.c.post('/api/invoice/send-existing',json={'xeroId':xid},headers=self.h).status_code,400)  # 已发送，不能再发
        self.assertEqual(self.c.post('/api/invoice/send-existing',json={'xeroId':'nope'},headers=self.h).status_code,400)

    def test_send_existing_email_only_after_earlier_email_failure(self):
        def fail(i):raise ValueError('Xero 没能发送邮件：x')
        s.broker_email=fail
        r=self.c.post('/api/invoice/xero',json={'mode':'send','contactName':'Acme Ltd','contactEmail':'a@b.co','taxMode':'Inclusive','number':'INV-9','date':'2026-11-10','lines':[{'description':'x','quantity':'1','unitAmount':'10','gst':True}]},headers=self.h).get_json()
        self.assertEqual(r['invoice']['xero'],'approved');xid=r['invoice']['xeroId']
        s.broker_email=lambda i:self.mail.append(i) or True;self.appr.clear()
        out=self.c.post('/api/invoice/send-existing',json={'xeroId':xid},headers=self.h).get_json()
        self.assertEqual((out['sent'],self.appr,self.mail),(True,[],[xid]))  # 已批准过，不再批准，只补发邮件



class PayrollProxyTests(unittest.TestCase):
    """工资页直接嵌入：片段缓存与提交代理（不调用真实工资服务）。"""
    class Resp:
        def __init__(self,body,status=200):self.body=body;self.status=status
        def read(self):return self.body
        def __enter__(self):return self
        def __exit__(self,*a):return False
    def setUp(self):
        import app as a
        self.a=a;a._PR.clear();a._PR_BUSY.clear();app.config['TESTING']=True;self.c=app.test_client();self.c.get('/')
        with self.c.session_transaction() as session:self.csrf=session['csrf']
        self.h={'X-CSRF-Token':self.csrf};self.calls=[]
    def fake(self,html='<p>cycle</p>',post_body=b'{"payRunId":"r1"}',post_status=200):
        def opener(req,timeout=0):
            url=req if isinstance(req,str) else req.full_url
            self.calls.append((url,getattr(req,'headers',{}),getattr(req,'data',None)))
            if not isinstance(req,str) and req.data is not None:
                if post_status!=200:
                    import io,urllib.error
                    raise urllib.error.HTTPError(url,post_status,'x',{},io.BytesIO(post_body))
                return self.Resp(post_body)
            return self.Resp(html.encode())
        return patch('app.urllib.request.urlopen',side_effect=opener)
    def test_fragment_validates_view_and_caches(self):
        self.assertEqual(self.c.get('/api/payroll/fragment?view=x').status_code,400)
        with self.fake():
            r=self.c.get('/api/payroll/fragment?view=cycle').get_json()
            self.assertEqual((r['html'],r['stale']),('<p>cycle</p>',False));self.assertIn('fragment=1&view=cycle',self.calls[0][0])
            self.c.get('/api/payroll/fragment?view=cycle');self.assertEqual(len(self.calls),1)  # 20 秒内直接用缓存，不再请求工资服务
    def test_stale_returns_old_then_refreshes_in_background(self):
        self.a._PR['cycle']=(__import__('time').time()-60,'<p>old</p>')
        with self.fake('<p>new</p>'):
            r=self.c.get('/api/payroll/fragment?view=cycle').get_json()
            self.assertEqual((r['html'],r['stale']),('<p>old</p>',True))   # 先给旧的，不让页面等 Xero
            for t in __import__('threading').enumerate():
                if t is not __import__('threading').current_thread() and t.daemon:t.join(2)
            self.assertEqual(self.a._PR['cycle'][1],'<p>new</p>')
    def test_week_view_is_accepted(self):
        with self.fake('<div class="wk"></div>'):
            r=self.c.get('/api/payroll/fragment?view=week').get_json()
            self.assertEqual(r['html'],'<div class="wk"></div>');self.assertIn('fragment=1&view=week',self.calls[0][0])
    def test_fragment_error_is_clear(self):
        with patch('app.urllib.request.urlopen',side_effect=OSError('down')):
            r=self.c.get('/api/payroll/fragment?view=bonus');self.assertEqual(r.status_code,502);self.assertIn('工资服务暂时无法读取',r.get_json()['error'])
    def test_draft_proxy_needs_csrf_and_forwards_origin(self):
        self.assertEqual(self.c.post('/api/payroll/draft',json={'bonus':'1'}).status_code,403)
        self.assertEqual(self.c.post('/api/payroll/draft',json={},headers=self.h).status_code,400)
        self.a._PR['cycle']=(__import__('time').time(),'<p>x</p>')
        with self.fake():
            r=self.c.post('/api/payroll/draft',json={'bonus':'100.00'},headers=self.h)
            self.assertEqual((r.status_code,r.get_json()['payRunId']),(200,'r1'))
            url,hdr,data=self.calls[0];self.assertTrue(url.endswith('/api/draft'));self.assertEqual(json.loads(data),{'bonus':'100.00'})
            self.assertEqual({k.lower():v for k,v in hdr.items()}['origin'],self.a.PAYROLL_ORIGIN)
        self.assertEqual(self.a._PR,{})   # 提交后缓存作废
    def test_upstream_error_status_and_message_pass_through(self):
        with self.fake(post_body='{"message":"Draft 已锁定"}'.encode(),post_status=409):
            r=self.c.post('/api/payroll/draft',json={'bonus':'1'},headers=self.h)
            self.assertEqual((r.status_code,r.get_json()['message']),(409,'Draft 已锁定'))
    def test_transfer_click_proxy(self):
        self.assertEqual(self.c.post('/api/payroll/transfer-click',json={}).status_code,403)
        with self.fake(post_body=b'{"clickedAt":"t"}'):
            r=self.c.post('/api/payroll/transfer-click',json={},headers=self.h);self.assertEqual((r.status_code,r.get_json()['clickedAt']),(200,'t'))
            self.assertTrue(self.calls[0][0].endswith('/api/transfer-click'))

class TransferCheckTests(unittest.TestCase):
    """工资页“去转账”：Xero 里有已对账的同金额支出才算已转账。"""
    def setUp(self):
        import app as a
        self.a=a;a._TC.clear();app.config['TESTING']=True;self.c=app.test_client()
    def rows(self,**kw):
        r={'Type':'SPEND','Status':'AUTHORISED','IsReconciled':True,'Total':362.36,'DateString':'2026-11-09T00:00:00','Contact':{'Name':'MINGYUAN ZHONG'}};r.update(kw);return {'BankTransactions':[r]}
    def get(self,rows,amount='362.36'):
        with patch('sources.xero_get',return_value=rows) as g:
            return self.c.get('/api/payroll/transfer-check?period=2026-11-09&amount='+amount),g
    def test_reconciled_spend_with_same_amount_is_done(self):
        r,g=self.get(self.rows());d=r.get_json()
        self.assertEqual((d['done'],d['date'],d['contact']),(True,'2026-11-09','MINGYUAN ZHONG'))
        self.assertEqual(g.call_args[0][1]['where'],'Date>=DateTime(2026,11,7)')   # 周期开始前 2 天起
    def test_not_done_when_unreconciled_other_amount_or_type(self):
        for kw in ({'IsReconciled':False},{'Total':362.35},{'Type':'RECEIVE'},{'Status':'DELETED'}):
            self.a._TC.clear();self.assertFalse(self.get(self.rows(**kw))[0].get_json()['done'],kw)
    def test_done_is_cached_but_not_found_retries_after_a_while(self):
        r,g=self.get(self.rows());self.assertTrue(r.get_json()['done'])
        r,g=self.get({'BankTransactions':[]});self.assertTrue(r.get_json()['done']);g.assert_not_called()   # 找到过就不再问 Xero
        self.a._TC.clear();self.get({'BankTransactions':[]});r,g=self.get(self.rows());self.assertFalse(r.get_json()['done']);g.assert_not_called()   # 没找到：10 分钟内不重复问
        k=next(iter(self.a._TC));self.a._TC[k]=(0,self.a._TC[k][1]);r,g=self.get(self.rows());self.assertTrue(r.get_json()['done'])
    def test_xero_failure_is_not_done_and_not_cached(self):
        with patch('sources.xero_get',side_effect=ValueError('Xero 请求频率受限')):
            d=self.c.get('/api/payroll/transfer-check?period=2026-11-09&amount=362.36').get_json()
        self.assertEqual((d['done'],'频率' in d['error']),(False,True));self.assertEqual(self.a._TC,{})
    def test_bad_params(self):
        for q in ('period=x&amount=1.00','period=2026-11-09&amount=abc','period=2026-11-09&amount=1'):
            self.assertEqual(self.c.get('/api/payroll/transfer-check?'+q).status_code,400,q)


class MultilineDescriptionTests(unittest.TestCase):
    """一条明细里多行说明（Daily Bread：标题 + 每个地点一行）。"""
    def setUp(self):
        global invoicing
        import invoicing
    DESC='Delivery for DB\n3 Nov - SecuitEase\n  5 Nov -   Te Papa \n\n'
    def inv(self,desc=None):
        return {'contactName':'Daily Bread','date':'2026-11-10','due':'2026-11-24','number':'INV-1','taxMode':'Inclusive',
                'lines':[{'description':self.DESC if desc is None else desc,'code':'223','quantity':'2','unitAmount':'30','gst':True}]}
    def test_invoice_keeps_line_breaks_and_cleans_blanks(self):
        out=invoicing.clean_invoice(self.inv(),{'id':'c1','name':'Daily Bread'})
        self.assertEqual(out['lines'][0]['description'],'Delivery for DB\n3 Nov - SecuitEase\n5 Nov - Te Papa')
        self.assertEqual((out['lines'][0]['quantity'],out['total']),('2','60.00'))
    def test_empty_or_too_long_description_rejected(self):
        with self.assertRaises(ValueError):invoicing.clean_invoice(self.inv(' \n \n'),{'id':'c1','name':'D'})
        with self.assertRaises(ValueError):invoicing.clean_invoice(self.inv('x\n'*300),{'id':'c1','name':'D'})
    def test_xero_body_carries_newlines(self):
        inv=invoicing.clean_invoice(self.inv(),{'id':'c1','name':'Daily Bread'})
        body=invoicing.xero_draft_body(inv,{'id':'c1','xeroId':'11111111-1111-1111-1111-111111111111','name':'Daily Bread'},'')
        self.assertEqual(body['lines'][0]['description'],'Delivery for DB\n3 Nov - SecuitEase\n5 Nov - Te Papa')
    def test_draft_keeps_lines_and_list_shows_one_line_summary(self):
        d=invoicing.clean_draft({'contactName':'Daily Bread','lines':[{'description':self.DESC,'quantity':'2','unitAmount':'30'}]})
        self.assertEqual(d['lines'][0]['description'],'Delivery for DB\n3 Nov - SecuitEase\n5 Nov - Te Papa')
        self.assertEqual(invoicing._content(d['lines']),'Delivery for DB / 3 Nov - SecuitEase / 5 Nov - Te Papa')
    def test_terms_join_and_pickday(self):
        t=invoicing.clean_terms([{'name':'Daily Bread','description':'Delivery for DB','join':'lines','children':[{'name':'SecuitEase','suffix':'pickday','code':'220','unitAmount':'30'},{'name':'X','join':'evil','suffix':'nope'}]}])
        self.assertEqual((t[0]['join'],t[0]['children'][0]['suffix'],t[0]['children'][1]['join'],t[0]['children'][1]['suffix']),('lines','pickday','',''))
        self.assertEqual(t[0]['description'],'Delivery for DB')   # 有下级的主菜单也保存开票内容（标题行）



class AnnualFillTests(unittest.TestCase):
    """复制文本后填年度表：只填空着的明细格，已有不同的数不覆盖。"""
    def book(self,filled=None):
        from datetime import datetime
        wb=Workbook();ws=wb.active;ws.title='GST RETURN - 2026'
        ws['C2']='Sales-Milk Powder';ws['D2']='Sales-Overseas'
        for i,(y,m) in enumerate([(2026,m) for m in range(4,13)]+[(2027,m) for m in range(1,4)]):
            r=3+i;ws.cell(r,2).value=datetime(y,m,1);ws[f'C{r}']=f'=K{r}+L{r}';ws[f'D{r}']=f'=I{r}+J{r}';ws[f'F{r}']=0;ws[f'G{r}']=f'=SUM(C{r}:F{r})'
        ws['G15']='=SUM(G3:G14)'
        for c,v in (filled or {}).items():ws[c]=v
        out=tempfile.mkdtemp(prefix='gst-annual-');p=Path(out)/'GST RETURN - Annual.xlsx';wb.save(p);return Path(out),p
    def snap(self,**kw):
        v=lambda x:{'value':x}
        return {'id':'abc','complete':True,'months':[{'month':'2026-10','values':{'goods':v('1495.77'),'deduction':v('20.20'),'freight':v('225.46'),'milk_cost':v('200.00'),'milk_profit':v('60.00')}}],**kw}
    def cells(self,p):
        from openpyxl import load_workbook
        ws=load_workbook(p)['GST RETURN - 2026'];return [ws[f'{c}9'].value for c in 'IJKL']
    def test_fills_blank_cells_and_reads_back(self):
        import annual_fill,history_import
        d,p=self.book();res=annual_fill.fill(d,p,self.snap())
        self.assertEqual((res['filled'],res['skipped']),(['2026-10'],[]));self.assertEqual(self.cells(p),[1475.57,225.46,200.0,60.0])
        r=history_import.parse_history(p.read_bytes())['rows']['2026-10'];self.assertEqual((r['milk'],r['health']),('260.00','1701.03'))
        self.assertEqual(len(list((d/'annual-fill-backups').iterdir())),1)  # 写前备份
    def test_second_run_changes_nothing(self):
        import annual_fill
        d,p=self.book();annual_fill.fill(d,p,self.snap());raw=p.read_bytes()
        res=annual_fill.fill(d,p,self.snap());self.assertEqual((res['filled'],res['same']),([],['2026-10']));self.assertEqual(p.read_bytes(),raw)
    def test_existing_different_value_is_not_overwritten(self):
        import annual_fill
        d,p=self.book({'I9':1000,'J9':1,'K9':2,'L9':3});raw=p.read_bytes()
        res=annual_fill.fill(d,p,self.snap());self.assertEqual(res['filled'],[]);self.assertIn('没有覆盖',res['skipped'][0]['reason']);self.assertEqual(p.read_bytes(),raw)
    def test_incomplete_or_open_workbook_refused(self):
        import annual_fill
        d,p=self.book()
        with self.assertRaises(ValueError):annual_fill.fill(d,p,self.snap(complete=False))
        (d/'~$GST RETURN - Annual.xlsx').write_text('x')
        with self.assertRaises(ValueError):annual_fill.fill(d,p,self.snap())

class MilkMappingKeepTests(unittest.TestCase):
    """NAS 奶粉发货记录追加新行时，已确认月份的格子值不变就保留映射；值变了才作废。"""
    def setUp(self):
        self.dir=Path(tempfile.mkdtemp());self.old=s.DATA;s.DATA=Path(tempfile.mkdtemp())
        self.env=patch.dict(os.environ,{'MILK_NAS_DIR':str(self.dir)});self.env.start()
    def tearDown(self):self.env.stop();s.DATA=self.old
    def write(self,**cells):
        wb=Workbook()
        for k,v in cells.items():wb.active[k]=v
        wb.save(self.dir/'奶粉发货记录2026.xlsx')
    def test_append_keeps_changed_drops(self):
        self.write(A27=12.5);s.sync_nas();s.save('milk-mappings.json',{'2026-08':{'cells':['A27']}})
        self.assertEqual(s.milk('2026-08'),'12.50')
        self.write(A27=12.5,A40=99);s.sync_nas()
        self.assertEqual(s.milk('2026-08'),'12.50')
        self.write(A27=13,A40=99);s.sync_nas()
        self.assertEqual(s.read('milk-mappings.json',{}),{})
        with self.assertRaises(ValueError):s.milk('2026-08')

class TemplateLimitTests(unittest.TestCase):
    """开过票的长描述（≤500、多行）存成常用内容后，删除其中一个不能再因 200 字上限失败。"""
    def test_long_multiline_template_roundtrip(self):
        import invoicing
        c={'id':'x','name':'A','email':'','lastInvoice':'','xeroId':'','codes':[],'templates':[]}
        inv=invoicing.clean_invoice({'number':'INV-1','date':'2026-12-01','lines':[{'description':'line1\n'+'x'*250,'unitAmount':'1'},{'description':'Short','unitAmount':'1'}]},c)
        invoicing.remember(c,inv)
        self.assertTrue(c['templates'][1]['description'].startswith('line1\nx'))
        out=invoicing.clean_contact({'name':'A','templates':c['templates'][1:]},c)
        self.assertEqual(len(out['templates']),1)
        with self.assertRaises(ValueError):invoicing.clean_template({'description':'x'*(invoicing.MAX_DESC+1)})

class OrgWideNumberTests(unittest.TestCase):
    def test_local_duplicate_across_contacts(self):
        import app as a
        d={'invoices':[{'number':'INV-0009','contactName':'Other Ltd'}]}
        with self.assertRaises(ValueError):a._local_dup(d,'inv-0009 ')
        a._local_dup(d,'INV-0010')

class ActualFreightTests(unittest.TestCase):
    """2026-12 起运费 = 订单实收（用户 2026-12-10）；钱芳不再扣差价，也不读 E2 运费。此前月份不变。"""
    def rows(self):
        base={'orderNo':'ORD-1','status':'PAID','subtotal':'20','shippingFee':'7','name':'钱芳','normal':[{'weight':'1','quantity':1}],'special':[],'shipments':[],'createdAt':'2026-12-02T00:00:00'}
        return [base,{**base,'orderNo':'ORD-2','name':'Other','shippingFee':'11'},{**base,'orderNo':'ORD-3','name':'钱芳','shippingFee':'9.00'},
                {**base,'orderNo':'MILK-1','shippingFee':'5'},{**base,'orderNo':'ORD-4','status':'CANCELLED','shippingFee':'5'}]
    def test_actual_mode(self):
        r=order_figures(self.rows(),deduct=False)
        self.assertEqual((r['goods'],r['shipping'],r['deduction'],r['errors']),('60.00','27.00','0.00',[]))  # 钱芳 9/kg 单也不再待核对
    def test_old_mode_unchanged(self):
        r=order_figures(self.rows()[:2]);self.assertEqual(r['deduction'],'2.00')
    def test_calculate_dec_uses_shop_freight_not_e2(self):
        c=app.test_client();c.get('/')
        with c.session_transaction() as sess:csrf=sess['csrf']
        shop=order_figures(self.rows(),deduct=False)
        with patch('sources.shop',return_value=shop),patch('sources.milk',return_value='0.00'),patch('sources.cost',return_value='0.00'),\
             patch('sources.freight',side_effect=AssertionError('12 月起不读 E2 运费')),patch('sources.sync_nas'):
            r=c.post('/api/calculate',json={'start':'2026-12','count':1},headers={'X-CSRF-Token':csrf}).get_json()
        m=r['months'][0];self.assertEqual((m['values']['freight']['value'],m['values']['deduction']['value'],m['totals']['health']),('27.00','0.00','87.00'))
        self.assertIn('运费（订单实收）：$27.00',r['text']);self.assertNotIn('钱芳扣减',r['text'])

class MainfreightTests(unittest.TestCase):
    """Mainfreight 周账单解析：按 pypdf 抽出的逐行文本；合计不符或数字列异常整份报错，不猜。"""
    ROWS=['01/12','Payment received Week 202648','202648','0.00','0.00%','-59.66','-59.66',
          '30/11','FWM64553880','AKL WGN 02','FULL HEALTH365','[R]','1','0.96','200','26.27','28.20%','119.44','137.36',
          '01/12','FWM64591956','AKL WGN 02','YAN HAI','[R]TPL','7','0.64','97','17.52','28.20%','114.63','131.82']
    def text(self,rows=None,total='269.18'):
        return '\n'.join(['Mainfreight Limited','Week Ending','04 December 2026','TRAPRW202649','Charge (excl GST)','GST','Charge (incl GST)','234.07','35.11',total]+(rows or self.ROWS))
    def test_parse(self):
        import mainfreight
        r=mainfreight.parse(self.text())
        self.assertEqual((r['week'],r['weekEnding'],r['totalIncl']),('202649','04 December 2026','269.18'))
        self.assertEqual([(x['ref'],x['name'],x['yourRef'],x['incl']) for x in r['rows']],[('FWM64553880','FULL HEALTH365','','137.36'),('FWM64591956','YAN HAI','TPL','131.82')])
    def test_mismatch_rejected(self):
        import mainfreight
        with self.assertRaises(ValueError):mainfreight.parse(self.text(total='300.00'))
        bad=list(self.ROWS);bad[18]='999.99'
        with self.assertRaises(ValueError):mainfreight.parse(self.text(rows=bad))
        with self.assertRaises(ValueError):mainfreight.parse('Some other PDF')
    def test_endpoint_marks_tpl_and_already_invoiced(self):
        import invoicing
        c=app.test_client();c.get('/')
        with c.session_transaction() as sess:csrf=sess['csrf']
        old=s.read('invoicing.json',None)
        try:
            s.save('invoicing.json',{'contacts':{'g':{'id':'g','name':'GRABME LTD','email':'','lastInvoice':'','xeroId':'','codes':[],'templates':[]}},
                   'invoices':[{'number':'INV-0921','contactName':'GRABME LTD','lines':[{'description':'Mainfreight Week 202649\nFWM64553880 FULL HEALTH365 NZ$137.36'}]}]})
            from io import BytesIO
            with patch('bills.extract_text',return_value=self.text()):
                r=c.post('/api/invoice/mainfreight',data={'file':(BytesIO(b'%PDF'),'s.pdf')},headers={'X-CSRF-Token':csrf},content_type='multipart/form-data').get_json()
            self.assertEqual(r['contactId'],'g')
            self.assertEqual([x['skip'] for x in r['rows']],['已开过 INV-0921','Your Ref TPL'])
            self.assertEqual(r['invoiced'],'INV-0921')
        finally:
            if old is None:(s.DATA/'invoicing.json').unlink(missing_ok=True)
            else:s.save('invoicing.json',old)

class MailboxTests(unittest.TestCase):
    """邮件导入：只读打开“所有邮件”、BODY.PEEK 取信；按周存，已开过/已忽略的不再列为待开票。"""
    def fake_imap(self,msgs,calls):
        class M:
            def __init__(self,*a,**k):calls.append(('connect',a))
            def login(self,u,p):calls.append(('login',u,p))
            def list(self):return 'OK',[b'(\\HasNoChildren) "/" "INBOX"',b'(\\All \\HasNoChildren) "/" "[Gmail]/All Mail"']
            def select(self,box,readonly=False):calls.append(('select',box,readonly));return 'OK',[b'1']
            def search(self,*a):calls.append(('search',)+a);return 'OK',[b' '.join(str(i+1).encode() for i in range(len(msgs)))]
            def fetch(self,n,what):calls.append(('fetch',what));return 'OK',[(b'x',msgs[int(n)-1])]
            def logout(self):calls.append(('logout',))
        return M
    def mail(self,week):
        from email.message import EmailMessage
        m=EmailMessage();m['Subject']='TRAPRW statements from Mainfreight, for week '+week;m['Date']='Fri, 04 Dec 2026 10:00:00 +1300';m['Message-ID']='<'+week+'@x>'
        m.set_content('see attached');m.add_attachment(b'%PDF-'+week.encode(),maintype='application',subtype='pdf',filename=week+'-MFL-DR_TRAPRW-AL1PG.PDF')
        return m.as_bytes()
    def test_statements_readonly(self):
        import mailbox,tempfile,os
        with tempfile.NamedTemporaryFile('w',delete=False) as f:f.write('me@example.com\nabcd efgh ijkl mnop\n')
        calls=[]
        try:out=mailbox.statements(f.name,imap=self.fake_imap([self.mail('202649')],calls))
        finally:os.unlink(f.name)
        self.assertIn(('login','me@example.com','abcdefghijklmnop'),calls)
        self.assertIn(('select','"[Gmail]/All Mail"',True),calls)
        self.assertIn(('search',None,'FROM','"mainfreight.com"'),[c[:4] for c in calls])
        calls=[];M=self.fake_imap([self.mail('202649')],calls)
        M.list=lambda self:('OK',[b'(\\HasNoChildren) "/" "Archive"',b'(\\HasNoChildren) "/" "INBOX"',b'(\\HasChildren \\Noselect) "/" "[Gmail]"'])
        with tempfile.NamedTemporaryFile('w',delete=False) as f:f.write('me@example.com\npw\n')
        try:out2=mailbox.statements(f.name,imap=M)
        finally:os.unlink(f.name)
        self.assertEqual([c[1] for c in calls if c[0]=='select'],['"INBOX"','"Archive"'])
        self.assertTrue(all(c[1]=='(BODY.PEEK[])' for c in calls if c[0]=='fetch'))
        self.assertEqual([(x['filename'],x['pdf']) for x in out],[('202649-MFL-DR_TRAPRW-AL1PG.PDF',b'%PDF-202649')])
        self.assertIsNone(mailbox.statements('/nonexistent'))
    def test_check_inbox_dismiss(self):
        import mailbox
        c=app.test_client();c.get('/')
        with c.session_transaction() as sess:csrf=sess['csrf']
        H={'X-CSRF-Token':csrf}
        old={k:s.read(k,None) for k in ('invoicing.json','mainfreight-inbox.json')}
        txt=MainfreightTests().text
        try:
            s.save('invoicing.json',{'contacts':{'g':{'id':'g','name':'GRABME LTD','email':'','lastInvoice':'','xeroId':'','codes':[],'templates':[]}},
                   'invoices':[{'number':'INV-0918','contactName':'GRABME LTD','reference':'','lines':[{'description':'Mainfreight Week 202648'}]}]})
            (s.DATA/'mainfreight-inbox.json').unlink(missing_ok=True)
            got=[{'messageId':'a','date':'d','subject':'TRAPRW statements from Mainfreight, for week 202648','filename':'202648.PDF','pdf':b'48'},
                 {'messageId':'b','date':'d','subject':'TRAPRW statements from Mainfreight, for week 202649','filename':'202649.PDF','pdf':b'49'},
                 {'messageId':'c','date':'d','subject':'TRAPRW statements from Mainfreight, for week 202650','filename':'202650.PDF','pdf':b'50'}]
            def ex(raw):
                if raw==b'50':raise ValueError('PDF 无法读取')
                return txt().replace('TRAPRW202649','TRAPRW2026'+raw.decode())
            sent=[]
            tg=patch('app._telegram',side_effect=lambda t:sent.append(t.split('\n')[0]));tg.start();self.addCleanup(tg.stop)
            with patch.object(mailbox,'statements',return_value=[got[1]]),patch('bills.extract_text',side_effect=ex),patch('app._telegram',side_effect=RuntimeError('x')):
                c.post('/api/invoice/mainfreight/check',json={},headers=H)   # 发送失败：留到下次
            self.assertFalse(s.read('mainfreight-inbox.json',{})['weeks']['202649']['notified'])
            with patch.object(mailbox,'statements',return_value=got),patch('bills.extract_text',side_effect=ex):
                r=c.post('/api/invoice/mainfreight/check',json={},headers=H).get_json()
            self.assertEqual([(w['week'],w['error']) for w in r['weeks']],[('202649',''),('202650','PDF 无法读取')])
            self.assertEqual(sorted(sent),['Mainfreight Week 202649 账单到了：1 条待开票，合计 137.36','Mainfreight Week 202650 账单到了，但没能自动读取：PDF 无法读取'])
            self.assertTrue(s.read('mainfreight-inbox.json',{})['weeks']['202648']['notified'])   # 已开过的不发，也不再等
            sent.clear()
            with patch.object(mailbox,'statements',return_value=got),patch('bills.extract_text',side_effect=ex):c.post('/api/invoice/mainfreight/check',json={},headers=H)
            self.assertEqual(sent,[])   # 同一周只提醒一次
            self.assertEqual(r['weeks'][0]['contactId'],'g')
            self.assertEqual([x['skip'] for x in r['weeks'][0]['rows']],['','Your Ref TPL'])
            r=c.post('/api/invoice/mainfreight/dismiss',json={'week':'202650'},headers=H).get_json()
            self.assertEqual([w['week'] for w in r['weeks']],['202649'])
            d=s.read('invoicing.json',{});d['invoices'].append({'number':'INV-0930','reference':'Mainfreight Week 202649','lines':[{'description':'FWM64553880 FULL HEALTH365'}]});s.save('invoicing.json',d)
            self.assertEqual(c.get('/api/invoice/mainfreight/inbox').get_json()['weeks'],[])
            with patch.object(mailbox,'statements',return_value=None):
                self.assertEqual(c.post('/api/invoice/mainfreight/check',json={},headers=H).get_json()['error'],'未配置邮箱凭据')
            self.assertTrue(s.read('mainfreight-inbox.json',{})['weeks']['202650']['dismissed'])
        finally:
            for k,v in old.items():
                if v is None:(s.DATA/k).unlink(missing_ok=True)
                else:s.save(k,v)
