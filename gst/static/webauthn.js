// WebAuthn 的 base64url 转换（登入页和设置页共用）
window.wa={
  b2a:b=>{const u=new Uint8Array(b);let s='';u.forEach(x=>s+=String.fromCharCode(x));return btoa(s).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')},
  a2b:t=>{t=t.replace(/-/g,'+').replace(/_/g,'/');while(t.length%4)t+='=';const s=atob(t),u=new Uint8Array(s.length);for(let i=0;i<s.length;i++)u[i]=s.charCodeAt(i);return u.buffer},
  async post(url,body){const r=await fetch(url,{method:'POST',headers:{'X-CSRF-Token':CSRF,'Content-Type':'application/json'},body:JSON.stringify(body||{})});const v=await r.json();if(!r.ok)throw Error(v.error||'操作失败');return v},
  supported:()=>!!(window.PublicKeyCredential&&navigator.credentials),
  async create(o){
    o.challenge=wa.a2b(o.challenge);o.user.id=wa.a2b(o.user.id);(o.excludeCredentials||[]).forEach(c=>c.id=wa.a2b(c.id));
    const c=await navigator.credentials.create({publicKey:o});
    return {id:c.id,rawId:wa.b2a(c.rawId),type:c.type,response:{clientDataJSON:wa.b2a(c.response.clientDataJSON),attestationObject:wa.b2a(c.response.attestationObject),transports:c.response.getTransports?c.response.getTransports():[]},clientExtensionResults:c.getClientExtensionResults(),authenticatorAttachment:c.authenticatorAttachment||undefined};
  },
  async get(o){
    o.challenge=wa.a2b(o.challenge);(o.allowCredentials||[]).forEach(c=>c.id=wa.a2b(c.id));
    const c=await navigator.credentials.get({publicKey:o});
    return {id:c.id,rawId:wa.b2a(c.rawId),type:c.type,response:{clientDataJSON:wa.b2a(c.response.clientDataJSON),authenticatorData:wa.b2a(c.response.authenticatorData),signature:wa.b2a(c.response.signature),userHandle:c.response.userHandle?wa.b2a(c.response.userHandle):undefined},clientExtensionResults:c.getClientExtensionResults()};
  }
};
