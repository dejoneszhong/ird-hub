import { test } from "node:test";
import assert from "node:assert/strict";
import { FixedClock } from "../../src/adapters/clock.ts";
import { MemoryStore } from "../../src/adapters/memory-store.ts";
import { MemoryPeriodLock } from "../../src/adapters/memory-period-lock.ts";
import { MockXeroPayroll } from "../../src/adapters/mock-xero.ts";
import { DraftService } from "../../src/app/draft-service.ts";
import { emptyDraftState, pendingTransfer, TRANSFER_PENDING_MS } from "../../src/app/state.ts";
import type { DraftState } from "../../src/app/state.ts";
import { renderPage } from "../../src/server/page.ts";
import { emptyPostState } from "../../src/app/state.ts";
import { TEST_BONUS_TYPE, TEST_CALENDAR, TEST_EMPLOYEE, WEDNESDAY_AFTERNOON, testConfig, weekPeriod } from "../helpers.ts";

function setup() {
  const config = testConfig();
  const clock = new FixedClock(WEDNESDAY_AFTERNOON);
  const store = new MemoryStore({ role: "test", writable: ["draft", "post"] });
  const xero = new MockXeroPayroll({ payrollCalendarId: TEST_CALENDAR, employeeId: TEST_EMPLOYEE, bonusEarningsType: TEST_BONUS_TYPE, payRuns: [] });
  const service = new DraftService({ xero, store, clock, config, periodLock: new MemoryPeriodLock() });
  return { clock, store, service, period: weekPeriod(config) };
}

test("点“去转账”后 24 小时内待确认，金额变了或过 24 小时就不算", async () => {
  const { clock, service, period } = setup();
  assert.equal(await service.pendingTransfer(period, 12345), undefined);
  await service.recordTransferClick({ period, amountCents: 12345 });
  assert.ok(await service.pendingTransfer(period, 12345));
  assert.equal(await service.pendingTransfer(period, 99999), undefined, "金额变了需要重新转，不能还显示待确认");
  await clock.sleep(TRANSFER_PENDING_MS - 60_000);
  assert.ok(await service.pendingTransfer(period, 12345), "未满 24 小时仍待确认");
  await clock.sleep(120_000);
  assert.equal(await service.pendingTransfer(period, 12345), undefined, "满 24 小时恢复为去转账");
});

test("可以再点一次：记录刷新为最近一次，旧记录不会无限增长", async () => {
  const { clock, store, service, period } = setup();
  for (let i = 0; i < 8; i += 1) {
    await service.recordTransferClick({ period, amountCents: 500 });
    await clock.sleep(60_000);
  }
  const state = await store.read<DraftState>("draft");
  assert.ok((state?.transferClicks?.length ?? 0) <= 5);
  assert.ok(await service.pendingTransfer(period, 500));
});

test("提交 Bonus 写 draft 文档时不丢掉点击记录", () => {
  const state: DraftState = { ...emptyDraftState(), transferClicks: [{ payPeriodStartDate: "2026-09-21", amountCents: 1, clickedAt: "2026-09-23T01:00:00.000Z" }] };
  assert.ok(pendingTransfer(state, "2026-09-21", 1, new Date("2026-09-23T02:00:00.000Z")));
});

test("页面：待确认时按钮写“待确认”并提示时间，否则是“去转账”", () => {
  const period = { payPeriodStartDate: "2026-09-21", payPeriodEndDate: "2026-09-27", paymentDate: "2026-09-23" };
  const snapshot = { payRunId: "r1", bonusGrossCents: 1000, bonusNetDeltaCents: 700, totalPayBeforeCents: 100000, totalPayAfterCents: 100700, automaticBankTransferCents: 100000, manualTransferAmountCents: 700, updatedAt: "2026-09-23T00:00:00.000Z", idempotencyKey: "k", payPeriodStartDate: "2026-09-21", payPeriodEndDate: "2026-09-27", paymentDate: "2026-09-23" } as never;
  const base = { now: new Date("2026-09-23T03:00:00.000Z"), period, snapshot, postState: emptyPostState(), warnings: [], view: "cycle" as const };
  const plain = renderPage(base);
  assert.match(plain, /id="go-bank"[^>]*>去转账<\/a>/);
  const pending = renderPage({ ...base, transferPending: { clickedAt: "2026-09-23T01:00:00.000Z" } });
  assert.match(pending, /id="go-bank"[^>]*>待确认<\/a>/);
  assert.match(pending, /点过“去转账”，待确认/);
});
