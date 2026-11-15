import { test } from "node:test";
import assert from "node:assert/strict";
import {
  emptyPostState,
  isTerminalWorkflow,
  normalisePostState,
  upsertWorkflow,
  visibleWorkflow,
  workflowFor,
} from "../../src/app/state.ts";
import type { PayrollWorkflowStatus, PeriodWorkflowRecord } from "../../src/app/state.ts";

function workflow(status: PayrollWorkflowStatus, start = "2026-09-17"): PeriodWorkflowRecord {
  return {
    payPeriodStartDate: start,
    payPeriodEndDate: "2026-09-23",
    paymentDate: "2026-09-23",
    status,
    filingStatus: "Unknown",
    attemptCount: 0,
  };
}

test("Post Failed legacy record migrates to recoverable NeedsAttention", () => {
  const state = normalisePostState({
    version: 1,
    locks: [],
    results: [{
      payPeriodStartDate: "2026-09-17",
      payPeriodEndDate: "2026-09-23",
      payRunId: "PR-1",
      status: "Post Failed",
      attempts: 3,
      reason: "POST_NOT_CONFIRMED",
      message: "not posted",
    }],
    tuesdayChecks: [],
    audit: [],
  });
  const migrated = workflowFor(state, "2026-09-17");
  assert.equal(migrated?.status, "NeedsAttention");
  assert.equal(migrated?.attemptCount, 3);
  assert.equal(isTerminalWorkflow(migrated!), false);
});

test("only XeroPosted is terminal", () => {
  for (const status of ["DraftMissing", "DraftReady", "AwaitingManualPost", "NeedsAttention"] as const) {
    assert.equal(isTerminalWorkflow(workflow(status)), false);
  }
  assert.equal(isTerminalWorkflow(workflow("XeroPosted")), true);
});

test("upsert replaces one period without dropping another", () => {
  const first = workflow("DraftReady", "2026-09-10");
  const second = workflow("AwaitingManualPost", "2026-09-17");
  const state = { ...emptyPostState(), workflows: [first, second] };
  const replacement = { ...second, status: "XeroPosted" as const, attemptCount: 1 };
  const result = upsertWorkflow(state, replacement);
  assert.equal(result.workflows.length, 2);
  assert.equal(workflowFor(result, "2026-09-10")?.status, "DraftReady");
  assert.equal(workflowFor(result, "2026-09-17")?.status, "XeroPosted");
});

test("最新状态检查失败显示具体异常而不是谎称 Draft 缺失", () => {
  const state = { ...emptyPostState(), tuesdayChecks: [{ payPeriodStartDate: "2026-09-17", checkedAt: "2026-09-22T00:00:00.000Z", ok: false, reason: "DRAFT_MISSING" as const, message: "missing" }] };
  const result = visibleWorkflow(state, { payPeriodStartDate: "2026-09-17", payPeriodEndDate: "2026-09-23", paymentDate: "2026-09-23" }, {
    payPeriodStartDate: "2026-09-17", payPeriodEndDate: "2026-09-23", paymentDate: "2026-09-23", payRunId: "OLD", paySlipId: "SLIP", bonusGrossCents: 100, bonusNetDeltaCents: 67, totalPayBeforeCents: 200000, totalPayAfterCents: 200067, updatedAt: "2026-09-21T00:00:00.000Z", idempotencyKey: "old", unchanged: false,
  });
  assert.equal(result?.status, "NeedsAttention");
});
