import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { PAYROLL_SCOPES } from '../../src/gst-broker/policy.ts';
test('shared broker denies untrusted calls and missing grant without changing payroll token',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'gst-broker-test-'));const privateDir=join(dir,'private');await mkdir(privateDir,{mode:0o700});
 const key='test-key-'.repeat(8),tokenPath=join(privateDir,'token.json');
 const original=JSON.stringify({access_token:'fake-access',refresh_token:'fake-refresh',expires_at:Math.floor(Date.now()/1000)+3600,scope:PAYROLL_SCOPES.join(' '),token_type:'Bearer'});
 await writeFile(tokenPath,original,{mode:0o600});await writeFile(join(dir,'key'),key,{mode:0o600});await writeFile(join(dir,'secret'),'test-only-secret',{mode:0o600});
 const child=spawn(process.execPath,['src/gst-broker/main.ts'],{env:{...process.env,XERO_CLIENT_ID:'test-client',XERO_TENANT_ID:'test-tenant',XERO_TOKEN_FILE:tokenPath,XERO_CLIENT_SECRET_FILE:join(dir,'secret'),BROKER_KEY_FILE:join(dir,'key'),GST_REDIRECT_URI:'https://docker.tail24acbd.ts.net:8448/xero/callback'},stdio:'ignore'});
 try{
  let ready=false;for(let i=0;i<100;i++){try{const r=await fetch('http://127.0.0.1:8093/healthz');if(r.ok){ready=true;break;}}catch{}await delay(25);}
  assert.equal(ready,true);
  let r=await fetch('http://127.0.0.1:8093/status');assert.equal(r.status,403);
  const headers={'Authorization':'Bearer '+key,'Content-Type':'application/json'};
  r=await fetch('http://127.0.0.1:8093/status',{headers});assert.equal(r.status,200);const status=await r.json() as Record<string,unknown>;assert.equal(status.authorized,false);assert.equal('access_token' in status,false);assert.equal('refresh_token' in status,false);
  r=await fetch('http://127.0.0.1:8093/read',{method:'POST',headers,body:JSON.stringify({path:'Contacts',params:{}})});assert.equal(r.status,409);
  r=await fetch('http://127.0.0.1:8093/read',{method:'POST',headers,body:JSON.stringify({path:'Payroll/PayRuns',params:{}})});assert.equal(r.status,400);  // 白名单外路径是请求错误，不再报成 502
  r=await fetch('http://127.0.0.1:8093/invoice-draft',{method:'POST',headers,body:JSON.stringify({contactId:'bad'})});assert.equal(r.status,400);
  r=await fetch('http://127.0.0.1:8093/invoice-draft',{method:'POST',headers,body:JSON.stringify({contactId:'ce710cd5-faba-4f8a-9546-a8be4b33c668',number:'INV-1',date:'2026-11-10',idempotencyKey:'abcdefghijklmnop0123',lines:[{description:'x',quantity:1,unitAmount:1,gst:true}]})});assert.equal(r.status,409);
  r=await fetch('http://127.0.0.1:8093/invoice-draft',{method:'GET',headers});assert.equal(r.status,405);
  r=await fetch('http://127.0.0.1:8093/invoice-approve',{method:'POST',headers,body:JSON.stringify({invoiceId:'bad'})});assert.equal(r.status,400);
  r=await fetch('http://127.0.0.1:8093/invoice-approve',{method:'POST',headers,body:JSON.stringify({invoiceId:'ce710cd5-faba-4f8a-9546-a8be4b33c668'})});assert.equal(r.status,409);
  r=await fetch('http://127.0.0.1:8093/invoice-approve',{method:'POST',headers,body:JSON.stringify({invoiceId:'ce710cd5-faba-4f8a-9546-a8be4b33c668',status:'AUTHORISED'})});assert.equal(r.status,400);
  r=await fetch('http://127.0.0.1:8093/invoice-email',{method:'POST',headers,body:JSON.stringify({invoiceId:'bad'})});assert.equal(r.status,400);
  r=await fetch('http://127.0.0.1:8093/invoice-email',{method:'POST',headers,body:JSON.stringify({invoiceId:'ce710cd5-faba-4f8a-9546-a8be4b33c668'})});assert.equal(r.status,409);
  r=await fetch('http://127.0.0.1:8093/invoice-email',{method:'POST',headers,body:JSON.stringify({invoiceId:'ce710cd5-faba-4f8a-9546-a8be4b33c668',to:'x@y.z'})});assert.equal(r.status,400);
  r=await fetch('http://127.0.0.1:8093/callback',{method:'POST',headers,body:JSON.stringify({state:'invalid',sessionHash:'a'.repeat(64),code:'fake-code'})});assert.equal(r.status,502);
  assert.equal(await readFile(tokenPath,'utf8'),original);
 }finally{child.kill('SIGTERM');await new Promise<void>(resolve=>{if(child.exitCode!==null||child.signalCode!==null)resolve();else child.once('exit',()=>resolve());});await rm(dir,{recursive:true,force:true});}
});
