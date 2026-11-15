import { loadConfig } from "../src/config.ts";
import type { AppConfig } from "../src/config.ts";
import { money } from "../src/domain/money.ts";
import type { PayRun, PaySlip } from "../src/domain/payrun.ts";
import type { PayPeriod } from "../src/domain/selection.ts";
import { payPeriodFor } from "../src/time/auckland.ts";

export const TEST_ANCHOR = "2026-09-30";
export const TEST_CALENDAR = "CAL-1";
export const TEST_EMPLOYEE = "EMP-1";
export const TEST_BONUS_TYPE = "Bonus Extra Pay";

/** 周三 2026-09-23 13:00 奥克兰本地时间（NZST, +12）。 */
export const WEDNESDAY_AFTERNOON = new Date("2026-09-23T01:00:00.000Z");
/** 周二 2026-09-22 15:00 奥克兰本地时间。 */
export const TUESDAY_AFTERNOON = new Date("2026-09-22T03:00:00.000Z");

export function testConfig(overrides: Record<string, string | undefined> = {}): AppConfig {
  return loadConfig({
    XERO_MODE: "mock",
    SERVICE_ROLE: "web",
    APP_TIMEZONE: "Pacific/Auckland",
    PAY_PERIOD_ANCHOR_DATE: TEST_ANCHOR,
    XERO_PAYROLL_CALENDAR_ID: TEST_CALENDAR,
    XERO_EMPLOYEE_ID: TEST_EMPLOYEE,
    XERO_BONUS_EARNINGS_TYPE: TEST_BONUS_TYPE,
    NOTIFY_TO: "payroll@example.invalid",
    ...overrides,
  });
}

/** 锚点为 2026-09-30（周三）时，09-23 当天所属的周期是 09-17 ~ 09-23。 */
export function weekPeriod(
  config: AppConfig = testConfig(),
  instant: Date = WEDNESDAY_AFTERNOON,
): PayPeriod {
  return payPeriodFor(instant, config.payPeriodAnchorDate, config.timezone);
}

export function makePaySlip(overrides: Partial<PaySlip> = {}): PaySlip {
  return {
    paySlipId: overrides.paySlipId ?? "SLIP-1",
    employeeId: overrides.employeeId ?? TEST_EMPLOYEE,
    totalPay: overrides.totalPay ?? money(200_000),
    earningsLines: overrides.earningsLines ?? [],
    deductions: overrides.deductions ?? [],
  };
}

export function makePayRun(overrides: Partial<PayRun> & { readonly payRunId: string }): PayRun {
  return {
    payRunId: overrides.payRunId,
    payrollCalendarId: overrides.payrollCalendarId ?? TEST_CALENDAR,
    payRunStatus: overrides.payRunStatus ?? "Draft",
    payPeriodStartDate: overrides.payPeriodStartDate ?? "2026-09-17",
    payPeriodEndDate: overrides.payPeriodEndDate ?? "2026-09-23",
    paymentDate: overrides.paymentDate ?? "2026-09-23",
    ...(overrides.postedAt === undefined ? {} : { postedAt: overrides.postedAt }),
    paySlips: overrides.paySlips ?? [makePaySlip()],
  };
}
