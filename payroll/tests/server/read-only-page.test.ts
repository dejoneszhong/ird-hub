import { test } from "node:test";
import assert from "node:assert/strict";
import { renderReadOnlyPage } from "../../src/server/read-only-page.ts";
import { money } from "../../src/domain/money.ts";

test("正式只读页面只提供同步按钮与 Xero 金额，不包含 Draft 写入表单", () => {
  const html = renderReadOnlyPage({
    now: new Date("2026-09-28T01:00:00Z"),
    snapshot: {
      payRunId: "PR-1",
      status: "Draft",
      payPeriodStartDate: "2026-09-28",
      payPeriodEndDate: "2026-10-04",
      paymentDate: "2026-09-30",
      bonusGross: money(50_000),
      baseNetPay: money(58_720),
      bonusNetDelta: money(36_236),
      transferTotal: money(94_956),
    },
  });

  assert.match(html, /正式公司只读/);
  assert.match(html, /税前 Bonus<\/dt><dd>500\.00 NZD/);
  assert.match(html, /Bonus 税后增加额<\/dt><dd>362\.36 NZD/);
  assert.match(html, /人工转账总额<\/dt><dd>949\.56 NZD/);
  assert.match(html, /从 Xero 重新同步/);
  assert.doesNotMatch(html, /提交税前 Bonus|Draft \/ 更新 Draft|\/api\/draft/);
});

test("没有 Draft 时只读页面明确要求先在 Xero 完成，不暗示工具会创建", () => {
  const html = renderReadOnlyPage({ now: new Date("2026-09-28T01:00:00Z"), error: "没有唯一有效的 Draft（找到 0 个）" });
  assert.match(html, /没有唯一有效的 Draft/);
  assert.match(html, /请先在 Xero/);
  assert.doesNotMatch(html, /创建新的 Xero Draft/);
});
