import { test } from "node:test";
import assert from "node:assert/strict";
import { InvalidAmountError } from "../../src/domain/errors.ts";
import {
  addMoney,
  formatMoney,
  money,
  parseMoney,
  roundToCents,
  subtractMoney,
  sumMoney,
} from "../../src/domain/money.ts";

test("parseMoney 接受两位小数并忽略千分位", () => {
  assert.equal(parseMoney("1,234.56").cents, 123_456);
  assert.equal(parseMoney("1000").cents, 100_000);
  assert.equal(parseMoney(" 12.3 ").cents, 1_230);
  assert.equal(parseMoney("-25.50").cents, -2_550);
  assert.equal(parseMoney("0").cents, 0);
});

test("parseMoney 拒绝三位小数和非法输入，不做静默四舍五入", () => {
  assert.throws(() => parseMoney("0.005"), InvalidAmountError);
  assert.throws(() => parseMoney("abc"), InvalidAmountError);
  assert.throws(() => parseMoney("1.2.3"), InvalidAmountError);
  assert.throws(() => parseMoney(""), InvalidAmountError);
});

test("formatMoney 固定两位小数并保留符号", () => {
  assert.equal(formatMoney(money(123_456)), "1234.56");
  assert.equal(formatMoney(money(-5)), "-0.05");
  assert.equal(formatMoney(money(0)), "0.00");
});

test("金额加减保持整数分精度", () => {
  const total = sumMoney([parseMoney("0.10"), parseMoney("0.20")]);
  assert.equal(total.cents, 30);
  assert.equal(formatMoney(addMoney(total, parseMoney("1000.00"))), "1000.30");
  assert.equal(subtractMoney(parseMoney("10.00"), parseMoney("3.33")).cents, 667);
});

test("roundToCents 采用半分进位，避免二进制浮点误差", () => {
  assert.equal(roundToCents(2.675).cents, 268);
  assert.equal(roundToCents(0.005).cents, 1);
  assert.equal(roundToCents(-0.005).cents, -1);
  assert.equal(roundToCents(1.004).cents, 100);
  assert.equal(roundToCents(1000 * 0.33).cents, 33_000);
  assert.throws(() => roundToCents(Number.NaN), InvalidAmountError);
});

test("money 拒绝非整数分", () => {
  assert.throws(() => money(1.5), InvalidAmountError);
});
