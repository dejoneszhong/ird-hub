// 数字框里可以写算式，比如 88.86+61.04：只允许数字、小数点、+ - * / 和括号，自己解析，不用 eval。
(function(root){
  function evaluate(text){
    const s=String(text??'').replace(/[，]/g,',').replace(/,/g,'').replace(/\s+/g,'');
    if(s==='')return 0;
    if(!/^[0-9.+\-*/()]+$/.test(s))return NaN;
    let i=0;
    const peek=()=>s[i];
    function number(){
      const m=/^\d*\.?\d+|^\d+\.?/.exec(s.slice(i));if(!m)throw 0;i+=m[0].length;return Number(m[0]);
    }
    function factor(){
      if(peek()==='-'){i++;return -factor()}
      if(peek()==='+'){i++;return factor()}
      if(peek()==='('){i++;const v=expr();if(peek()!==')')throw 0;i++;return v}
      return number();
    }
    function term(){let v=factor();while(peek()==='*'||peek()==='/'){const o=s[i++],r=factor();v=o==='*'?v*r:v/r}return v}
    function expr(){let v=term();while(peek()==='+'||peek()==='-'){const o=s[i++],r=term();v=o==='+'?v+r:v-r}return v}
    try{const v=expr();return i===s.length&&Number.isFinite(v)?v:NaN}catch(e){return NaN}
  }
  // 某一天所在的 ISO 周，返回 YYYYWW（如 2026-11-03 -> 202645）；年份取 ISO 周所属年份
  function isoWeekCode(dateStr){
    const d=new Date(dateStr+'T00:00:00Z');
    d.setUTCDate(d.getUTCDate()-((d.getUTCDay()+6)%7)+3);       // 本周周四
    const y=d.getUTCFullYear(),jan4=new Date(Date.UTC(y,0,4));
    const wk=1+Math.round(((d-jan4)/86400000-3+((jan4.getUTCDay()+6)%7))/7);
    return y*100+wk;
  }
  root.invExpr=evaluate;root.invWeek=isoWeekCode;
  if(typeof module!=='undefined'){module.exports=evaluate;module.exports.isoWeekCode=isoWeekCode}
})(typeof window!=='undefined'?window:globalThis);
