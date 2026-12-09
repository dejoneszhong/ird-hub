import { test } from 'node:test';
import assert from 'node:assert/strict';
import { authorized, hasAccounting, hasInvoiceWrite, buildInvoiceDraft, validRead, SCOPES, PAYROLL_SCOPES, ACCOUNTING_SCOPES, MAX_DESC } from '../../src/gst-broker/policy.ts';
test('broker bearer required, wrong or missing credentials rejected',()=>{const key='a'.repeat(48);assert.equal(authorized(undefined,key),false);assert.equal(authorized('Bearer '+'b'.repeat(48),key),false);assert.equal(authorized('Bearer '+key,key),true);});
test('all payroll permissions retained; accounting grant required',()=>{assert.equal(hasAccounting(PAYROLL_SCOPES.join(' ')),false);assert.equal(hasAccounting(SCOPES.join(' ')),true);});
test('only fixed accounting GET resources allowed',()=>{for(const p of ['Contacts','Payments','BankTransactions','Reports/ProfitAndLoss','Invoices/ce710cd5-faba-4f8a-9546-a8be4b33c668'])assert.doesNotThrow(()=>validRead(p,{page:1}));for(const p of ['Payroll/PayRuns','https://evil.example','../Invoices','Invoices','Reports/GSTReport'])assert.throws(()=>validRead(p,{}));});
test('unrecognized or oversized query parameters rejected',()=>{assert.throws(()=>validRead('Contacts',{url:'https://evil'}));assert.throws(()=>validRead('Contacts',{where:'x'.repeat(1501)}));assert.throws(()=>validRead('Contacts',[]));});
test('invoice write scope is separate: reads keep working without it',()=>{
  assert.equal(hasInvoiceWrite(PAYROLL_SCOPES.concat(ACCOUNTING_SCOPES).join(' ')),false);assert.equal(hasAccounting(PAYROLL_SCOPES.concat(ACCOUNTING_SCOPES).join(' ')),true);
  assert.equal(hasInvoiceWrite(SCOPES.join(' ')),true);assert.ok(SCOPES.includes('accounting.invoices'));
});
const draftBase={contactId:'ce710cd5-faba-4f8a-9546-a8be4b33c668',number:'INV-0042',date:'2026-11-10',dueDate:'2026-11-24',reference:'PO 7',idempotencyKey:'abcdefghijklmnop0123',lines:[{description:'Freight',quantity:2,unitAmount:10.1,accountCode:'200',gst:true},{description:'Fee',quantity:1,unitAmount:5,gst:false}]};
test('draft payload is always a DRAFT ACCREC with fixed shape',()=>{
  const {payload}=buildInvoiceDraft({...draftBase}) as {payload:Record<string,any>};
  assert.equal(payload.Type,'ACCREC');assert.equal(payload.Status,'DRAFT');assert.equal(payload.LineAmountTypes,'Exclusive');assert.equal(payload.Contact.ContactID,draftBase.contactId);
  assert.deepEqual(payload.LineItems.map((l:any)=>l.TaxType),['OUTPUT2','NONE']);assert.equal(payload.LineItems[1].AccountCode,undefined);
});
test('draft input cannot override status or add fields',()=>{
  for(const bad of [{...draftBase,status:'AUTHORISED'},{...draftBase,Status:'AUTHORISED'},{...draftBase,contactId:'x'},{...draftBase,date:'10/11/2026'},{...draftBase,lines:[]},{...draftBase,lines:[{description:'a',quantity:0,unitAmount:1,gst:true}]},{...draftBase,lines:[{description:'a',quantity:1,unitAmount:-1,gst:true}]},{...draftBase,lines:[{description:'a',quantity:1,unitAmount:1,gst:true,Status:'x'}]},{...draftBase,lines:[{description:'a',quantity:1,unitAmount:1,gst:'yes'}]},{...draftBase,lines:[{description:'a',quantity:1,unitAmount:1,gst:true,accountCode:'bad code!'}]},{...draftBase,idempotencyKey:'short'},{...draftBase,number:''}])
    assert.throws(()=>buildInvoiceDraft(bad as Record<string,unknown>),/DRAFT_INVALID/);
});
test('invoice list read is limited to sales invoices with fixed order values',()=>{
  assert.doesNotThrow(()=>validRead('Invoices',{where:'Type=="ACCREC"',order:'Date DESC',pageSize:100,summaryOnly:true}));
  assert.doesNotThrow(()=>validRead('Invoices',{where:'Type=="ACCREC" AND Contact.ContactID==Guid("ce710cd5-faba-4f8a-9546-a8be4b33c668")',order:'Date DESC'}));
  for(const bad of [{},{where:'Type=="ACCPAY"'},{where:'Type=="ACCREC"',order:'Total DESC'},{where:'Type=="ACCREC"',url:'x'}])assert.throws(()=>validRead('Invoices',bad as Record<string,unknown>));
});
test('draft status is fixed: no approve flag or status override',()=>{
  assert.equal((buildInvoiceDraft({...draftBase}).payload as Record<string,any>).Status,'DRAFT');
  for(const bad of [{...draftBase,approve:true},{...draftBase,approve:false},{...draftBase,Status:'AUTHORISED'}])assert.throws(()=>buildInvoiceDraft(bad as Record<string,unknown>),/DRAFT_INVALID/);
});
test('contact by name or id (exactly one), tax mode and discount',()=>{
  const {contactId:_c,...noId}=draftBase;
  let p=buildInvoiceDraft({...noId,contactName:'New Co Ltd',contactEmail:'a@b.co'}).payload as Record<string,any>;
  assert.deepEqual(p.Contact,{Name:'New Co Ltd',EmailAddress:'a@b.co'});
  assert.throws(()=>buildInvoiceDraft({...draftBase,contactName:'x'} as Record<string,unknown>),/DRAFT_INVALID/);
  assert.throws(()=>buildInvoiceDraft({...noId} as Record<string,unknown>),/DRAFT_INVALID/);
  assert.throws(()=>buildInvoiceDraft({...draftBase,contactEmail:'a@b.co'} as Record<string,unknown>),/DRAFT_INVALID/);
  assert.throws(()=>buildInvoiceDraft({...noId,contactName:'x',contactEmail:'bad'} as Record<string,unknown>),/DRAFT_INVALID/);
  p=buildInvoiceDraft({...draftBase,taxMode:'Inclusive'}).payload as Record<string,any>;assert.equal(p.LineAmountTypes,'Inclusive');assert.equal(p.LineItems[0].TaxType,'OUTPUT2');
  p=buildInvoiceDraft({...draftBase,taxMode:'NoTax'}).payload as Record<string,any>;assert.deepEqual(p.LineItems.map((l:any)=>l.TaxType),['NONE','NONE']);
  assert.throws(()=>buildInvoiceDraft({...draftBase,taxMode:'Weird'} as Record<string,unknown>),/DRAFT_INVALID/);
  p=buildInvoiceDraft({...draftBase,lines:[{description:'a',quantity:1,unitAmount:100,gst:true,discount:10}]}).payload as Record<string,any>;assert.equal(p.LineItems[0].DiscountRate,10);
  assert.throws(()=>buildInvoiceDraft({...draftBase,lines:[{description:'a',quantity:1,unitAmount:100,gst:true,discount:101}]} as Record<string,unknown>),/DRAFT_INVALID/);
});

test('invoice line description may be multi-line, other control characters stay rejected',()=>{
  const mk=(d:string)=>buildInvoiceDraft({...draftBase,lines:[{description:d,quantity:1,unitAmount:30,gst:true}]} as Record<string,unknown>) as {payload:Record<string,any>};
  assert.equal(mk('Delivery\n11 Nov - Kāinga Ora').payload.LineItems[0].Description,'Delivery\n11 Nov - Kāinga Ora');
  assert.equal(mk('a\r\nb').payload.LineItems[0].Description,'a\nb');
  for(const bad of ['a\u0000b','a\u001bb','a\tb','\n\n','x'.repeat(MAX_DESC+1)])assert.throws(()=>mk(bad),/DRAFT_INVALID/);
  assert.throws(()=>buildInvoiceDraft({...draftBase,reference:'a\nb'} as Record<string,unknown>),/DRAFT_INVALID/);
});
test('line description limit matches GST site (500, multi-line allowed)',()=>{
  const line={quantity:1,unitAmount:1,gst:true};
  const ok=buildInvoiceDraft({...draftBase,lines:[{...line,description:'a\n'+'x'.repeat(MAX_DESC-2)}]}).payload as Record<string,any>;
  assert.equal(ok.LineItems[0].Description.length,MAX_DESC);
  assert.throws(()=>buildInvoiceDraft({...draftBase,lines:[{...line,description:'x'.repeat(MAX_DESC+1)}]}),/DRAFT_INVALID/);
});
