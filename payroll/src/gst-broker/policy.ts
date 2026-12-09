import { createHash, timingSafeEqual } from 'node:crypto';
export const ACCOUNTING_SCOPES = ['accounting.contacts.read','accounting.invoices.read','accounting.payments.read','accounting.banktransactions.read','accounting.reports.profitandloss.read'];
export const PAYROLL_SCOPES = ['openid','profile','email','offline_access','payroll.employees.read','payroll.payruns','payroll.payslip','payroll.settings.read'];
// 用户授权的开票写入（2026-11-10 起建草稿，之后加批准和发邮件）：只建 ACCREC 草稿、只批准销售草稿、只让 Xero 发邮件；不改、不删、不碰采购单据。
export const INVOICE_WRITE_SCOPE = 'accounting.invoices';
export const SCOPES = [...PAYROLL_SCOPES,...ACCOUNTING_SCOPES,INVOICE_WRITE_SCOPE];
export function authorized(value: string | undefined, key: string): boolean {
  const hash=(s:string)=>createHash('sha256').update(s).digest();
  return !!value && key.length>=32 && timingSafeEqual(hash(value),hash('Bearer '+key));
}
export function hasAccounting(scope: string | undefined): boolean {const granted=new Set(scope?.split(' ')??[]);return ACCOUNTING_SCOPES.every(s=>granted.has(s));}
export function hasInvoiceWrite(scope: string | undefined): boolean {return !!scope && scope.split(' ').includes(INVOICE_WRITE_SCOPE);}
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE=/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const text=(v:unknown,max:number,required=true):string=>{
  if(v===undefined||v===null||v==='') {if(required)throw Error('DRAFT_INVALID');return '';}
  if(typeof v!=='string'||v.length>max||/[\u0000-\u001f]/.test(v)||(required&&!v.trim()))throw Error('DRAFT_INVALID');return v.trim();
};
/** 发票行描述允许换行（Xero 行描述本身支持多行）；其余控制字符仍拒绝。CRLF 统一成 LF。 */
const descText=(v:unknown,max:number):string=>{
  if(typeof v!=='string')throw Error('DRAFT_INVALID');
  const s=v.replace(/\r\n/g,'\n');
  if(s.length>max||/[\u0000-\u0009\u000b-\u001f]/.test(s)||!s.trim())throw Error('DRAFT_INVALID');return s.trim();
};
const num=(v:unknown,min:number,max:number,strictPositive=false):number=>{
  if(typeof v!=='number'||!Number.isFinite(v)||v<min||v>max||(strictPositive&&v<=0))throw Error('DRAFT_INVALID');return v;
};
/** 行描述上限：与 GST 站 invoicing.py 的 MAX_DESC 一致（Xero 本身允许 4000）。 */
export const MAX_DESC = 500;
/** 把 GST 站提交的开票内容校验并转成 Xero 请求体。Type 固定 ACCREC、Status 固定 DRAFT；批准是另一个路径（/invoice-approve），先建草稿再批准。 */
export function buildInvoiceDraft(data: Record<string, unknown>): {payload: Record<string, unknown>; idempotencyKey: string} {
  const allowed=new Set(['contactId','contactName','contactEmail','taxMode','number','date','dueDate','reference','lines','idempotencyKey']);
  for(const k of Object.keys(data))if(!allowed.has(k))throw Error('DRAFT_INVALID');
  // 联系人：要么给 Xero 联系人 ID，要么给名称（Xero 会按名称匹配已有联系人，没有就新建）——二选一。
  if((data.contactId===undefined)===(data.contactName===undefined))throw Error('DRAFT_INVALID');
  let contact:Record<string,string>;
  if(data.contactId!==undefined){if(typeof data.contactId!=='string'||!UUID.test(data.contactId)||data.contactEmail!==undefined)throw Error('DRAFT_INVALID');contact={ContactID:data.contactId};}
  else{
    const name=text(data.contactName,120);const email=text(data.contactEmail,120,false);
    if(email&&!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))throw Error('DRAFT_INVALID');
    contact={Name:name,...(email?{EmailAddress:email}:{})};
  }
  const taxMode=data.taxMode===undefined?'Exclusive':data.taxMode;
  if(taxMode!=='Exclusive'&&taxMode!=='Inclusive'&&taxMode!=='NoTax')throw Error('DRAFT_INVALID');
  const date=text(data.date,10);if(!DATE.test(date))throw Error('DRAFT_INVALID');
  const dueDate=text(data.dueDate,10,false);if(dueDate&&!DATE.test(dueDate))throw Error('DRAFT_INVALID');
  const key=text(data.idempotencyKey,128);if(!/^[A-Za-z0-9_-]{16,128}$/.test(key))throw Error('DRAFT_INVALID');
  if(!Array.isArray(data.lines)||data.lines.length<1||data.lines.length>100)throw Error('DRAFT_INVALID');
  const lines=data.lines.map(raw=>{
    if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('DRAFT_INVALID');
    const l=raw as Record<string,unknown>;for(const k of Object.keys(l))if(!['description','quantity','unitAmount','accountCode','gst','discount'].includes(k))throw Error('DRAFT_INVALID');
    const code=text(l.accountCode,20,false);if(code&&!/^[A-Za-z0-9._-]{1,20}$/.test(code))throw Error('DRAFT_INVALID');
    if(typeof l.gst!=='boolean')throw Error('DRAFT_INVALID');
    return {Description:descText(l.description,MAX_DESC),Quantity:num(l.quantity,0,1_000_000,true),UnitAmount:num(l.unitAmount,0,1_000_000_000),...(code?{AccountCode:code}:{}),TaxType:(taxMode!=='NoTax'&&l.gst)?'OUTPUT2':'NONE',...(l.discount!==undefined&&num(l.discount,0,100)>0?{DiscountRate:l.discount as number}:{})};
  });
  const reference=text(data.reference,80,false);
  return {idempotencyKey:key,payload:{Type:'ACCREC',Status:'DRAFT',Contact:contact,Date:date,...(dueDate?{DueDate:dueDate}:{}),InvoiceNumber:text(data.number,40),...(reference?{Reference:reference}:{}),LineAmountTypes:taxMode,LineItems:lines}};
}
export function validRead(path: unknown, params: unknown): asserts path is string {
  if(typeof path!=='string' || !(/^(Contacts|Payments|BankTransactions|Reports\/ProfitAndLoss)$/.test(path)||/^Invoices\/[0-9a-f-]{36}$/i.test(path)||path==='Invoices'))throw Error('READ_PATH_DENIED');
  if(!params || typeof params!=='object' || Array.isArray(params))throw Error('READ_PARAMS_INVALID');
  const allowed=new Set(['where','page','pageSize','fromDate','toDate','standardLayout','paymentsOnly','order','summaryOnly']);
  for(const [key,value] of Object.entries(params))if(!allowed.has(key)||!['string','number','boolean'].includes(typeof value)||String(value).length>1500)throw Error('READ_PARAMS_INVALID');
  const p=params as Record<string,unknown>;
  if('order' in p && !/^(Date|UpdatedDateUTC|InvoiceNumber)( (DESC|ASC))?$/.test(String(p.order)))throw Error('READ_PARAMS_INVALID');
  // 发票列表只读销售发票（开票续号、联系人历史内容用）；按 ID 读单张（Invoices/<id>）不限类型，代理运费要读 E2 采购账单的科目。
  if(path==='Invoices' && !(typeof p.where==='string' && p.where.startsWith('Type=="ACCREC"')))throw Error('READ_PARAMS_INVALID');
}

export const INVOICE_ID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
