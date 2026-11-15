import type { ReadOnlyPayrollSnapshot } from "../app/read-only-sync.ts";
import { formatMoney } from "../domain/money.ts";
import { formatZoned } from "../time/auckland.ts";

export function renderReadOnlyPage(view: { now: Date; snapshot?: ReadOnlyPayrollSnapshot; error?: string }): string {
  const snapshot = view.snapshot;
  const result = snapshot === undefined
    ? `<p class="error">${escapeHtml(view.error ?? "尚未从 Xero 读取到本周 Draft")}</p><p class="muted">请先在 Xero 创建本周 Pay Run、加入 Bonus 并等待 Xero 完成重算，然后重新同步。</p>`
    : `<dl>
      <dt>Pay Run 状态</dt><dd>${escapeHtml(snapshot.status)}</dd>
      <dt>周期</dt><dd>${escapeHtml(snapshot.payPeriodStartDate)} ~ ${escapeHtml(snapshot.payPeriodEndDate)}</dd>
      <dt>付款日</dt><dd>${escapeHtml(snapshot.paymentDate)}</dd>
      <dt>税前 Bonus</dt><dd>${formatMoney(snapshot.bonusGross)} NZD</dd>
      <dt>固定工资基准净额</dt><dd>${formatMoney(snapshot.baseNetPay)} NZD</dd>
      <dt>Bonus 税后增加额</dt><dd>${formatMoney(snapshot.bonusNetDelta)} NZD</dd>
      <dt>人工转账总额</dt><dd>${formatMoney(snapshot.transferTotal)} NZD</dd>
    </dl>`;
  return `<!doctype html>
<html lang="zh-NZ"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Xero Payroll Helper — 只读</title>
<style>
:root{color-scheme:dark;--bg:#101317;--panel:#171b21;--line:#262c35;--text:#e8ecf1;--muted:#9aa4b2;--accent:#4c9aff;--ok:#3ddc97;--bad:#ff6b6b}
*{box-sizing:border-box;touch-action:manipulation}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
main{max-width:720px;margin:0 auto;padding:32px 20px 64px}h1{font-size:20px;margin:0 0 4px}h2{font-size:14px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);margin:0 0 12px}.sub,.muted{color:var(--muted)}
section{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:20px;margin:16px 0}dl{display:grid;grid-template-columns:auto 1fr;gap:6px 16px;margin:0}dt{color:var(--muted)}dd{margin:0;font-variant-numeric:tabular-nums}
button{background:var(--accent);border:0;color:#06121f;font-weight:600;border-radius:8px;padding:11px 18px;font-size:15px;cursor:pointer}button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}.error{color:var(--bad)}.safe{color:var(--ok);font-weight:600}
</style></head><body><main>
<h1>Xero Payroll Helper</h1><p class="sub">正式公司只读阶段 · ${escapeHtml(formatZoned(view.now))}</p>
<section><h2>安全边界</h2><p class="safe">只读取 Xero 已有 Pay Run；不会创建 Draft、修改 Bonus、Post 或申报。</p></section>
<section><h2>Xero 读回结果</h2>${result}</section>
<button id="sync" type="button">从 Xero 重新同步</button><p id="sync-status" class="muted" role="status" aria-live="polite"></p>
<p class="muted">Bonus 税后增加额使用最近一张“无 Bonus 的 Posted payslip”作为固定工资净额基准。最终 IRD filing 状态仍须在 Xero 核对。</p>
</main><script>
document.getElementById("sync").addEventListener("click",()=>location.reload());
</script></body></html>`;
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
