import { test } from "node:test";
import assert from "node:assert/strict";
import { dueSchedulerActions } from "../../src/scheduler/plan.ts";
import { emptyPostState } from "../../src/app/state.ts";
import { TEST_ANCHOR } from "../helpers.ts";

test("Scheduler 重启后从持久的当日检查记录恢复，不重复查询或提醒", () => {
  const now = new Date("2026-09-23T21:01:00Z");
  const initial = dueSchedulerActions(now, emptyPostState(), TEST_ANCHOR, "Pacific/Auckland", -2, 4);
  assert.deepEqual(initial.map((item) => item.kind), ["daily-status-check"]);

  const recovered = {
    ...emptyPostState(),
    tuesdayChecks: [{ payPeriodStartDate: "2026-09-21", checkedAt: "2026-09-23T19:00:00.000Z", ok: true, payRunId: "PR-1", payRunStatus: "Draft" as const, message: "Draft" }],
    notifications: [{ eventKey: "2026-09-21:unposted:2026-09-24", message: { kind: "unposted-reminder" as const, to: "x@example.invalid", subject: "s", body: "b", createdAt: "2026-09-23T21:01:00.000Z" }, attempts: 0, queuedAt: "2026-09-23T21:01:00.000Z", deliveredAt: "2026-09-23T21:02:00.000Z" }],
  };
  assert.deepEqual(dueSchedulerActions(now, recovered, TEST_ANCHOR, "Pacific/Auckland", -2, 4), []);
});
