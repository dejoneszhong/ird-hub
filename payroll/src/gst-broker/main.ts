import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { XeroClient } from 'xero-node';
import { TokenStore } from '../oauth/token-store.ts';
import { OAuthStateStore } from '../oauth/state-store.ts';
import { readSecretFile } from '../security/secret-file.ts';
import { SCOPES, ACCOUNTING_SCOPES, authorized, hasAccounting, hasInvoiceWrite, buildInvoiceDraft, validRead, INVOICE_ID } from './policy.ts';

const required=(key:string)=>{const v=process.env[key]?.trim();if(!v)throw Error('BROKER_CONFIG_MISSING');return v;};
const clientId=required('XERO_CLIENT_ID'), tenantId=required('XERO_TENANT_ID');
const tokenPath=required('XERO_TOKEN_FILE');
const secretPath=required('XERO_CLIENT_SECRET_FILE'),keyPath=required('BROKER_KEY_FILE');
const redirectUri=required('GST_REDIRECT_URI');
if(redirectUri!=='https://docker.tail24acbd.ts.net:8448/xero/callback')throw Error('BROKER_REDIRECT_INVALID');
const key=await readSecretFile(keyPath,'BROKER_KEY');
const store=new TokenStore(tokenPath);
const stateRoot=join(dirname(tokenPath),'gst-broker');await mkdir(stateRoot,{recursive:true,mode:0o700});
const states=new OAuthStateStore(stateRoot);
const send=(res:ServerResponse,status:number,data:unknown)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(data));};
async function body(req:IncomingMessage,limit=4096):Promise<Record<string,unknown>>{
  let raw='';for await(const chunk of req){raw+=chunk.toString();if(Buffer.byteLength(raw)>limit)throw Error('BODY_TOO_LARGE');}
  const v=JSON.parse(raw);if(!v||typeof v!=='object'||Array.isArray(v))throw Error('BODY_INVALID');return v;
}
async function client(state?:string):Promise<XeroClient>{return new XeroClient({clientId,clientSecret:await readSecretFile(secretPath),redirectUris:[redirectUri],scopes:SCOPES,...(state?{state}:{}),httpTimeout:20_000});}
async function handle(req:IncomingMessage,res:ServerResponse):Promise<void>{
  const url=new URL(req.url??'/','http://broker');
  if(req.method==='GET'&&url.pathname==='/healthz'){send(res,200,{ok:true});return;}
  if(!authorized(req.headers.authorization,key)){send(res,403,{error:'BROKER_ACCESS_DENIED'});return;}
  if(req.method==='GET'&&url.pathname==='/status'){
    const tokens=await store.withLock(()=>store.read());
    send(res,200,{shared:true,authorized:hasAccounting(tokens.scope),invoiceWrite:hasInvoiceWrite(tokens.scope),tenantId,requiredScopes:ACCOUNTING_SCOPES,redirectUri});return;
  }
  if(req.method!=='POST'||!['/authorize','/callback','/read','/invoice-draft','/invoice-approve','/invoice-email'].includes(url.pathname)){send(res,405,{error:'BROKER_ROUTE_DENIED'});return;}
  const data=await body(req,url.pathname==='/invoice-draft'?65536:4096);
  if(url.pathname==='/authorize'){
    if(typeof data.sessionHash!=='string'||!/^[a-f0-9]{64}$/.test(data.sessionHash))throw Error('SESSION_INVALID');
    const issued=await states.issue(data.sessionHash,new Date());
    const c=await client(issued.state);send(res,200,{url:await c.buildConsentUrl(),state:issued.state});return;
  }
  if(url.pathname==='/callback'){
    if(typeof data.sessionHash!=='string'||typeof data.state!=='string'||typeof data.code!=='string'||data.code.length>2048)throw Error('CALLBACK_INVALID');
    await states.consume(data.state,data.sessionHash,new Date());
    const tenantName=await store.withLock(async()=>{
      const c=await client(String(data.state));
      const tokens=await c.apiCallback(redirectUri+'?'+new URLSearchParams({code:String(data.code),state:String(data.state)}));
      const grants=new Set(tokens.scope?.split(' '));
      if(!SCOPES.every(s=>grants.has(s)))throw Error('SCOPES_MISSING');
      const connections=await c.updateTenants(false);
      const matched=connections.find(c=>c.tenantId===tenantId);
      if(!matched)throw Error('EXPECTED_COMPANY_NOT_AUTHORIZED');
      // Preserve the existing payroll token until full scope and tenant validation succeeds.
      const previous=await store.read();
      await new TokenStore(join(dirname(tokenPath),'before-gst-'+Date.now()+'.json')).write(previous);
      await store.write(tokens);
      return matched.tenantName;
    });send(res,200,{ok:true,tenantId,tenantName});return;
  }
  if(url.pathname==='/invoice-draft'){
    let draft:ReturnType<typeof buildInvoiceDraft>;
    try{draft=buildInvoiceDraft(data);}catch{send(res,400,{error:'DRAFT_INVALID'});return;}
    await store.withLock(async()=>{
      let tokens=await store.read();
      if(!hasInvoiceWrite(tokens.scope)){send(res,409,{error:'INVOICE_WRITE_AUTHORIZATION_REQUIRED'});return;}
      if(Number(tokens.expires_at)<Date.now()/1000+60){
        const c=await client();c.setTokenSet(tokens);await c.initialize();tokens=await c.refreshToken();await store.write(tokens);
      }
      // 写入路径一：PUT 只会新建（InvoiceNumber 重复时 Xero 拒绝），Status 固定 DRAFT。
      const response=await fetch('https://api.xero.com/api.xro/2.0/Invoices',{method:'PUT',headers:{Authorization:'Bearer '+tokens.access_token,'xero-tenant-id':tenantId,Accept:'application/json','Content-Type':'application/json','Idempotency-Key':draft.idempotencyKey},body:JSON.stringify(draft.payload),signal:AbortSignal.timeout(25_000),redirect:'error'});
      const raw=await response.text();let parsed:any={};try{parsed=JSON.parse(raw);}catch{}
      if(!response.ok){
        const messages:string[]=[];
        for(const el of (parsed?.Elements??[]))for(const v of (el?.ValidationErrors??[]))if(typeof v?.Message==='string'&&messages.length<5)messages.push(v.Message.slice(0,200));
        send(res,response.status===429?429:(response.status===400?422:502),{error:'XERO_WRITE_FAILED',upstreamStatus:response.status,messages});return;
      }
      const inv=parsed?.Invoices?.[0];
      if(!inv||typeof inv.InvoiceID!=='string'||inv.Status!=='DRAFT'){send(res,502,{error:'XERO_WRITE_UNEXPECTED'});return;}
      send(res,200,{ok:true,invoiceId:inv.InvoiceID,invoiceNumber:String(inv.InvoiceNumber??''),status:inv.Status,total:inv.Total,contactId:String(inv.Contact?.ContactID??'')});
    });return;
  }
  if(url.pathname==='/invoice-approve'){
    if(typeof data.invoiceId!=='string'||!INVOICE_ID.test(data.invoiceId)||Object.keys(data).length!==1){send(res,400,{error:'APPROVE_INVALID'});return;}
    const invoiceId=data.invoiceId;
    await store.withLock(async()=>{
      let tokens=await store.read();
      if(!hasInvoiceWrite(tokens.scope)){send(res,409,{error:'INVOICE_WRITE_AUTHORIZATION_REQUIRED'});return;}
      if(Number(tokens.expires_at)<Date.now()/1000+60){
        const c=await client();c.setTokenSet(tokens);await c.initialize();tokens=await c.refreshToken();await store.write(tokens);
      }
      const headers={Authorization:'Bearer '+tokens.access_token,'xero-tenant-id':tenantId,Accept:'application/json'};
      // 写入路径二：只批准“销售发票草稿”——先读一次确认类型和状态，不碰已批准/已付款/采购账单。
      const check=await fetch('https://api.xero.com/api.xro/2.0/Invoices/'+invoiceId,{method:'GET',headers,signal:AbortSignal.timeout(25_000),redirect:'error'});
      if(!check.ok){send(res,check.status===429?429:502,{error:'XERO_APPROVE_FAILED',upstreamStatus:check.status,messages:[]});return;}
      const current=(await check.json() as any)?.Invoices?.[0];
      if(!current||current.Type!=='ACCREC'||current.Status!=='DRAFT'){send(res,409,{error:'NOT_A_SALES_DRAFT'});return;}
      const response=await fetch('https://api.xero.com/api.xro/2.0/Invoices/'+invoiceId,{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({Invoices:[{InvoiceID:invoiceId,Status:'AUTHORISED'}]}),signal:AbortSignal.timeout(25_000),redirect:'error'});
      const raw=await response.text();let parsed:any={};try{parsed=JSON.parse(raw);}catch{}
      if(!response.ok){
        const messages:string[]=[];
        for(const el of (parsed?.Elements??[]))for(const v of (el?.ValidationErrors??[]))if(typeof v?.Message==='string'&&messages.length<5)messages.push(v.Message.slice(0,200));
        send(res,response.status===429?429:(response.status===400?422:502),{error:'XERO_APPROVE_FAILED',upstreamStatus:response.status,messages});return;
      }
      const status=parsed?.Invoices?.[0]?.Status;
      if(status!=='AUTHORISED'){send(res,502,{error:'XERO_APPROVE_UNEXPECTED',status:String(status??'')});return;}
      send(res,200,{ok:true,status});
    });return;
  }
  if(url.pathname==='/invoice-email'){
    if(typeof data.invoiceId!=='string'||!INVOICE_ID.test(data.invoiceId)||Object.keys(data).length!==1){send(res,400,{error:'EMAIL_INVALID'});return;}
    const invoiceId=data.invoiceId;
    await store.withLock(async()=>{
      let tokens=await store.read();
      if(!hasInvoiceWrite(tokens.scope)){send(res,409,{error:'INVOICE_WRITE_AUTHORIZATION_REQUIRED'});return;}
      if(Number(tokens.expires_at)<Date.now()/1000+60){
        const c=await client();c.setTokenSet(tokens);await c.initialize();tokens=await c.refreshToken();await store.write(tokens);
      }
      // 写入路径二：让 Xero 把已批准的发票用你在 Xero 里设置的邮件模板发给联系人。
      const response=await fetch('https://api.xero.com/api.xro/2.0/Invoices/'+invoiceId+'/Email',{method:'POST',headers:{Authorization:'Bearer '+tokens.access_token,'xero-tenant-id':tenantId,Accept:'application/json','Content-Type':'application/json'},body:'{}',signal:AbortSignal.timeout(25_000),redirect:'error'});
      if(response.status===204||response.ok){send(res,200,{ok:true});return;}
      const raw=await response.text();let parsed:any={};try{parsed=JSON.parse(raw);}catch{}
      const messages:string[]=[];for(const el of (parsed?.Elements??[]))for(const v of (el?.ValidationErrors??[]))if(typeof v?.Message==='string'&&messages.length<5)messages.push(v.Message.slice(0,200));
      if(typeof parsed?.Message==='string'&&!messages.length)messages.push(parsed.Message.slice(0,200));
      send(res,response.status===429?429:(response.status===400?422:502),{error:'XERO_EMAIL_FAILED',upstreamStatus:response.status,messages});
    });return;
  }
  validRead(data.path,data.params);
  await store.withLock(async()=>{
    let tokens=await store.read();
    if(!hasAccounting(tokens.scope)){send(res,409,{error:'ACCOUNTING_AUTHORIZATION_REQUIRED'});return;}
    if(Number(tokens.expires_at)<Date.now()/1000+60){
      const c=await client();c.setTokenSet(tokens);await c.initialize();tokens=await c.refreshToken();await store.write(tokens);
    }
    const upstream=new URL('https://api.xero.com/api.xro/2.0/'+data.path);
    for(const [k,v] of Object.entries(data.params as Record<string,unknown>))upstream.searchParams.set(k,String(v));
    const response=await fetch(upstream,{method:'GET',headers:{Authorization:'Bearer '+tokens.access_token,'xero-tenant-id':tenantId,Accept:'application/json'},signal:AbortSignal.timeout(25_000),redirect:'error'});
    if(!response.ok){send(res,response.status===429?429:502,{error:'XERO_READ_FAILED',upstreamStatus:response.status});return;}
    const text=await response.text();if(text.length>12*1024*1024)throw Error('XERO_RESPONSE_TOO_LARGE');
    send(res,200,JSON.parse(text));
  });
}
createServer((req,res)=>{handle(req,res).catch(()=>{if(!res.headersSent)send(res,502,{error:'BROKER_REQUEST_FAILED'});else res.end();});}).listen(8093,'0.0.0.0',()=>console.log('GST Accounting read broker listening; shared token lock enabled'));
