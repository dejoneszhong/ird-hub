import { test } from "node:test";
import assert from "node:assert/strict";
import { FixedClock } from "../../src/adapters/clock.ts";
import { MemoryStore } from "../../src/adapters/memory-store.ts";
import { MockXeroPayroll } from "../../src/adapters/mock-xero.ts";
import { OutboxMailer } from "../../src/adapters/outbox-mailer.ts";
import { MemoryPeriodLock } from "../../src/adapters/memory-period-lock.ts";
import { NotificationService } from "../../src/app/notification-service.ts";
import { TuesdayCheckService } from "../../src/app/tuesday-check.ts";
import type { PostState } from "../../src/app/state.ts";
import type { PayRun } from "../../src/domain/payrun.ts";
import { makePayRun, testConfig, weekPeriod, TEST_BONUS_TYPE, TEST_CALENDAR, TEST_EMPLOYEE } from "../helpers.ts";
import { TUESDAY_AFTERNOON } from "../helpers.ts";

function setup(seedPayRuns: readonly PayRun[] = []) {
  const config = testConfig();
  const clock = new FixedClock(TUESDAY_AFTERNOON);
  const store = new MemoryStore({ role: "test", writable: ["draft", "post"] });
  const mailer = new OutboxMailer();
  const xero = new MockXeroPayroll({
    payrollCalendarId: TEST_CALENDAR,
    employeeId: TEST_EMPLOYEE,
    bonusEarningsType: TEST_BONUS_TYPE,
    payRuns: seedPayRuns,
  });
  const notifications = new NotificationService({ store, mailer, now: () => clock.now() });
  return {
    clock,
    store,
    mailer,
    xero,
    period: weekPeriod(config),
    notifications,
    service: new TuesdayCheckService({ xero, store, notifications, clock, config, periodLock: new MemoryPeriodLock() }),
  };
}

test("每日检查：没有 PayRun 时只同步本地状态，不在07:00发邮件", async () => {
  const { service, notifications, mailer, xero, store, period } = setup();
  const outcome = await service.run({ period });

  assert.equal(outcome.ok, false);
  assert.equal(outcome.reason, "DRAFT_MISSING");
  assert.equal(outcome.mailed, false);
  assert.equal(xero.payRunCount(), 0, "周二检查不得创建 pay run");

  assert.equal(mailer.sent().length, 0, "落盘前不得直接发送");
  await notifications.flush();
  assert.equal(mailer.sent().length, 0);

  const state = store.peek<PostState>("post");
  assert.equal(state?.tuesdayChecks.length, 1);
  assert.equal(state?.tuesdayChecks[0]?.ok, false);
});

test("周二检查：存在唯一有效 Draft 时不发邮件", async () => {
  const { service, mailer, period } = setup([makePayRun({ payRunId: "PR-1" })]);
  const outcome = await service.run({ period });

  assert.equal(outcome.ok, true);
  assert.equal(outcome.payRunId, "PR-1");
  assert.equal(outcome.mailed, false);
  assert.equal(mailer.sent().length, 0);
});

test("周二检查：列表摘要没有 payslip 明细时会读取 PayRun 详情再校验", async () => {
  const { service, xero, period } = setup([makePayRun({ payRunId: "PR-SUMMARY" })]);
  const originalList = xero.listPayRuns.bind(xero);
  xero.listPayRuns = async (query) => (await originalList(query)).map((run) => ({ ...run, paySlips: [] }));

  const outcome = await service.run({ period });

  assert.equal(outcome.ok, true);
  assert.equal(outcome.payRunId, "PR-SUMMARY");
});

test("周二检查：提前 Posted 视为有效状态而不是缺少 Draft", async () => {
  const { service, period } = setup([makePayRun({ payRunId: "PR-POSTED", payRunStatus: "Posted" })]);

  const outcome = await service.run({ period });

  assert.equal(outcome.ok, true);
  assert.equal(outcome.payRunId, "PR-POSTED");
  assert.match(outcome.message, /Posted/);
});

test("每日检查：多个候选时记录异常但不提前发邮件", async () => {
  const { service, notifications, mailer, period } = setup([
    makePayRun({ payRunId: "PR-1" }),
    makePayRun({ payRunId: "PR-2" }),
  ]);
  const outcome = await service.run({ period });
  await notifications.flush();

  assert.equal(outcome.ok, false);
  assert.equal(outcome.reason, "DRAFT_AMBIGUOUS");
  assert.equal(mailer.sent().length, 0);
});

test("每日检查重复执行更新同一条本地记录且不产生通知", async () => {
  const { service, notifications, mailer, store, period } = setup();
  await service.run({ period });
  await service.run({ period });
  const state = store.peek<PostState>("post");
  assert.equal(state?.tuesdayChecks.length, 1);
  assert.equal(state?.notifications.length, 0);
  await notifications.flush();
  assert.equal(mailer.sent().length, 0);
});

test("已确认 Posted 后查询暂时失败仍保留终态且不会提醒", async () => {
  const { service, xero, store, period } = setup([makePayRun({ payRunId: "PR-POSTED", payRunStatus: "Posted" })]);
  await service.run({ period });
  xero.listPayRuns = async () => { throw new Error("network down"); };
  await service.run({ period });
  const state = store.peek<PostState>("post");
  assert.equal(state?.tuesdayChecks[0]?.payRunStatus, "Posted");
  assert.equal(await service.remindIfUnposted({ period, localDate: "2026-09-24" }), false);
});

test("周一 Draft 提醒与付款日提醒按事件键去重，已 Posted 不发付款日提醒", async () => {
  const { service, notifications, mailer, store, period } = setup();
  await service.remindDraftReady({ period });
  await service.remindDraftReady({ period });
  assert.equal(await service.remindPostDue({ period, localDate: "2026-09-23" }), true);
  const state = store.peek<PostState>("post");
  assert.deepEqual(state?.notifications.map((item) => item.eventKey).sort(), [`${period.payPeriodStartDate}:draft-ready`, `${period.payPeriodStartDate}:post-due:2026-09-23`].sort());
  await notifications.flush();
  assert.deepEqual(mailer.sent().map((item) => item.kind).sort(), ["draft-ready", "post-due"]);
  const posted = setup([makePayRun({ payRunId: "PR-POSTED", payRunStatus: "Posted" })]);
  await posted.service.run({ period: posted.period });
  assert.equal(await posted.service.remindPostDue({ period: posted.period, localDate: "2026-09-23" }), false);
});
