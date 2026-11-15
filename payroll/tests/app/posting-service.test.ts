import { test } from "node:test";
import assert from "node:assert/strict";
import { FixedClock } from "../../src/adapters/clock.ts";
import { MemoryStore } from "../../src/adapters/memory-store.ts";
import { MockXeroPayroll } from "../../src/adapters/mock-xero.ts";
import { OutboxMailer } from "../../src/adapters/outbox-mailer.ts";
import { MemoryPeriodLock } from "../../src/adapters/memory-period-lock.ts";
import { DraftService } from "../../src/app/draft-service.ts";
import { ManualPostingService } from "../../src/app/posting-service.ts";
import type { PostState } from "../../src/app/state.ts";
import { PayrollStopError } from "../../src/domain/errors.ts";
import { parseMoney } from "../../src/domain/money.ts";
import type { PayRun } from "../../src/domain/payrun.ts";
import {
  makePayRun,
  testConfig,
  weekPeriod,
  TEST_BONUS_TYPE,
  TEST_CALENDAR,
  TEST_EMPLOYEE,
  WEDNESDAY_AFTERNOON,
} from "../helpers.ts";

const FIVE_MINUTES_MS = 5 * 60_000;
const THIRTY_ONE_MINUTES_MS = 31 * 60_000;
const TWO_HOURS_MS = 120 * 60_000;

function setup(seedPayRuns: readonly PayRun[] = []) {
  const config = testConfig();
  const clock = new FixedClock(WEDNESDAY_AFTERNOON);
  const store = new MemoryStore({ role: "test", writable: ["draft", "post"] });
  const mailer = new OutboxMailer();
  const xero = new MockXeroPayroll({
    payrollCalendarId: TEST_CALENDAR,
    employeeId: TEST_EMPLOYEE,
    bonusEarningsType: TEST_BONUS_TYPE,
    payRuns: seedPayRuns,
  });
  const period = weekPeriod(config);
  const periodLock = new MemoryPeriodLock();
  return {
    config,
    clock,
    store,
    mailer,
    xero,
    period,
    periodLock,
    posting: new ManualPostingService({ xero, store, mailer, clock, config, periodLock }),
    drafts: new DraftService({ xero, store, clock, config, periodLock }),
  };
}

test("web lease prevents scheduler transition until the draft transaction releases", async () => {
  const { posting, periodLock, period, store } = setup();
  const guard = await periodLock.acquire(period.payPeriodStartDate, "web");
  await assert.rejects(() => posting.begin({ period }), /租约正被/);
  assert.equal(postState(store)?.workflows.length ?? 0, 0);
  await guard.release();
  assert.equal((await posting.begin({ period })).status, "NeedsAttention");
});

test("scheduler lease rejects draft without mutating Xero", async () => {
  const { drafts, periodLock, period, xero } = setup();
  const guard = await periodLock.acquire(period.payPeriodStartDate, "scheduler");
  await assert.rejects(
    () => drafts.submitBonus({ period, bonusGross: parseMoney("10.00") }),
    (error: unknown) => error instanceof PayrollStopError && error.reason === "POSTING_LOCKED",
  );
  assert.equal(xero.requests().length, 0);
  await guard.release();
});

function postState(store: MemoryStore): PostState | undefined {
  return store.peek<PostState>("post");
}

function pendingKinds(store: MemoryStore): readonly string[] {
  return (postState(store)?.notifications ?? []).map((item) => item.message.kind);
}

function countKind(store: MemoryStore, kind: string): number {
  return pendingKinds(store).filter((item) => item === kind).length;
}

function pendingBody(store: MemoryStore, kind: string): string {
  const found = (postState(store)?.notifications ?? []).find((item) => item.message.kind === kind);
  assert.ok(found, `没有找到 ${kind} 通知`);
  return found.message.body;
}

test("周三 10:00 进入 AwaitingManualPost 并锁定修改，绝不调用任何过账操作", async () => {
  const { posting, drafts, store, xero, period, clock } = setup();
  await drafts.submitBonus({ period, bonusGross: parseMoney("1000.00") });
  const beganAt = clock.now();

  const outcome = await posting.begin({ period });

  assert.equal(outcome.status, "AwaitingManualPost");
  assert.equal(outcome.payRunId, xero.payRuns()[0]?.payRunId);
  assert.equal(outcome.filingStatus, "Unknown");
  assert.equal(
    outcome.nextCheckAt,
    new Date(beganAt.getTime() + FIVE_MINUTES_MS).toISOString(),
  );
  assert.equal(xero.payRuns()[0]?.payRunStatus, "Draft", "工具不得自行把 pay run 置为 Posted");

  const operations: readonly string[] = xero.requests().map((request) => request.operation);
  assert.equal(operations.includes("postPayRun"), false, "生产端口不得存在任何过账操作");
  assert.deepEqual([...pendingKinds(store)], ["manual-post-required"]);
  assert.match(pendingBody(store, "manual-post-required"), /Post and file/);

  await assert.rejects(
    () => drafts.submitBonus({ period, bonusGross: parseMoney("10.00") }),
    (error: unknown) => error instanceof PayrollStopError && error.reason === "POSTING_LOCKED",
  );
});

test("人工在 Xero 过账后复核到 Posted，给出金额并保持 filing Unknown", async () => {
  const { posting, drafts, store, xero, period, clock } = setup();
  await drafts.submitBonus({ period, bonusGross: parseMoney("1000.00") });
  const begun = await posting.begin({ period });
  assert.ok(begun.payRunId);

  xero.simulateExternalPost(begun.payRunId);
  clock.advance(FIVE_MINUTES_MS);
  const outcome = await posting.reconcile({ period });

  assert.equal(outcome.status, "XeroPosted");
  assert.equal(outcome.filingStatus, "Unknown");
  assert.equal(outcome.calculation?.bonusGross.cents, 100_000);
  assert.equal(outcome.calculation?.bonusNetDelta.cents, 67_000);
  assert.equal(outcome.calculation?.transferTotal.cents, 267_000);
  assert.equal(outcome.totalPayCents, 267_000);
  assert.equal(outcome.nextCheckAt, undefined);
  assert.ok(outcome.postedAt);
  assert.deepEqual([...pendingKinds(store)], ["manual-post-required", "post-success"]);
  assert.match(pendingBody(store, "post-success"), /不能证明 IRD 最终接受/);
  assert.match(pendingBody(store, "post-success"), /2670\.00/);
});

test("临时 GET 失败保持可恢复状态，不误报 Posted 也不重复发邮件", async () => {
  const { posting, drafts, store, xero, period, clock } = setup();
  await drafts.submitBonus({ period, bonusGross: parseMoney("1000.00") });
  await posting.begin({ period });

  xero.failNextCall("getPayRun");
  clock.advance(FIVE_MINUTES_MS);
  const outcome = await posting.reconcile({ period });

  assert.equal(outcome.status, "AwaitingManualPost", "查询失败不得终态化，也不得升级为成功");
  assert.equal(outcome.lastErrorCode, "POST_NOT_CONFIRMED");
  assert.match(outcome.lastErrorMessage ?? "", /getPayRun|网络|失败/);
  assert.equal(outcome.nextCheckAt, new Date(clock.now().getTime() + FIVE_MINUTES_MS).toISOString());
  assert.deepEqual([...pendingKinds(store)], ["manual-post-required"], "临时错误不重复发邮件");
});

test("Posted 但缺少目标 payslip 时保持 NeedsAttention，绝不生成零金额成功结果", async () => {
  const { posting, drafts, store, xero, period } = setup();
  await drafts.submitBonus({ period, bonusGross: parseMoney("1000.00") });
  const begun = await posting.begin({ period });
  assert.ok(begun.payRunId);
  xero.replacePayRun(
    makePayRun({ payRunId: begun.payRunId, payRunStatus: "Posted", paySlips: [] }),
  );

  const outcome = await posting.reconcile({ period });

  assert.equal(outcome.status, "NeedsAttention");
  assert.equal(outcome.lastErrorCode, "EMPLOYEE_MISMATCH");
  assert.equal(outcome.calculation, undefined);
  assert.equal(outcome.totalPayCents, undefined);
  assert.deepEqual([...pendingKinds(store)], ["manual-post-required", "draft-reminder"]);
});

test("等待 30 分钟发一次延迟提醒，超过 2 小时只升级一次", async () => {
  const { posting, drafts, store, period, clock } = setup();
  await drafts.submitBonus({ period, bonusGross: parseMoney("1000.00") });
  await posting.begin({ period });

  clock.advance(THIRTY_ONE_MINUTES_MS);
  const delayed = await posting.reconcile({ period });
  assert.equal(delayed.status, "AwaitingManualPost");
  assert.equal(countKind(store, "manual-post-delayed"), 1);

  await posting.reconcile({ period });
  assert.equal(countKind(store, "manual-post-delayed"), 1, "重复 tick 不得重复提醒");

  clock.advance(TWO_HOURS_MS);
  const escalated = await posting.reconcile({ period });
  assert.equal(escalated.status, "NeedsAttention");
  assert.ok(escalated.nextCheckAt, "升级后仍必须继续复核");

  await posting.reconcile({ period });
  assert.equal(countKind(store, "manual-post-escalated"), 1);
  assert.equal(countKind(store, "manual-post-required"), 1);
  assert.equal(countKind(store, "manual-post-delayed"), 1);
});

test("升级后人工完成过账仍能自动恢复为 XeroPosted，且成功通知只发一次", async () => {
  const { posting, drafts, store, xero, period, clock } = setup();
  await drafts.submitBonus({ period, bonusGross: parseMoney("1000.00") });
  const begun = await posting.begin({ period });
  assert.ok(begun.payRunId);

  clock.advance(TWO_HOURS_MS + 60_000);
  const escalated = await posting.reconcile({ period });
  assert.equal(escalated.status, "NeedsAttention");

  xero.simulateExternalPost(begun.payRunId);
  clock.advance(FIVE_MINUTES_MS);
  const recovered = await posting.reconcile({ period });

  assert.equal(recovered.status, "XeroPosted");
  assert.equal(recovered.calculation?.transferTotal.cents, 267_000);
  assert.equal(countKind(store, "post-success"), 1);

  const requestsAfterSuccess = xero.requests().length;
  await posting.reconcile({ period });
  assert.equal(countKind(store, "post-success"), 1, "已 Posted 的周期不得重复通知");
  assert.equal(xero.requests().length, requestsAfterSuccess, "已 Posted 的周期不再调用 Xero");
});

test("周三开始时 Xero 已经 Posted，直接进入成功路径", async () => {
  const { posting, store, period } = setup([
    makePayRun({
      payRunId: "PR-ALREADY-POSTED",
      payRunStatus: "Posted",
      postedAt: "2026-09-23T12:05:00+12:00",
    }),
  ]);

  const outcome = await posting.begin({ period });

  assert.equal(outcome.status, "NeedsAttention");
  assert.equal(outcome.payRunId, "PR-ALREADY-POSTED");
  assert.equal(outcome.postedAt, undefined);
  assert.equal(outcome.calculation, undefined);
  assert.deepEqual([...pendingKinds(store)], ["draft-reminder"]);
});

test("本周没有唯一 Draft 时进入 NeedsAttention，且只提醒一次", async () => {
  const { posting, store, period, clock } = setup();

  const first = await posting.begin({ period });
  assert.equal(first.status, "NeedsAttention");
  assert.equal(first.lastErrorCode, "DRAFT_MISSING");
  assert.equal(first.nextCheckAt, new Date(clock.now().getTime() + FIVE_MINUTES_MS).toISOString());

  clock.advance(FIVE_MINUTES_MS);
  const second = await posting.reconcile({ period });
  assert.equal(second.status, "NeedsAttention");
  assert.equal(countKind(store, "draft-reminder"), 1, "同一错误不得重复通知");
});

test("重启后重复 begin 同一周期不会重复排队等待通知", async () => {
  const { posting, drafts, store, period } = setup();
  await drafts.submitBonus({ period, bonusGross: parseMoney("1000.00") });

  await posting.begin({ period });
  await posting.begin({ period });

  assert.equal(countKind(store, "manual-post-required"), 1);
});
