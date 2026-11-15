import { InvalidAmountError } from "./errors.ts";

/** ISO 日期字符串 YYYY-MM-DD（不以本地 Date 对象跨时区传递日期）。 */
export type IsoDate = string;
/** ISO 8601 时间戳字符串（用于审计记录）。 */
export type IsoTimestamp = string;

/** 金额一律用整数分存储，避免二进制浮点误差累积到工资数字上。 */
export interface Money {
  readonly cents: number;
}

const AMOUNT_PATTERN = /^-?\d{1,12}(\.\d{1,2})?$/;

export function money(cents: number): Money {
  if (!Number.isSafeInteger(cents)) {
    throw new InvalidAmountError(String(cents), "金额必须是以分为单位的整数");
  }
  return { cents };
}

/** 解析用户输入或 Xero 返回的十进制金额字符串，全程按字符串取整到分。 */
export function parseMoney(input: string): Money {
  const normalized = input.trim().replace(/,/g, "");
  if (!AMOUNT_PATTERN.test(normalized)) {
    throw new InvalidAmountError(
      input,
      `无法解析金额 ${JSON.stringify(input)}：只接受最多两位小数的十进制数字`,
    );
  }
  const negative = normalized.startsWith("-");
  const digits = negative ? normalized.slice(1) : normalized;
  const parts = digits.split(".");
  const whole = parts[0] ?? "0";
  const fraction = (parts[1] ?? "").padEnd(2, "0");
  const total = Number(whole) * 100 + Number(fraction);
  return money(negative ? -total : total);
}

export function formatMoney(value: Money): string {
  const negative = value.cents < 0;
  const absolute = Math.abs(value.cents);
  const whole = Math.floor(absolute / 100);
  const fraction = String(absolute % 100).padStart(2, "0");
  return `${negative ? "-" : ""}${whole}.${fraction}`;
}

export function addMoney(left: Money, right: Money): Money {
  return money(left.cents + right.cents);
}

export function subtractMoney(left: Money, right: Money): Money {
  return money(left.cents - right.cents);
}

export function sumMoney(values: readonly Money[]): Money {
  return money(values.reduce((total, value) => total + value.cents, 0));
}

export function isZero(value: Money): boolean {
  return value.cents === 0;
}

export function isNegative(value: Money): boolean {
  return value.cents < 0;
}

/**
 * 半分进位（half away from zero）取整到分。
 * Xero 可能返回超过两位小数的中间值，边界场景必须可复现，所以走十进制字符串而不是二进制乘法。
 */
export function roundToCents(amount: number): Money {
  if (!Number.isFinite(amount)) {
    throw new InvalidAmountError(String(amount), "金额必须是有限数字");
  }
  const sign = amount < 0 ? -1 : 1;
  const parts = Math.abs(amount).toFixed(8).split(".");
  const whole = parts[0] ?? "0";
  const fraction = (parts[1] ?? "").padEnd(8, "0");
  let total = Number(whole) * 100 + Number(fraction.slice(0, 2));
  if (Number(fraction[2] ?? "0") >= 5) {
    total += 1;
  }
  return money(sign * total);
}
