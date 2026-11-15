import { test } from "node:test";
import assert from "node:assert/strict";
import { TUESDAY_CHECK, WEDNESDAY_POST } from "../../src/app/state.ts";
import {
  currentPayPeriodFor,
  formatZoned,
  nextOccurrence,
  payPeriodDueAtOrBefore,
  payPeriodFor,
  zonedDateString,
  zonedTimeToUtc,
} from "../../src/time/auckland.ts";

test("奥克兰本地时间转换能区分 NZST 与 NZDT", () => {
  // 2026-09-23 10:00 仍是 NZST（+12）。
  assert.equal(zonedTimeToUtc({ year: 2026, month: 9, day: 23, hour: 10, minute: 0 }).toISOString(),
    "2026-09-22T22:00:00.000Z");
  // DST 于 2026-09-27 开始，09-30 10:00 已是 NZDT（+13）。
  assert.equal(zonedTimeToUtc({ year: 2026, month: 9, day: 30, hour: 10, minute: 0 }).toISOString(),
    "2026-09-29T21:00:00.000Z");
});

test("formatZoned 输出带偏移量和时区名，供日志与邮件使用", () => {
  assert.equal(formatZoned(new Date("2026-09-23T01:00:00Z")), "2026-09-23 13:00:00 +12:00 (Pacific/Auckland)");
  assert.equal(formatZoned(new Date("2026-09-29T21:00:00Z")), "2026-09-30 10:00:00 +13:00 (Pacific/Auckland)");
});

test("nextOccurrence 找到下一个周二 09:00 与周三 10:00", () => {
  const from = new Date("2026-09-23T01:00:00Z"); // 周三 13:00 NZST
  // 09-29 09:00 已是 NZDT（+13），对应 UTC 前一天 20:00。
  assert.equal(nextOccurrence(from, TUESDAY_CHECK).toISOString(), "2026-09-28T20:00:00.000Z");
  assert.equal(nextOccurrence(from, WEDNESDAY_POST).toISOString(), "2026-09-29T21:00:00.000Z");
});

test("nextOccurrence 跨 DST 切换仍按本地时刻对齐", () => {
  const from = new Date("2026-09-20T01:00:00Z"); // 周日 13:00 NZST
  // 周二 2026-09-22 09:00 仍在 NZST。
  assert.equal(nextOccurrence(from, TUESDAY_CHECK).toISOString(), "2026-09-21T21:00:00.000Z");
  // 下周二 09-29 09:00 已是 NZDT（+13）。
  assert.equal(
    nextOccurrence(new Date("2026-09-23T01:00:00Z"), TUESDAY_CHECK).toISOString(),
    "2026-09-28T20:00:00.000Z",
  );
});

test("nextOccurrence 永远是严格未来时刻", () => {
  const exactlyTen = new Date("2026-09-29T21:00:00Z"); // 周三 10:00 NZDT
  assert.equal(nextOccurrence(exactlyTen, WEDNESDAY_POST).toISOString(), "2026-10-06T21:00:00.000Z");
});

test("周周期按 7 天对齐到锚点付款日", () => {
  assert.deepEqual(payPeriodFor(new Date("2026-09-23T01:00:00Z"), "2026-09-30"), {
    payPeriodStartDate: "2026-09-17",
    payPeriodEndDate: "2026-09-23",
    paymentDate: "2026-09-23",
  });
  assert.deepEqual(payPeriodFor(new Date("2026-09-29T22:00:00Z"), "2026-09-30"), {
    payPeriodStartDate: "2026-09-24",
    payPeriodEndDate: "2026-09-30",
    paymentDate: "2026-09-30",
  });
});

test("正式日历允许周期跨过付款日", () => {
  assert.deepEqual(payPeriodFor(new Date("2026-09-28T01:00:00Z"), "2026-09-30", "Pacific/Auckland", -2, 4), {
    payPeriodStartDate: "2026-09-28", payPeriodEndDate: "2026-10-04", paymentDate: "2026-09-30",
  });
});

test("当前工资周期按起止日期包含今天，周四刷新不会提前切到下周", () => {
  assert.deepEqual(currentPayPeriodFor(new Date("2026-09-30T12:00:00Z"), "2026-09-30", "Pacific/Auckland", -2, 4), {
    payPeriodStartDate: "2026-09-28",
    payPeriodEndDate: "2026-10-04",
    paymentDate: "2026-09-30",
  });
});

test("payPeriodDueAtOrBefore 取「付款日不晚于今天」的周期，用于补跑漏掉的周三", () => {
  // 周四 2026-09-24 11:00 NZST：刚刚过去的付款日是 09-23。
  assert.deepEqual(payPeriodDueAtOrBefore(new Date("2026-09-23T23:00:00Z"), "2026-09-30"), {
    payPeriodStartDate: "2026-09-17",
    payPeriodEndDate: "2026-09-23",
    paymentDate: "2026-09-23",
  });
  // 周二 2026-09-22 15:00 NZST：最近一个已到期付款日仍是上周的 09-16。
  assert.deepEqual(payPeriodDueAtOrBefore(new Date("2026-09-22T03:00:00Z"), "2026-09-30"), {
    payPeriodStartDate: "2026-09-10",
    payPeriodEndDate: "2026-09-16",
    paymentDate: "2026-09-16",
  });
  // 付款日当天与 payPeriodFor 指向同一周期。
  assert.deepEqual(
    payPeriodDueAtOrBefore(new Date("2026-09-29T22:00:00Z"), "2026-09-30"),
    payPeriodFor(new Date("2026-09-29T22:00:00Z"), "2026-09-30"),
  );
});

test("zonedDateString 取本地日期而不是 UTC 日期", () => {
  assert.equal(zonedDateString(new Date("2026-09-22T22:00:00Z")), "2026-09-23");
});
