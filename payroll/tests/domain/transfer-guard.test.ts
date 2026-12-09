import { test } from "node:test";
import assert from "node:assert/strict";
import { postedOverTransfer } from "../../src/domain/transfer-guard.ts";
import { renderPage } from "../../src/server/page.ts";
import { emptyPostState } from "../../src/app/state.ts";

const snap = { automaticBankTransferCents: 58720, manualTransferAmountCents: 41280, bonusNetDeltaCents: 41280 };

test("过账税后总额 = 自动 + 手工：不警告；多出来才警告", () => {
  assert.equal(postedOverTransfer({ postedTotalPayCents: 100000, snapshot: snap, automaticBankTransferCents: 58720 }), undefined);
  assert.equal(postedOverTransfer({ postedTotalPayCents: 99000, snapshot: snap, automaticBankTransferCents: 58720 }), undefined);
  assert.deepEqual(postedOverTransfer({ postedTotalPayCents: 130000, snapshot: snap, automaticBankTransferCents: 58720 }),
    { postedCents: 130000, transferCents: 100000, autoCents: 58720, manualCents: 41280 });
});
test("未 Posted 不比较；没建草稿时按自动转账比较；没配置自动转账也没草稿时不误报", () => {
  assert.equal(postedOverTransfer({ postedTotalPayCents: undefined, snapshot: snap, automaticBankTransferCents: 58720 }), undefined);
  assert.equal(postedOverTransfer({ postedTotalPayCents: 60000, automaticBankTransferCents: 58720 })?.transferCents, 58720);
  assert.equal(postedOverTransfer({ postedTotalPayCents: 60000, automaticBankTransferCents: 0 }), undefined);
});

const period = { payPeriodStartDate: "2026-09-21", payPeriodEndDate: "2026-09-27", paymentDate: "2026-09-23" };
const snapshot = { payPeriodStartDate: "2026-09-21", payPeriodEndDate: "2026-09-27", paymentDate: "2026-09-23", payRunId: "PR1", paySlipId: "PS1",
  bonusGrossCents: 50000, bonusNetDeltaCents: 41280, totalPayBeforeCents: 58720, totalPayAfterCents: 100000, automaticBankTransferCents: 58720,
  manualTransferAmountCents: 41280, updatedAt: "2026-09-22T00:00:00.000Z", idempotencyKey: "k", unchanged: false };
const view = (totalPayCents: number, status: "Posted" | "Draft" = "Posted") => ({
  now: new Date("2026-09-23T03:00:00.000Z"), period, postState: emptyPostState(), warnings: [] as string[], snapshot, automaticBankTransferCents: 58720,
  liveCheck: { payPeriodStartDate: "2026-09-21", checkedAt: "2026-09-23T03:00:00.000Z", ok: true, payRunId: "PR1", payRunStatus: status, totalPayCents, message: "" },
});
test("页面与片段：过账多于转账时显示警告块（带弹窗数据），一致或未过账时不显示", () => {
  for (const v of ["week", "cycle"] as const) {
    const html = renderPage({ ...view(130000), view: v, fragment: true });
    assert.match(html, /data-pay-mismatch="2026-09-21:130000:100000"/);
    assert.match(html, /手工转账应为 712\.80 NZD/);
    assert.doesNotMatch(renderPage({ ...view(100000), view: v, fragment: true }), /pay-alert/);
    assert.doesNotMatch(renderPage({ ...view(130000, "Draft"), view: v, fragment: true }), /pay-alert/);
  }
});
