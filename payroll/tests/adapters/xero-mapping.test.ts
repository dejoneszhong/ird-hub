import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { money, parseMoney } from "../../src/domain/money.ts";
import {
  buildBonusPayslipUpdate,
  moneyFromXeroNumber,
  toDomainPayRun,
  toDomainPaySlip,
  toIsoDate,
} from "../../src/adapters/xero-mapping.ts";
import { hydratePayRun } from "../../src/adapters/xero-sdk.ts";
import type { XeroPayRunJson, XeroPaySlipJson } from "../../src/adapters/xero-mapping.ts";

/** 用 Xero 官方文档里的示例响应做夹具，避免凭空编造字段名。 */
async function loadDraftFixture(): Promise<XeroPayRunJson> {
  const path = fileURLToPath(new URL("../fixtures/xero-payrun-draft.json", import.meta.url));
  return JSON.parse(await readFile(path, "utf8")) as XeroPayRunJson;
}

test("Xero 日期字段带时间，映射时截断为 YYYY-MM-DD", () => {
  assert.equal(toIsoDate("2017-05-05T00:00:00"), "2017-05-05");
  assert.throws(() => toIsoDate(undefined));
});

test("Xero 的 JSON number 金额转为整数分时不受浮点误差影响", () => {
  assert.equal(moneyFromXeroNumber(266.72).cents, 26_672);
  assert.equal(moneyFromXeroNumber(2134.9).cents, 213_490);
  assert.equal(moneyFromXeroNumber(547.07).cents, 54_707);
  assert.equal(moneyFromXeroNumber(0).cents, 0);
  assert.equal(moneyFromXeroNumber(undefined).cents, 0);
  // 经典浮点陷阱：0.1 + 0.2 必须仍然得到 30 分。
  assert.equal(moneyFromXeroNumber(0.1 + 0.2).cents, 30);
});

test("映射 pay run：状态、周期、付款日与 payslip 净额", async () => {
  const payRun = toDomainPayRun(await loadDraftFixture());
  assert.equal(payRun.payRunId, "e1e889e4-d574-4224-b4e7-d962346ae3a1");
  assert.equal(payRun.payRunStatus, "Draft");
  assert.equal(payRun.payPeriodStartDate, "2017-05-05");
  assert.equal(payRun.payPeriodEndDate, "2017-05-11");
  assert.equal(payRun.paymentDate, "2017-05-12");
  assert.equal(payRun.paySlips.length, 1);
  assert.equal(payRun.paySlips[0]?.totalPay.cents, 27_872);
});

test("Posted 状态与时间会映射到领域模型", () => {
  const payRun = toDomainPayRun({
    payRunID: "PR-1",
    payrollCalendarID: "CAL-1",
    periodStartDate: "2017-05-05T00:00:00",
    periodEndDate: "2017-05-18T00:00:00",
    paymentDate: "2017-05-12T00:00:00",
    payRunStatus: "Posted",
    postedDateTime: "2026-09-23T10:03:00+12:00",
  });
  assert.equal(payRun.payRunStatus, "Posted");
  assert.equal(payRun.postedAt, "2026-09-23T10:03:00+12:00");
});

test("未知 Xero payRunStatus 必须拒绝，不能默认成 Draft", () => {
  assert.throws(() => toDomainPayRun({
    payRunID: "PR-2",
    periodStartDate: "2017-05-05T00:00:00",
    periodEndDate: "2017-05-18T00:00:00",
    paymentDate: "2017-05-12T00:00:00",
    payRunStatus: "Processing",
  }), /未知的 payRunStatus.*Processing/);
});

test("映射 payslip：earningsType 优先用 EarningsRateID，扣款明细含税与 KiwiSaver", async () => {
  const payRun = await loadDraftFixture();
  const slip = toDomainPaySlip(payRun.paySlips?.[0] as XeroPaySlipJson);
  assert.equal(slip.paySlipId, "382d1755-cbfe-4e5a-a5a9-27b9015d00c5");
  assert.equal(slip.employeeId, "641aa9ab-aef5-4e7f-8833-540cc64dbf75");
  assert.equal(slip.earningsLines[0]?.earningsType, "f3e7b74d-7bad-4a1c-b864-996069fbaf14");
  assert.equal(slip.earningsLines[0]?.amount.cents, 35_000);
  const names = slip.deductions.map((line) => line.name).join(" | ");
  assert.match(names, /Employee tax \(type 11\)/);
  assert.match(names, /KiwiSaver Voluntary Contributions/);
  assert.match(names, /Kiwisaver/);
  assert.match(names, /Statutory deduction/);
});

test("构造 Bonus 更新时保留全部既有行项目，只追加一条 Bonus 行", async () => {
  const payRun = await loadDraftFixture();
  const original = payRun.paySlips?.[0] as XeroPaySlipJson;
  const update = buildBonusPayslipUpdate(original, {
    earningsRateId: "bonus-rate-uuid",
    amount: parseMoney("1000.00"),
  });

  // 既有 earnings 行必须在，否则 PUT 会把员工的正常工资删掉。
  assert.equal(update.earningsLines.length, 2);
  assert.ok(update.earningsLines.some((line) => line.displayName === "Ordinary Time"));
  const bonus = update.earningsLines.find((line) => line.earningsRateID === "bonus-rate-uuid");
  assert.equal(bonus?.fixedAmount, 1000);
  assert.equal(bonus?.isSystemGenerated, false);

  // 其余每一种行项目都必须原样回传，包括最容易被漏掉的 employerTaxLines。
  assert.equal(update.deductionLines.length, 1);
  assert.equal(update.employeeTaxLines.length, 1);
  assert.equal(update.employerTaxLines.length, 1);
  assert.equal(update.superannuationLines.length, 1);
  assert.equal(update.statutoryDeductionLines.length, 1);
  assert.equal((update.taxSettings as { taxCode?: string })?.taxCode, "M");
  assert.equal((update.grossEarningsHistory as { daysPaid?: number })?.daysPaid, 5);
});

test("重复提交同一 Bonus 时替换该行而不是叠加", async () => {
  const payRun = await loadDraftFixture();
  const original = payRun.paySlips?.[0] as XeroPaySlipJson;
  const first = buildBonusPayslipUpdate(original, {
    earningsRateId: "bonus-rate-uuid",
    amount: parseMoney("1000.00"),
  });
  const second = buildBonusPayslipUpdate(
    { ...original, earningsLines: first.earningsLines },
    { earningsRateId: "bonus-rate-uuid", amount: parseMoney("500.00") },
  );
  const bonusLines = second.earningsLines.filter((line) => line.earningsRateID === "bonus-rate-uuid");
  assert.equal(bonusLines.length, 1, "同一个 earnings rate 只允许一条 Bonus 行");
  assert.equal(bonusLines[0]?.fixedAmount, 500);
  assert.equal(second.earningsLines.length, 2);
});

test("无 Bonus 会删除对应 earnings 行，不向 Xero 写入零金额 Bonus", async () => {
  const payRun = await loadDraftFixture();
  const original = payRun.paySlips?.[0] as XeroPaySlipJson;
  const withBonus = buildBonusPayslipUpdate(original, { earningsRateId: "bonus-rate-uuid", amount: parseMoney("500.00") });
  const cleared = buildBonusPayslipUpdate({ ...original, earningsLines: withBonus.earningsLines }, { earningsRateId: "bonus-rate-uuid", amount: parseMoney("0.00") });
  assert.equal(cleared.earningsLines.some((line) => line.earningsRateID === "bonus-rate-uuid"), false);
  assert.ok(cleared.earningsLines.some((line) => line.displayName === "Ordinary Time"));
});

test("缺少 payRunID 或 paySlipID 时拒绝映射，避免把脏数据当成工资事实", async () => {
  assert.throws(() => toDomainPayRun({}));
  assert.throws(() => toDomainPaySlip({ totalPay: 100 }), /paySlipID|employeeID/);
});

test("payslip 总净额或 earnings 金额缺失时停止，不能映射成 0", () => {
  assert.throws(() => toDomainPaySlip({ paySlipID: "S", employeeID: "E" }), /totalPay/);
  assert.throws(() => toDomainPaySlip({ paySlipID: "S", employeeID: "E", totalPay: 1, earningsLines: [{ earningsRateID: "B" }] }), /earnings line.*金额/);
});

test("金额换算为 Xero 的十进制数字", async () => {
  const payRun = await loadDraftFixture();
  const update = buildBonusPayslipUpdate(payRun.paySlips?.[0] as XeroPaySlipJson, {
    earningsRateId: "r",
    amount: money(123_456),
  });
  assert.equal(update.earningsLines.find((line) => line.earningsRateID === "r")?.fixedAmount, 1234.56);
});

test("只读同步会逐张读取 payslip 明细，不能把 PayRun 摘要中的空 earnings 当成无 Bonus", async () => {
  const requested: string[] = [];
  const hydrated = await hydratePayRun({
    payRunID: "PR-READONLY",
    payrollCalendarID: "CAL-1",
    periodStartDate: "2026-09-28T00:00:00",
    periodEndDate: "2026-10-04T00:00:00",
    paymentDate: "2026-09-30T00:00:00",
    payRunStatus: "Draft",
    paySlips: [{ paySlipID: "SLIP-1", employeeID: "EMP-1", totalPay: 949.56 }],
  }, async (paySlipId) => {
    requested.push(paySlipId);
    return {
      paySlipID: paySlipId,
      employeeID: "EMP-1",
      totalPay: 949.56,
      earningsLines: [{ earningsRateID: "BONUS-1", fixedAmount: 500 }],
    };
  });

  assert.deepEqual(requested, ["SLIP-1"]);
  assert.equal(hydrated.paySlips[0]?.earningsLines[0]?.earningsType, "BONUS-1");
  assert.equal(hydrated.paySlips[0]?.earningsLines[0]?.amount.cents, 50_000);
});
