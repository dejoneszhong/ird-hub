import unittest, tempfile
from pathlib import Path
from datetime import date
from unittest.mock import patch
import packgo_api as p

ID='12345678-1234-1234-1234-123456789abc'
class PackgoTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.root=Path(self.tmp.name)
        self.old=p.s.DATA;p.s.DATA=self.root
        self.keypatch=patch.object(p,'KEY',self.root/'key');self.keypatch.start();p.KEY.write_text('k'*64)
        self.clock=patch.object(p,'today',return_value=date(2026,10,3));self.clock.start()
        self.c=p.app.test_client();self.h={'Authorization':'Bearer '+'k'*64}
    def tearDown(self):
        p.s.DATA=self.old;self.clock.stop();self.keypatch.stop();self.tmp.cleanup()
    def get(self,url):return self.c.get(url,headers=self.h)
    def row(self):return {'PaymentID':ID,'Date':'2026-10-02','Invoice':{'InvoiceID':ID},'Amount':15,'Secret':'never'}
    def test_auth_methods_and_routes(self):
        with patch.object(p,'upstream') as upstream:
            self.assertEqual(self.c.get('/v1/payments').status_code,401)
            self.assertEqual(self.c.get('/v1/payments',headers={'Authorization':'Bearer wrong'}).status_code,401)
            self.assertEqual(self.c.post('/v1/payments',headers=self.h).status_code,405)
            for path in ('/read','/authorize','/v1/Contacts','/v1/BankTransactions','/v1/invoices'):
                self.assertEqual(self.get(path).status_code,404)
            upstream.assert_not_called()
    def test_window_paging_and_projection(self):
        with patch.object(p,'upstream',return_value={'Payments':[self.row()]}) as upstream:
            result=self.get('/v1/payments').get_json()
            self.assertEqual(result['from'],'2026-09-28');self.assertEqual(result['to'],'2026-10-02')
            self.assertFalse(result['hasMore']);self.assertNotIn('Secret',result['Payments'][0])
            self.assertEqual(upstream.call_args.args,('Payments',{'where':'Date>=DateTime(2026,9,28)&&Date<DateTime(2026,10,3)','page':1,'pageSize':50}))
            for query in ('from=2026-09-27','to=2026-10-03','from=2026-10-02&to=2026-10-01','page=0','page=21','pageSize=1000','where=evil','page=1&page=2'):
                self.assertEqual(self.get('/v1/payments?'+query).status_code,400)
    def test_invoice_bound_to_payment_and_minimal_fields(self):
        with patch.object(p,'upstream') as upstream:
            self.assertEqual(self.get('/v1/invoices/'+ID).status_code,403);upstream.assert_not_called()
            upstream.return_value={'Payments':[self.row()]};self.get('/v1/payments')
            upstream.return_value={'Invoices':[{'InvoiceID':ID,'CurrencyCode':'NZD','Reference':'PG123','Contact':{'Name':'hidden'},'LineItems':[{'AccountCode':'202','Description':'PG123','Secret':'hidden'}]}]}
            response=self.get('/v1/invoices/'+ID)
            self.assertEqual(response.status_code,200)
            data=response.get_json()['Invoices'][0];self.assertNotIn('Contact',data);self.assertNotIn('Secret',data['LineItems'][0])
            upstream.assert_called_with('Invoices/'+ID,{})
            with patch.object(p,'today',return_value=date(2026,10,4)):self.assertEqual(self.get('/v1/invoices/'+ID).status_code,403)
    def test_truncation_and_invalid_upstream_fail_closed(self):
        with patch.object(p,'upstream',return_value={'Payments':[self.row()]*50}):
            result=self.get('/v1/payments?page=20').get_json();self.assertTrue(result['truncated']);self.assertTrue(result['hasMore']);self.assertIsNone(result['nextPage'])
        with patch.object(p,'upstream',return_value={'Payments':[dict(self.row(),Date='2026-10-03')]}):self.assertEqual(self.get('/v1/payments').status_code,400)
        with patch.object(p,'upstream',side_effect=RuntimeError('secret')):
            result=self.get('/v1/payments');self.assertEqual(result.status_code,502);self.assertNotIn('secret',result.get_data(as_text=True))
    def test_rate_persists_and_upstream_limit(self):
        for _ in range(20):p.budget()
        with self.assertRaises(p.Limit):p.budget()
        p.s.save('packgo-rate.json',[__import__('time').time()-120]*500)
        with self.assertRaises(p.Limit):p.budget()
        with patch.object(p,'upstream',side_effect=p.Limit()):
            result=self.get('/v1/payments');self.assertEqual(result.status_code,429);self.assertEqual(result.headers['Retry-After'],'60')
    def test_nz_midnight_and_dst(self):
        with patch.object(p,'datetime') as dt:
            dt.now.return_value=__import__('datetime').datetime(2026,9,28,tzinfo=__import__('zoneinfo').ZoneInfo('Pacific/Auckland'))
            self.clock.stop()
            self.assertEqual(p.today(),date(2026,9,28));dt.now.assert_called_with(__import__('zoneinfo').ZoneInfo('Pacific/Auckland'))

if __name__=='__main__':unittest.main()
