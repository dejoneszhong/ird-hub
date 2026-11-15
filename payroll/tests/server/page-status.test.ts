import { test } from "node:test";
import assert from "node:assert/strict";
import { renderPage } from "../../src/server/page.ts";
import { emptyPostState } from "../../src/app/state.ts";
import type { TuesdayCheckRecord } from "../../src/app/state.ts";

const period = { payPeriodStartDate: "2026-09-28", payPeriodEndDate: "2026-10-04", paymentDate: "2026-09-30" };
function render(check?: Partial<TuesdayCheckRecord>, posted = false) {
  return renderPage({ now: new Date("2026-10-01T00:00:00Z"), period, warnings: [],
    postState: { ...emptyPostState(), workflows: posted ? [{ ...period, status: "XeroPosted", filingStatus: "Unknown", attemptCount: 0 }] : [] },
    liveCheck: check === undefined ? undefined : { payPeriodStartDate: period.payPeriodStartDate, checkedAt: "2026-10-01T00:00:00Z", ok: true, message: "checked", ...check },
  });
}
function lamp(html: string, id: string) {
  const cycle = html.match(/<h2>本周工资周期<\/h2>([\s\S]*?)<\/section>/)?.[1];
  assert.ok(cycle, "状态灯必须在本周周期区域内");
  const match = cycle.match(new RegExp('<span id="' + id + '" class="status-light (ok|bad|wait)" role="status">([^<]+)</span>'));
  assert.ok(match, "周期内必须显示状态灯 " + id);
  return [match[1], match[2]];
}
for (const [status, posting, readback] of [
  ["Posted", ["ok", "Posted"], ["ok", "Posted"]],
  ["Draft", ["bad", "未完成"], ["ok", "Drafted"]],
] as const) {
  test(`Xero ${status} 正确显示本周两盏状态灯`, () => {
    const html = render({ payRunStatus: status });
    assert.deepEqual(lamp(html, "weekly-post-status"), posting);
    assert.deepEqual(lamp(html, "weekly-xero-status"), readback);
  });
}
test("本周没有工资单时显示红色未完成及未申报", () => {
  const html = render({ ok: false, reason: "DRAFT_MISSING" });
  assert.deepEqual(lamp(html, "weekly-post-status"), ["bad", "未完成"]);
  assert.deepEqual(lamp(html, "weekly-xero-status"), ["bad", "未申报"]);
});
test("查询失败不伪装为未申报或未完成", () => {
  const html = render({ ok: false, reason: "POST_NOT_CONFIRMED" });
  assert.deepEqual(lamp(html, "weekly-post-status"), ["wait", "状态查询失败"]);
  assert.deepEqual(lamp(html, "weekly-xero-status"), ["wait", "状态查询失败"]);
});
test("已确认 Posted 不因查询失败退回红灯", () => {
  const html = render({ ok: false, reason: "POST_NOT_CONFIRMED" }, true);
  assert.deepEqual(lamp(html, "weekly-post-status"), ["ok", "Posted"]);
  assert.deepEqual(lamp(html, "weekly-xero-status"), ["ok", "Posted"]);
});
test("尚未查询时明确显示待查询", () => {
  const html = render();
  assert.deepEqual(lamp(html, "weekly-post-status"), ["wait", "待查询"]);
  assert.deepEqual(lamp(html, "weekly-xero-status"), ["wait", "待查询"]);
});
