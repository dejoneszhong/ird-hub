import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyPostState } from "../../src/app/state.ts";
import type { PostState } from "../../src/app/state.ts";
import { dueSchedulerActions } from "../../src/scheduler/plan.ts";
import { TEST_ANCHOR } from "../helpers.ts";

const TUESDAY_0701 = new Date("2026-09-21T19:01:00Z");
const THURSDAY_0859 = new Date("2026-09-23T20:59:00Z");
const THURSDAY_0901 = new Date("2026-09-23T21:01:00Z");
const FRIDAY_0901 = new Date("2026-09-24T21:01:00Z");
const MONDAY_0701 = new Date("2026-09-27T19:01:00Z");
function stateWith(overrides: Partial<PostState>): PostState { return { ...emptyPostState(), ...overrides }; }
const planned = (now: Date, state: PostState) => dueSchedulerActions(now, state, TEST_ANCHOR, "Pacific/Auckland", -2, 4);

test("每天07:00后同步一次本周 Xero 状态", () => {
  const actions = planned(TUESDAY_0701, emptyPostState());
  assert.deepEqual(actions.map((item) => item.kind), ["initialize-draft", "daily-status-check", "daily-status-check"]);
  assert.equal(actions[1]?.at.toISOString(), "2026-09-21T19:00:00.000Z");
});

test("当天已有本地检查记录时不重复同步", () => {
  const state = stateWith({ tuesdayChecks: [{ payPeriodStartDate: "2026-09-21", checkedAt: "2026-09-21T19:00:10.000Z", ok: true, payRunId: "PR-1", payRunStatus: "Draft", message: "Draft" }] });
  assert.equal(planned(TUESDAY_0701, state).some((item) => item.kind === "daily-status-check" && item.period.paymentDate === "2026-09-23"), false);
});

test("周四09:00前不提醒，09:00后 Draft 每天提醒一次", () => {
  const checkedDraft = stateWith({ tuesdayChecks: [{ payPeriodStartDate: "2026-09-21", checkedAt: "2026-09-23T19:00:00.000Z", ok: true, payRunId: "PR-1", payRunStatus: "Draft", message: "Draft" }] });
  assert.equal(planned(THURSDAY_0859, checkedDraft).some((item) => item.kind === "daily-post-reminder"), false);
  assert.deepEqual(planned(THURSDAY_0901, checkedDraft).map((item) => item.kind), ["daily-post-reminder"]);
  const reminded = stateWith({ ...checkedDraft, notifications: [{ eventKey: "2026-09-21:unposted:2026-09-24", message: { kind: "unposted-reminder", to: "x@example.invalid", subject: "s", body: "b", createdAt: "2026-09-23T21:01:00.000Z" }, attempts: 0, queuedAt: "2026-09-23T21:01:00.000Z", deliveredAt: "2026-09-23T21:02:00.000Z" }] });
  assert.equal(planned(THURSDAY_0901, reminded).some((item) => item.kind === "daily-post-reminder"), false);
  const fridayChecked = stateWith({ ...reminded, tuesdayChecks: [{ ...checkedDraft.tuesdayChecks[0]!, checkedAt: "2026-09-24T19:00:00.000Z" }] });
  assert.equal(planned(FRIDAY_0901, fridayChecked).some((item) => item.kind === "daily-post-reminder"), true);
});

test("本地状态已确认 Posted 后不再发送提醒", () => {
  const posted = stateWith({ tuesdayChecks: [{ payPeriodStartDate: "2026-09-21", checkedAt: "2026-09-23T19:00:00.000Z", ok: true, payRunId: "PR-1", payRunStatus: "Posted", message: "Posted" }] });
  assert.equal(planned(THURSDAY_0901, posted).some((item) => item.kind === "daily-post-reminder"), false);
});

test("周一07:00会继续复核尚未Posted的逾期周期，同时检查当前周期", () => {
  const overdue = stateWith({ tuesdayChecks: [{ payPeriodStartDate: "2026-09-21", checkedAt: "2026-09-26T19:00:00.000Z", ok: true, payRunId: "OLD", payRunStatus: "Draft", message: "Draft" }] });
  const checks = planned(MONDAY_0701, overdue).filter((item) => item.kind === "daily-status-check");
  assert.deepEqual(checks.map((item) => item.period.paymentDate).sort(), ["2026-09-23", "2026-09-30"]);
});

test("逾期周期没有本地记录时先查询，不能直接发送提醒", () => {
  const actions = planned(MONDAY_0701, emptyPostState());
  assert.equal(actions.some((item) => item.kind === "daily-post-reminder"), false);
  assert.deepEqual(actions.filter((item) => item.kind === "daily-status-check").map((item) => item.period.paymentDate).sort(), ["2026-09-23", "2026-09-30"]);
});

const WEDNESDAY_0901 = new Date("2026-09-22T21:01:00Z");
const WEDNESDAY_0859 = new Date("2026-09-22T20:59:00Z");
const draftOnWednesday = stateWith({ tuesdayChecks: [{ payPeriodStartDate: "2026-09-21", checkedAt: "2026-09-22T19:00:00.000Z", ok: true, payRunId: "PR-1", payRunStatus: "Draft", message: "Draft" }] });

test("付款日09:00前不提醒，09:00后未Posted提醒一次并按日期去重", () => {
  assert.equal(planned(WEDNESDAY_0859, draftOnWednesday).some((item) => item.kind === "post-due-reminder"), false);
  const due = planned(WEDNESDAY_0901, draftOnWednesday).filter((item) => item.kind === "post-due-reminder");
  assert.equal(due.length, 1);
  const sent = stateWith({ ...draftOnWednesday, notifications: [{ eventKey: "2026-09-21:post-due:2026-09-23", attempts: 0, queuedAt: "2026-09-22T21:01:00.000Z", message: { kind: "post-due", to: "x@example.invalid", subject: "s", body: "b", createdAt: "2026-09-22T21:01:00.000Z" } }] });
  assert.equal(planned(WEDNESDAY_0901, sent).some((item) => item.kind === "post-due-reminder"), false);
});

test("付款日已Posted或当天未检查时不提醒", () => {
  const posted = stateWith({ tuesdayChecks: [{ ...draftOnWednesday.tuesdayChecks[0]!, payRunStatus: "Posted" }] });
  assert.equal(planned(WEDNESDAY_0901, posted).some((item) => item.kind === "post-due-reminder"), false);
  const stale = stateWith({ tuesdayChecks: [{ ...draftOnWednesday.tuesdayChecks[0]!, checkedAt: "2026-09-21T19:00:00.000Z" }] });
  assert.equal(planned(WEDNESDAY_0901, stale).some((item) => item.kind === "post-due-reminder"), false);
});
