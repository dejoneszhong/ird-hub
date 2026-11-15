import { test } from "node:test";
import assert from "node:assert/strict";
import { renderPage } from "../../src/server/page.ts";
import { emptyPostState } from "../../src/app/state.ts";

const period = { payPeriodStartDate: "2026-09-21", payPeriodEndDate: "2026-09-27", paymentDate: "2026-09-23" };
const base = { now: new Date("2026-09-23T03:00:00.000Z"), period, postState: emptyPostState(), warnings: [] as string[] };

test("fragment 模式只含页面内容：没有 html/head/样式/脚本/标题，result 改名", () => {
  for (const view of ["cycle", "bonus"] as const) {
    const html = renderPage({ ...base, view, fragment: true });
    assert.ok(!/<html|<head|<style|<script|<h1|<\/main>/.test(html), `${view} 片段不能带页面外壳`);
    assert.ok(!html.includes('id="result"'));
  }
  const cycle = renderPage({ ...base, view: "cycle", fragment: true });
  assert.match(cycle, /id="go-bank"/);
  assert.match(cycle, /本周工资周期/);
  const bonus = renderPage({ ...base, view: "bonus", fragment: true });
  assert.match(bonus, /id="bonus-form"/);
  assert.match(bonus, /id="prResult"/);
});

test("非 fragment 仍是完整页面", () => {
  const html = renderPage({ ...base, view: "bonus" });
  assert.match(html, /<html/);
  assert.match(html, /id="result"/);
});

const weekBase = { now: new Date("2026-09-23T03:00:00.000Z"), period, warnings: [] as string[], view: "week" as const, fragment: true };
const snap = { payRunId: "r1", bonusGrossCents: 1000, bonusNetDeltaCents: 700, totalPayBeforeCents: 100000, totalPayAfterCents: 100700, automaticBankTransferCents: 100000, manualTransferAmountCents: 700, updatedAt: "2026-09-23T00:00:00.000Z", idempotencyKey: "k", payPeriodStartDate: "2026-09-21", payPeriodEndDate: "2026-09-27", paymentDate: "2026-09-23" } as never;
const chk = (payRunStatus?: "Draft" | "Posted") => ({ payPeriodStartDate: period.payPeriodStartDate, checkedAt: "2026-09-23T02:00:00.000Z", ok: true, message: "m", ...(payRunStatus === undefined ? {} : { payRunStatus }) });
const stepClasses = (html: string) => [...html.matchAll(/<li class="wk-step (\w+)"/g)].map((m) => m[1]);

test("合并后的本周工资：没有 Draft 时现在做第 1 步，转账按钮不可点", () => {
  const html = renderPage({ ...weekBase, postState: emptyPostState() });
  assert.deepEqual(stepClasses(html), ["now", "todo", "todo"]);
  assert.match(html, /<button type="submit" >建 Draft<\/button>/);
  assert.match(html, /id="go-bank"[^>]*aria-disabled="true"/);
  assert.ok(!/<html|<script|<h1/.test(html));
});

test("合并后的本周工资：Draft 已建时第 1 步完成，现在做第 2 步，奖金可更新并带出旧金额", () => {
  const html = renderPage({ ...weekBase, postState: emptyPostState(), snapshot: snap, liveCheck: chk("Draft") });
  assert.deepEqual(stepClasses(html), ["done", "now", "todo"]);
  assert.match(html, /更新 Draft/);
  assert.match(html, /name="bonus"[^>]*value="10\.00"/);
  assert.match(html, /id="go-xero"[^>]*>去 Xero Post/);
  assert.match(html, /data-amount="7\.00" data-period="2026-09-21"/);
});

test("合并后的本周工资：已 Posted 时第 3 步现在做，奖金表单锁定，Xero 按钮变已 Posted", () => {
  const postState = { ...emptyPostState(), workflows: [{ ...period, status: "XeroPosted" as const, filingStatus: "Unknown" as const, attemptCount: 1 }] };
  const html = renderPage({ ...weekBase, postState, snapshot: snap, liveCheck: chk("Posted") });
  assert.deepEqual(stepClasses(html), ["done", "done", "now"]);
  assert.ok(!html.includes('id="bonus-form"'), "锁定后不再显示灰掉的表单");
  assert.match(html, /id="form-message"/);
  assert.match(html, /已 Posted/);
  assert.match(html, /Draft 已锁定/);
});

test("合并后的本周工资：点过去转账显示待确认；需要处理时第 2 步标红", () => {
  const html = renderPage({ ...weekBase, postState: emptyPostState(), snapshot: snap, liveCheck: chk("Draft"), transferPending: { clickedAt: "2026-09-23T01:00:00.000Z" } });
  assert.match(html, /id="go-bank"[^>]*>待确认<\/a>/);
  const bad = renderPage({ ...weekBase, postState: { ...emptyPostState(), workflows: [{ ...period, status: "NeedsAttention" as const, filingStatus: "Unknown" as const, attemptCount: 1, lastErrorMessage: "x" }] }, snapshot: snap });
  assert.deepEqual(stepClasses(bad), ["done", "bad", "todo"]);
});
