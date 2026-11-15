import { test } from "node:test";
import assert from "node:assert/strict";
import { FixedClock } from "../../src/adapters/clock.ts";
import { MemoryStore } from "../../src/adapters/memory-store.ts";
import { MemoryPeriodLock } from "../../src/adapters/memory-period-lock.ts";
import { MockXeroPayroll } from "../../src/adapters/mock-xero.ts";
import { OutboxMailer } from "../../src/adapters/outbox-mailer.ts";
import { NotificationService } from "../../src/app/notification-service.ts";
import { TuesdayCheckService } from "../../src/app/tuesday-check.ts";
import { readPostState } from "../../src/app/state.ts";
import { SchedulerRunner } from "../../src/scheduler/runner.ts";
import { makePayRun, testConfig, TEST_BONUS_TYPE, TEST_CALENDAR, TEST_EMPLOYEE } from "../helpers.ts";

function setup(now: Date) {
  const config = testConfig({ PAY_PERIOD_START_OFFSET_DAYS: "-2", PAY_PERIOD_END_OFFSET_DAYS: "4" });
  const clock = new FixedClock(now);
  const store = new MemoryStore({ role: "scheduler", writable: ["draft", "post"] });
  const mailer = new OutboxMailer();
  const xero = new MockXeroPayroll({ payrollCalendarId: TEST_CALENDAR, employeeId: TEST_EMPLOYEE, bonusEarningsType: TEST_BONUS_TYPE, payRuns: [makePayRun({ payRunId: "PR-WEEK", payPeriodStartDate: "2026-09-21", payPeriodEndDate: "2026-09-27" })] });
  const notifications = new NotificationService({ store, mailer, now: () => clock.now() });
  const status = new TuesdayCheckService({ xero, store, notifications, clock, config, periodLock: new MemoryPeriodLock() });
  const runner = new SchedulerRunner({ clock, store, config, tuesdayCheck: status, draftInitializer: { ensureDraft: async () => ({ payRunId: "PR-WEEK" }) }, manualPosting: { begin: async () => {}, reconcile: async () => {} }, notifications });
  return { runner, store, mailer, notifications };
}

test("07:00状态检查写入本地，重复 tick 不会再次查询", async () => {
  const { runner, store } = setup(new Date("2026-09-21T19:01:00Z"));
  const first = await runner.tick();
  assert.equal(first.some((item) => item.kind === "daily-status-check"), true);
  const state = await readPostState(store);
  assert.equal(state.tuesdayChecks[0]?.payRunStatus, "Draft");
  const second = await runner.tick();
  assert.equal(second.some((item) => item.kind === "daily-status-check"), false);
});

test("周四09:00把未Posted提醒持久化，下一轮投递且不重复", async () => {
  const { runner, store, mailer } = setup(new Date("2026-09-23T21:01:00Z"));
  const first = await runner.tick();
  assert.deepEqual(first.map((item) => item.kind), ["daily-status-check"]);
  await runner.tick();
  assert.equal((await readPostState(store)).notifications[0]?.message.kind, "unposted-reminder");
  await runner.tick();
  assert.equal(mailer.sent().length, 1);
  await runner.tick();
  assert.equal(mailer.sent().length, 1);
});
