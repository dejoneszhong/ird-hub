import { formatMoney } from "../domain/money.ts";
import type { PayPeriod } from "../domain/selection.ts";
import type { PayrollWorkflowStatus, PeriodWorkflowRecord, PostState, TuesdayCheckRecord } from "../app/state.ts";
import type { DraftSnapshot } from "../app/state.ts";
import { formatZoned } from "../time/auckland.ts";
import { visibleWorkflow } from "../app/state.ts";
import { postedOverTransfer } from "../domain/transfer-guard.ts";

export interface PageView {
  readonly now: Date;
  readonly period: PayPeriod;
  readonly snapshot?: DraftSnapshot;
  readonly postState: PostState;
  readonly warnings: readonly string[];
  readonly liveCheck?: TuesdayCheckRecord;
  /** 24 小时内点过“去转账”（金额与当前一致）；按钮显示“待确认”，仍可再点。 */
  readonly transferPending?: { readonly clickedAt: string };
  /** true：只返回页面内容片段（无 html/head/样式/脚本/标题），由 gst 页面直接嵌入。 */
  readonly fragment?: boolean;
  /** 左侧栏分页：cycle=每周工资周期，bonus=提交税前 Bonus；不传则两个都显示。 */
  readonly view?: "cycle" | "bonus" | "week";
  /** 配置的银行自动转账（分），本周没有工具草稿时用于过账金额核对。 */
  readonly automaticBankTransferCents?: number;
}

/** Xero 过账税后总额大于“自动转账 + 手工转账”时的醒目警告；data-* 供 gst 页面弹窗使用。 */
function renderPayAlert(view: PageView, check: TuesdayCheckRecord | undefined): string {
  const hit = postedOverTransfer({
    postedTotalPayCents: check?.payRunStatus === "Posted" ? check.totalPayCents : undefined,
    ...(view.snapshot === undefined ? {} : { snapshot: view.snapshot }),
    automaticBankTransferCents: view.automaticBankTransferCents ?? 0,
  });
  if (hit === undefined) return "";
  const m = (cents: number) => formatMoney({ cents });
  return `<section class="pay-alert" role="alert" data-pay-mismatch="${view.period.payPeriodStartDate}:${hit.postedCents}:${hit.transferCents}" data-posted="${m(hit.postedCents)}" data-transfer="${m(hit.transferCents)}" data-diff="${m(hit.postedCents - hit.transferCents)}" data-auto="${m(hit.autoCents)}" data-manual="${m(hit.manualCents)}" data-should="${m(hit.postedCents - hit.autoCents)}">
    <h2>过账金额大于转账金额</h2>
    <p>Xero 过账税后 ${m(hit.postedCents)} NZD，转账合计 ${m(hit.transferCents)} NZD（自动 ${m(hit.autoCents)} + 手工 ${m(hit.manualCents)}），多 ${m(hit.postedCents - hit.transferCents)} NZD。</p>
    <p>先在 Xero 核对本周工资单。确认过账无误时，手工转账应为 ${m(hit.postedCents - hit.autoCents)} NZD。</p>
  </section>`;
}

export function renderPage(view: PageView): string {
  if (view.fragment === true && view.view === "week") return renderWeekFragment(view);
  const html = renderFullPage(view);
  if (view.fragment !== true) return html;
  const start = html.indexOf("</p>", html.indexOf('<p class="sub">')) + 4;
  const end = html.indexOf("</main>");
  // #result 在 gst 页面里已被 GST 结果占用，片段里改名避免冲突。
  return html.slice(start, end).replace('id="result"', 'id="prResult"');
}

function renderFullPage(view: PageView): string {
  const { period } = view;
  const snapshot = view.snapshot;
  const localWorkflow = visibleWorkflow(view.postState, period, snapshot);
  const check = view.liveCheck ?? view.postState.tuesdayChecks.find(
    (item) => item.payPeriodStartDate === period.payPeriodStartDate,
  );
  const workflow: PeriodWorkflowRecord | undefined = check === undefined || (!check.ok && localWorkflow !== undefined) ? localWorkflow : {
    ...period,
    ...(check.payRunId === undefined ? {} : { payRunId: check.payRunId }),
    status: check.payRunStatus === "Posted" ? "XeroPosted" : check.ok ? "DraftReady" : "NeedsAttention",
    filingStatus: "Unknown" as const,
    attemptCount: 0,
    lastCheckedAt: check.checkedAt,
    ...(check.reason === undefined ? {} : { lastErrorCode: check.reason, lastErrorMessage: check.message }),
    ...(check.payRunStatus === "Posted" ? { postedAt: check.checkedAt } : {}),
  };

  // Posted 是已确认终态；一次查询失败不能把绿灯降级。
  const posted = localWorkflow?.status === "XeroPosted" || check?.payRunStatus === "Posted";
  const draft = check?.ok === true && check.payRunStatus === "Draft";
  const missing = check?.ok === false && ["DRAFT_MISSING", "PERIOD_MISMATCH"].includes(check.reason ?? "");
  const unknown = check?.ok === false ? "状态查询失败" : "待查询";
  const postingLight = renderStatusLight("weekly-post-status", posted ? "ok" : draft || missing ? "bad" : "wait", posted ? "Posted" : draft || missing ? "未完成" : unknown);
  const xeroLight = renderStatusLight("weekly-xero-status", posted || draft ? "ok" : missing ? "bad" : "wait", posted ? "Posted" : draft ? "Drafted" : missing ? "未申报" : unknown);

  const rows: string[] = [];
  if (snapshot !== undefined) {
    rows.push(row("PayRunID", snapshot.payRunId));
    rows.push(row("税前 Bonus", `${formatMoney({ cents: snapshot.bonusGrossCents })} NZD`));
    rows.push(row("Bonus 税后增加额", `${formatMoney({ cents: snapshot.bonusNetDeltaCents })} NZD`));
    rows.push(row("Xero 本周税后总额", `${formatMoney({ cents: snapshot.totalPayAfterCents })} NZD`));
    rows.push(row("银行自动转账", `${formatMoney({ cents: snapshot.automaticBankTransferCents ?? 0 })} NZD`));
    rows.push(row("本周需手工转账", `${formatMoney({ cents: snapshot.manualTransferAmountCents ?? snapshot.bonusNetDeltaCents })} NZD`));
      } else {
    rows.push(`<p class="muted">暂无金额快照</p>`);
  }

  const showCycle = view.view !== "bonus";
  const showBonus = view.view !== "cycle";
  const manualAmount = snapshot === undefined ? "—" : formatMoney({ cents: snapshot.manualTransferAmountCents ?? snapshot.bonusNetDeltaCents });
  const statsBlock = snapshot === undefined ? "" : `<dl class="stats">${[
    ["税前 Bonus", snapshot.bonusGrossCents],
    ["Bonus 税后增加额", snapshot.bonusNetDeltaCents],
    ["Xero 本周税后总额", snapshot.totalPayAfterCents],
    ["银行自动转账", snapshot.automaticBankTransferCents ?? 0],
  ].map(([label, cents]) => `<div><dt>${label}</dt><dd>${formatMoney({ cents: Number(cents) })} <small>NZD</small></dd></div>`).join("")}</dl>`;
  const stage = workflow === undefined ? 0 : ({ DraftMissing: 0, DraftReady: 1, AwaitingManualPost: 2, NeedsAttention: 2, XeroPosted: 3 } as const)[workflow.status];
  const stepper = `<ol class="steps">${["Draft 已建", "Post and file", "已 Posted"].map((label, index) => `<li class="${index < stage ? "done" : index === stage ? (workflow?.status === "NeedsAttention" ? "bad" : "now") : ""}">${label}</li>`).join("")}</ol>`;
  const statusBlock = renderWorkflow(workflow);
  const draftLocked = workflow !== undefined && ["AwaitingManualPost", "NeedsAttention", "XeroPosted"].includes(workflow.status);
  const warnings =
    view.warnings.length === 0
      ? ""
      : `<section class="warn"><h2>上线前待补</h2><ul>${view.warnings
          .map((item) => `<li>${escapeHtml(item)}</li>`)
          .join("")}</ul></section>`;

  return `<!doctype html>
<html lang="zh-NZ">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Weekly Payroll</title>
<style>
:root{color-scheme:light dark;--ground:#fff;--panel:#fff;--quiet:#f5f6f6;--line:#d5e0ea;--line-strong:#9fb3c4;--ink:#231f20;--muted:#5f6368;--accent:#a3bfdb;--accent-hover:#91b0cf;--on-accent:#231f20;--ok:#17703f;--wait:#8a5a00;--bad:#b3261e;--warn-bg:#fff4d6;--warn-ink:#6b4500;--focus:#3b6f9e;--font:"Noto Sans SC","PingFang SC","Microsoft YaHei",system-ui,sans-serif}
@media (prefers-color-scheme:dark){:root{--ground:#111418;--panel:#181c21;--quiet:#1e2329;--line:#2d3641;--line-strong:#4a5866;--ink:#e8ecf1;--muted:#9aa4b2;--accent:#a3bfdb;--accent-hover:#b8cfe5;--on-accent:#101317;--ok:#3ddc97;--wait:#e7b75b;--bad:#ff7b72;--warn-bg:#2a2314;--warn-ink:#e8d9a8;--focus:#8fb8e6}}
  * { box-sizing: border-box; }
  body { margin:0; background:var(--ground); color:var(--ink); font:14px/1.7 var(--font); -webkit-font-smoothing:antialiased; }
  main { max-width:960px; margin:0 auto; padding:40px 28px 64px; }
  h1 { font-size:28px; font-weight:300; letter-spacing:.03em; margin:0 0 4px; }
  h1 strong { font-weight:700; }
  h2 { font-size:11px; font-weight:500; text-transform:uppercase; letter-spacing:.16em; color:var(--muted); margin:0 0 18px; }
  .sub { color:var(--muted); margin:0 0 28px; font-size:13px; }
  section { padding:28px 0; border-top:1px solid var(--line); }
  section:first-of-type { border-top:0; padding-top:4px; }
  .kicker { font-size:12px; color:var(--muted); }
  .hero-main { display:flex; align-items:baseline; gap:6px 16px; flex-wrap:wrap; }
  .hero-main .muted { flex-basis:100%; }
  .hero-actions { display:inline-flex; gap:10px; align-items:center; }
  .btn { display:inline-flex; align-items:center; justify-content:center; min-height:40px; padding:6px 20px; border-radius:999px; background:var(--accent); color:var(--on-accent); font-weight:600; text-decoration:none; border:1px solid transparent; }
  .btn:hover { background:var(--accent-hover); }
  .btn.secondary { background:transparent; color:var(--ink); border-color:var(--line-strong); font-weight:500; }
  .btn.secondary:hover { background:var(--quiet); }
  .btn.off { opacity:.45; pointer-events:none; }
  .btn:focus-visible { outline:3px solid var(--focus); outline-offset:3px; }
  .copy-note { font-size:12px; color:var(--muted); }
  .hero-row { display:flex; justify-content:space-between; align-items:flex-end; gap:24px; flex-wrap:wrap; }
  .big { margin:2px 0 4px; font-size:56px; line-height:1.1; font-weight:200; letter-spacing:-.01em; font-variant-numeric:tabular-nums; }
  .big small { font-size:14px; font-weight:400; color:var(--muted); margin-left:8px; letter-spacing:.08em; }
  .lamps { display:flex; gap:28px; margin:0; }
  .lamps div { display:flex; align-items:center; gap:10px; }
  .lamps dt { font-size:12px; color:var(--muted); }
  .lamps dd { margin:0; }
  .stats { display:flex; flex-wrap:wrap; gap:10px 28px; margin:24px 0 0; padding-top:16px; border-top:1px solid var(--line); }
  .stats div { display:flex; align-items:baseline; gap:10px; white-space:nowrap; }
  .stats dt { font-size:12px; color:var(--muted); }
  .stats dd { margin:0; font-size:18px; font-weight:300; font-variant-numeric:tabular-nums; }
  .stats dd small { font-size:11px; color:var(--muted); letter-spacing:.06em; }
  dl { margin:0; }
  #result dl { display:grid; grid-template-columns:minmax(120px,200px) 1fr; }
  #result dt, #result dd { padding:8px 0; border-bottom:1px solid var(--line); margin:0; }
  #result dt { color:var(--muted); }
  form { display:flex; gap:16px; flex-wrap:wrap; align-items:flex-end; }
  label { display:block; font-size:12px; color:var(--muted); margin-bottom:4px; }
  .field { display:flex; align-items:center; gap:12px; min-width:200px; }
  .field label { margin:0; white-space:nowrap; }
  .cols { display:grid; grid-template-columns:minmax(0,2fr) minmax(0,1fr); gap:0 48px; align-items:start; }
  .cols section { border-top:0; padding-top:4px; }
  .cols .caveat, .cols .warn { grid-column:1 / -1; }
  #result dt, #result dd { white-space:nowrap; }
  input[type="text"] { width:200px; font:inherit; background:transparent; border:0; border-bottom:1px solid var(--line-strong); color:var(--ink); border-radius:0; padding:8px 2px; min-height:44px; font-size:18px; font-variant-numeric:tabular-nums; }
  input[type="text"]:focus-visible { outline:0; border-bottom-color:var(--ink); box-shadow:0 1px 0 var(--ink); }
  input[type="text"]:disabled { color:var(--muted); }
  .choice { display:flex; gap:20px; align-items:center; width:100%; }
  .choice label { color:var(--ink); margin:0; display:flex; gap:6px; align-items:center; font-size:14px; }
  input[type="radio"] { accent-color:var(--accent); width:16px; height:16px; }
  button { font:inherit; font-weight:600; background:var(--accent); border:0; color:var(--on-accent); border-radius:999px; padding:10px 24px; min-height:44px; cursor:pointer; }
  button:hover { background:var(--accent-hover); }
  button:disabled { opacity:.45; cursor:not-allowed; }
  button:focus-visible { outline:3px solid var(--focus); outline-offset:3px; }
  input[type="radio"]:focus-visible { outline:3px solid var(--focus); outline-offset:2px; }
  .status-light { display:inline-flex; align-items:center; gap:8px; font-weight:600; padding:2px 12px 2px 10px; border-radius:999px; background:var(--quiet); border:1px solid var(--line); font-size:13px; }
  .status-light::before { content:""; width:8px; height:8px; border-radius:50%; background:currentColor; flex-shrink:0; }
  .status-light.ok { color:var(--ok); }
  .status-light.bad { color:var(--bad); }
  .status-light.wait { color:var(--wait); }
  .steps { list-style:none; display:flex; margin:0 0 22px; padding:0; counter-reset:s; }
  .steps li { flex:1; position:relative; padding-top:20px; font-size:12px; color:var(--muted); }
  .steps li::before { content:""; position:absolute; left:0; right:0; top:5px; height:2px; background:var(--line); }
  .steps li:last-child { flex:0 0 auto; padding-right:8px; }
  .steps li:last-child::before { display:none; }
  .steps li::after { content:""; position:absolute; left:0; top:0; width:12px; height:12px; border-radius:50%; background:var(--ground); border:2px solid var(--line-strong); }
  .steps li.done, .steps li.now { color:var(--ink); }
  .steps li.done::before { background:var(--ok); }
  .steps li.done::after { background:var(--ok); border-color:var(--ok); }
  .steps li.now::after { border-color:var(--accent); background:var(--accent); }
  .steps li.bad { color:var(--bad); }
  .steps li.bad::after { border-color:var(--bad); background:var(--bad); }
  .workflow p { margin:0 0 4px; }
  .status { margin:0 0 4px; font-weight:600; font-size:16px; }
  .status.ok { color:var(--ok); }
  .status.bad { color:var(--bad); }
  .status.wait { color:var(--wait); }
  .status.action { color:var(--ink); }
  .muted { color:var(--muted); margin:6px 0 0; font-size:13px; }
  .warn { background:var(--warn-bg); padding:18px 20px; border:0; border-radius:2px; margin:16px 0 0; }
  .pay-alert { border:2px solid #c0392b; color:#c0392b; padding:14px 18px; border-radius:4px; margin:12px 0; }
  .pay-alert h2 { margin:0 0 6px; font-size:16px; }
  .pay-alert p { margin:4px 0; }
  .warn ul { margin:0; padding-left:18px; color:var(--warn-ink); }
  .caveat { color:var(--muted); font-size:12px; margin:8px 0 0; }
  .error { color:var(--bad); }
  #result:not(:empty) { margin-top:20px; }
  .embedded h1, .embedded .sub { display:none; }
  .embedded main { padding:0; max-width:none; }
  .embedded .caveat { margin-top:0; }
  @media (max-width:1100px) { .cols { display:block; } }
  @media (max-width:750px) { main { padding:22px 14px; } h1 { font-size:24px; } .big { font-size:44px; } .field { min-width:100%; } .field input { flex:1; } }
</style>
</head>
<body>
<main${view.view === "cycle" ? ' class="cols"' : ""}>
  <h1><strong>Weekly Payroll</strong></h1>
  <p class="sub">金额均由 Xero 计算 · ${formatZoned(view.now)}</p>
  ${renderPayAlert(view, check)}

  ${showCycle ? `<section class="hero">
    <h2>本周工资周期</h2>
    <div class="hero-row">
      <div class="hero-main">
        <span class="kicker">本周需手工转账</span>
        <p class="big">${manualAmount}<small>NZD</small></p>
        <span class="hero-actions">
          <a class="btn${snapshot === undefined ? " off" : ""}" id="go-bank" href="https://secure.anz.co.nz/IBCS/service/payments" target="_blank" rel="noopener" data-amount="${snapshot === undefined ? "" : manualAmount}" data-period="${period.payPeriodStartDate}" ${snapshot === undefined ? 'aria-disabled="true" tabindex="-1"' : ""}>${view.transferPending === undefined ? "去转账" : "待确认"}</a>
          ${posted ? `<span class="btn off" id="go-xero" aria-disabled="true">已 Posted</span>` : `<a class="btn secondary" id="go-xero" href="https://payroll.xero.com/PayRun" target="_blank" rel="noopener">去 Xero Post</a>`}
        </span>
        <span class="copy-note" id="copy-note" role="status" aria-live="polite">${view.transferPending === undefined ? "" : `${formatZoned(new Date(view.transferPending.clickedAt)).slice(0, 16).replace("T", " ")} 点过“去转账”，待确认；如果还没转，可以再点一次。24 小时内请勿重复转账`}</span>
        <p class="muted">${period.payPeriodStartDate} ~ ${period.payPeriodEndDate} · 付款日 ${period.paymentDate}</p>
      </div>
      <dl class="lamps">
        <div><dt>工资过账</dt><dd>${postingLight}</dd></div>
        <div><dt>Xero 读回</dt><dd>${xeroLight}</dd></div>
      </dl>
    </div>
    ${statsBlock}
  </section>` : ""}

  ${showBonus ? `<section>
    <h2>提交税前 Bonus</h2>
    <form id="bonus-form">
      <div class="choice" role="radiogroup" aria-label="本周 Bonus">
        <label><input type="radio" name="bonus-choice" value="none"> 无 Bonus</label>
        <label><input type="radio" name="bonus-choice" value="has" checked> 有 Bonus</label>
      </div>
      <div class="field">
        <label for="bonus">税前 Bonus（NZD）</label>
        <input type="text" id="bonus" name="bonus" inputmode="decimal" placeholder="1000.00" autocomplete="off" required ${draftLocked ? "disabled" : ""}>
      </div>
      <button type="submit" ${draftLocked ? "disabled" : ""}>Draft / 更新 Draft</button>
    </form>
    <p class="muted" id="form-message" role="status" aria-live="polite">${draftLocked ? "Draft 已锁定，请按下方状态操作。" : ""}</p>
    <div id="result"></div>
  </section>` : ""}

  ${showCycle ? `<section>
    <h2>状态</h2>
    ${stepper}
    ${statusBlock}
    ${check === undefined ? "" : `<p class="muted">Xero 状态检查：${check.ok ? escapeHtml(check.payRunStatus ?? "通过") : `需要处理（${escapeHtml(check.reason ?? "未知原因")}）`} · ${formatZoned(new Date(check.checkedAt))}</p>`}
    ${snapshot === undefined ? "" : `<p class="muted">PayRunID ${escapeHtml(snapshot.payRunId)}</p>`}
  </section>` : ""}

  ${warnings}

  <p class="caveat">Xero 只能确认 Posted，不能证明 IRD 已接受；IRD filing 结果请在 Xero 核对。</p>
</main>
<script>
  if (window.self !== window.top) {
    document.documentElement.classList.add("embedded");
    let parentOrigin = "";
    try { parentOrigin = new URL(document.referrer).origin; } catch (_) { parentOrigin = ""; }
    window.irdParentOrigin = parentOrigin;
    if (parentOrigin) {
      const report = () => parent.postMessage({ type: "ird-height", h: document.querySelector("main").getBoundingClientRect().height + 8 }, parentOrigin);
      new ResizeObserver(report).observe(document.querySelector("main"));
      window.addEventListener("load", report);
    }
  }
</script>
${showCycle ? `<script>
  (function () {
    const bank = document.getElementById("go-bank");
    const note = document.getElementById("copy-note");
    if (!bank || !bank.dataset.amount) return;
    bank.addEventListener("click", function () {
      const amount = bank.dataset.amount.replace(/,/g, "");
      const wasPending = bank.textContent.trim() === "待确认";
      fetch("/api/transfer-click", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).catch(function () {});
      bank.textContent = "待确认";
      const done = function (ok) { note.textContent = (wasPending ? "之前已点过去转账，请确认没有重复转。" : "") + (ok ? "已复制 " + amount + "，到银行页直接粘贴" : "请手动输入 " + amount); };
      const fallback = function () {
        const box = document.createElement("textarea");
        box.value = amount; box.style.position = "fixed"; box.style.opacity = "0";
        document.body.appendChild(box); box.select();
        let ok = false;
        try { ok = document.execCommand("copy"); } catch (_) { ok = false; }
        document.body.removeChild(box); done(ok);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(amount).then(function () { done(true); }, fallback);
      else fallback();
    });
  })();
</script>` : ""}
${showBonus ? `<script>
  const form = document.getElementById("bonus-form");
  const message = document.getElementById("form-message");
  const result = document.getElementById("result");
  const draftLocked = ${JSON.stringify(draftLocked)};
  let refreshScheduled = false;
  document.querySelectorAll('input[name="bonus-choice"]').forEach((choice)=>choice.addEventListener("change",()=>{
    const none=document.querySelector('input[name="bonus-choice"]:checked').value==="none";
    document.getElementById("bonus").disabled=none||draftLocked;
    if(none) document.getElementById("bonus").value="0.00";
  }));
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const input = document.getElementById("bonus");
    const button = form.querySelector("button");
    button.disabled = true;
    message.className = "muted";
    message.textContent = "正在向 Xero 写入并读回…";
    result.innerHTML = "";
    try {
      const response = await fetch("/api/draft", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ bonus: document.querySelector('input[name="bonus-choice"]:checked').value === "none" ? "0.00" : input.value }),
      });
      const payload = await response.json();
      if (!response.ok) {
        message.className = "error";
        message.textContent = payload.message ?? "提交失败";
      } else {
        message.className = "muted";
        message.textContent = (payload.createdPayRun ? "已创建新的 Xero Draft。" : "已更新同一个 Xero Draft。") + " 正在转到每周工资周期…";
        result.innerHTML =
          '<dl>' +
          '<dt>PayRunID</dt><dd>' + payload.payRunId + '</dd>' +
          '<dt>税前 Bonus</dt><dd>' + payload.bonusGross + ' NZD</dd>' +
          '<dt>Bonus 税后增加额</dt><dd>' + payload.bonusNetDelta + ' NZD</dd>' +
          '<dt>Xero 本周税后总额</dt><dd>' + payload.transferTotal + ' NZD</dd>' +
          '<dt>银行自动转账</dt><dd>' + payload.automaticBankTransfer + ' NZD</dd>' +
              '<dt>本周需手工转账</dt><dd>' + payload.manualTransferAmount + ' NZD</dd>' +
              '</dl>';
        refreshScheduled = true;
        setTimeout(function () {
          if (window.irdParentOrigin) parent.postMessage({ type: "ird-nav", to: "payroll-cycle" }, window.irdParentOrigin);
          else location.href = "/?view=cycle";
        }, 800);
      }
    } catch (error) {
      message.className = "error";
      message.textContent = "网络错误：" + error;
    } finally {
      if (!refreshScheduled) button.disabled = draftLocked;
    }
  });
</script>` : ""}
</body>
</html>
`;
}

function renderStatusLight(id: string, tone: "ok" | "bad" | "wait", label: string): string {
  return `<span id="${id}" class="status-light ${tone}" role="status">${label}</span>`;
}

function renderWorkflow(workflow: PeriodWorkflowRecord | undefined): string {
  if (workflow === undefined) return `<div class="workflow"><p class="status">尚未开始本周流程</p><p>提交税前 Bonus 以创建 Xero Draft。</p></div>`;
  const states: Record<PayrollWorkflowStatus, { tone: string; title: string; action: string }> = {
    DraftMissing: { tone: "bad", title: "需要处理：本周没有 Draft", action: "提交 Bonus 创建 Draft，或在 Xero 核对工资周期。" },
    DraftReady: { tone: "action", title: "Draft 已准备", action: "核对金额；周三截止前可更新 Bonus。" },
    AwaitingManualPost: { tone: "wait", title: "等待你在 Xero 执行 Post and file", action: "在 Xero 完成 Post and file，工具每 5 分钟复核。" },
    NeedsAttention: { tone: "bad", title: "需要处理", action: "按提示检查 Xero，工具会继续复核。" },
    XeroPosted: { tone: "ok", title: "Xero 已 Posted", action: "按显示金额手工转账，并在 Xero 核对 IRD filing。" },
  };
  const state = states[workflow.status];
    const error = workflow.lastErrorMessage === undefined ? "" : `<p class="error">${escapeHtml(workflow.lastErrorMessage)}</p>`;
  return `<div class="workflow ${state.tone}"><p class="status ${state.tone}">${state.title}</p><p>${state.action}</p>${error}</div>`;
}

function row(label: string, value: string): string {
  return `<dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd>`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}


/* ---------------- 合并后的“本周工资”：三步一条线（税前奖金 → Xero 过账 → 转账） ---------------- */

function deriveWeek(view: PageView) {
  const { period } = view;
  const snapshot = view.snapshot;
  const localWorkflow = visibleWorkflow(view.postState, period, snapshot);
  const check = view.liveCheck ?? view.postState.tuesdayChecks.find(
    (item) => item.payPeriodStartDate === period.payPeriodStartDate,
  );
  const workflow: PeriodWorkflowRecord | undefined = check === undefined || (!check.ok && localWorkflow !== undefined) ? localWorkflow : {
    ...period,
    ...(check.payRunId === undefined ? {} : { payRunId: check.payRunId }),
    status: check.payRunStatus === "Posted" ? "XeroPosted" : check.ok ? "DraftReady" : "NeedsAttention",
    filingStatus: "Unknown" as const,
    attemptCount: 0,
    lastCheckedAt: check.checkedAt,
    ...(check.reason === undefined ? {} : { lastErrorCode: check.reason, lastErrorMessage: check.message }),
    ...(check.payRunStatus === "Posted" ? { postedAt: check.checkedAt } : {}),
  };
  const posted = localWorkflow?.status === "XeroPosted" || check?.payRunStatus === "Posted";
  const draft = check?.ok === true && check.payRunStatus === "Draft";
  const missing = check?.ok === false && ["DRAFT_MISSING", "PERIOD_MISMATCH"].includes(check.reason ?? "");
  const unknown = check?.ok === false ? "状态查询失败" : "待查询";
  const draftLocked = workflow !== undefined && ["AwaitingManualPost", "NeedsAttention", "XeroPosted"].includes(workflow.status);
  return { snapshot, workflow, check, posted, draft, missing, unknown, draftLocked };
}

export function renderWeekFragment(view: PageView): string {
  const { period } = view;
  const { snapshot, workflow, check, posted, draft, missing, unknown, draftLocked } = deriveWeek(view);
  const cents = snapshot === undefined ? undefined : snapshot.manualTransferAmountCents ?? snapshot.bonusNetDeltaCents;
  const manualAmount = cents === undefined ? "—" : formatMoney({ cents });
  const status = workflow?.status;
  // 现在该做哪一步：1 税前奖金，2 Xero 过账，3 转账
  const current = status === undefined || status === "DraftMissing" ? 1 : status === "XeroPosted" ? 3 : 2;
  const state = (n: number): "done" | "now" | "bad" | "todo" =>
    n < current ? "done" : n > current ? "todo" : status === "NeedsAttention" ? "bad" : "now";
  const tag = (n: number): string => {
    const st = state(n);
    return st === "done" ? "已完成" : st === "now" ? "现在做这一步" : st === "bad" ? "需要处理" : "稍后";
  };
  const step = (n: number, title: string, body: string): string =>
    `<li class="wk-step ${state(n)}"${state(n) === "now" || state(n) === "bad" ? ' aria-current="step"' : ""}><div class="wk-top"><span class="wk-no" aria-hidden="true">${state(n) === "done" ? "✓" : n}</span><h3>${title}</h3><span class="wk-tag">${tag(n)}</span></div>${body}</li>`;

  const postingLight = renderStatusLight("weekly-post-status", posted ? "ok" : draft || missing ? "bad" : "wait", posted ? "Posted" : draft || missing ? "未完成" : unknown);
  const xeroLight = renderStatusLight("weekly-xero-status", posted || draft ? "ok" : missing ? "bad" : "wait", posted ? "Posted" : draft ? "Drafted" : missing ? "未申报" : unknown);

  // ① 税前奖金
  const grossCents = snapshot?.bonusGrossCents;
  const noBonus = grossCents === 0;
  const summary = snapshot === undefined ? "" : `<dl class="wk-kv"><div><dt>税前 Bonus</dt><dd>${formatMoney({ cents: snapshot.bonusGrossCents })} <small>NZD</small></dd></div><div><dt>Bonus 税后增加额</dt><dd>${formatMoney({ cents: snapshot.bonusNetDeltaCents })} <small>NZD</small></dd></div></dl>`;
  const form = `<form id="bonus-form">
      <div class="choice" role="radiogroup" aria-label="本周 Bonus">
        <label><input type="radio" name="bonus-choice" value="none"${noBonus ? " checked" : ""}> 无 Bonus</label>
        <label><input type="radio" name="bonus-choice" value="has"${noBonus ? "" : " checked"}> 有 Bonus</label>
      </div>
      <div class="field">
        <label for="bonus">税前 Bonus（NZD）</label>
        <input type="text" id="bonus" name="bonus" inputmode="decimal" placeholder="1000.00" autocomplete="off" required value="${grossCents === undefined ? "" : escapeHtml(formatMoney({ cents: grossCents }).replace(/,/g, ""))}" ${draftLocked || noBonus ? "disabled" : ""}>
      </div>
      <button type="submit" ${draftLocked ? "disabled" : ""}>${snapshot === undefined ? "建 Draft" : "更新 Draft"}</button>
    </form>
    <p class="muted" id="form-message" role="status" aria-live="polite">${draftLocked ? "Draft 已锁定（周三 10:00 起），不能再改。" : snapshot === undefined ? "提交后会在 Xero 创建本周 Draft，并算出要转的金额。" : "周三 10:00 前可以改，改完点“更新 Draft”。"}</p>
    <div id="prResult"></div>`;
  const lockedNote = `<p class="muted" id="form-message" role="status" aria-live="polite">Draft 已锁定（周三 10:00 起），不能再改。</p>`;
  const step1 = step(1, "税前奖金", `${summary}${draftLocked ? lockedNote : form}`);

  // ② Xero 过账
  const checkLine = check === undefined ? "" : `<p class="muted">Xero 状态检查：${check.ok ? escapeHtml(check.payRunStatus ?? "通过") : `需要处理（${escapeHtml(check.reason ?? "未知原因")}）`} · ${formatZoned(new Date(check.checkedAt))}</p>`;
  const step2 = step(2, "Xero 过账", `${renderWorkflow(workflow)}
    <div class="hero-actions">${posted ? `<span class="btn off" id="go-xero" aria-disabled="true">已 Posted</span>` : `<a class="btn secondary" id="go-xero" href="https://payroll.xero.com/PayRun" target="_blank" rel="noopener">去 Xero Post</a>`}</div>
    ${checkLine}`);

  // ③ 转账
  const stats = snapshot === undefined ? "" : `<dl class="wk-kv"><div><dt>银行自动转账</dt><dd>${formatMoney({ cents: snapshot.automaticBankTransferCents ?? 0 })} <small>NZD</small></dd></div><div><dt>Xero 本周税后总额</dt><dd>${formatMoney({ cents: snapshot.totalPayAfterCents })} <small>NZD</small></dd></div></dl>`;
  const pendingNote = view.transferPending === undefined ? "" : `${formatZoned(new Date(view.transferPending.clickedAt)).slice(0, 16).replace("T", " ")} 点过“去转账”，待确认；如果还没转，可以再点一次。24 小时内请勿重复转账`;
  const step3 = step(3, "转账", `<span class="kicker">本周需手工转账</span>
    <p class="wk-big">${manualAmount}<small>NZD</small></p>
    <div class="hero-actions"><a class="btn${snapshot === undefined ? " off" : ""}" id="go-bank" href="https://secure.anz.co.nz/IBCS/service/payments" target="_blank" rel="noopener" data-amount="${snapshot === undefined ? "" : manualAmount}" data-period="${period.payPeriodStartDate}" ${snapshot === undefined ? 'aria-disabled="true" tabindex="-1"' : ""}>${view.transferPending === undefined ? "去转账" : "待确认"}</a></div>
    <span class="copy-note" id="copy-note" role="status" aria-live="polite">${pendingNote}</span>
    ${current < 3 && snapshot !== undefined ? `<p class="muted">金额以 Xero 过账后为准；过账后再转比较稳妥。</p>` : ""}
    ${stats}`);

  const warnings = view.warnings.length === 0 ? "" : `<section class="warn"><h2>上线前待补</h2><ul>${view.warnings.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul></section>`;
  const payRunLine = snapshot === undefined ? "" : `<p class="muted">PayRunID ${escapeHtml(snapshot.payRunId)}</p>`;

  return `
  <div class="wk">
    <header class="wk-head">
      <div><span class="kicker">本周工资周期</span><p class="wk-period">${period.payPeriodStartDate} ~ ${period.payPeriodEndDate}<span>付款日 ${period.paymentDate}</span></p></div>
      <dl class="lamps"><div><dt>工资过账</dt><dd>${postingLight}</dd></div><div><dt>Xero 读回</dt><dd>${xeroLight}</dd></div></dl>
    </header>
    ${renderPayAlert(view, check)}
    <ol class="wk-steps" aria-label="本周工资三步">${step1}${step2}${step3}</ol>
    ${payRunLine}
    ${warnings}
    <p class="caveat">Xero 只能确认 Posted，不能证明 IRD 已接受；IRD filing 结果请在 Xero 核对。</p>
  </div>
`;
}
