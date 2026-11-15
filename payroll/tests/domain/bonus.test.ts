import { test } from "node:test";
import assert from "node:assert/strict";
import { assertBonusNetDeltaNotNegative, calculateBonus } from "../../src/domain/bonus.ts";
import { PayrollStopError } from "../../src/domain/errors.ts";
import { money } from "../../src/domain/money.ts";

test("Bonus 税后增加额取加 Bonus 前后 totalPay 之差", () => {
  const result = calculateBonus({
    bonusGross: money(100_000),
    totalPayBefore: money(200_000),
    totalPayAfter: money(267_000),
  });
  assert.equal(result.bonusNetDelta.cents, 67_000);
  assert.equal(result.transferTotal.cents, 267_000);
});

test("无 Bonus 时增加额为 0", () => {
  const result = calculateBonus({
    bonusGross: money(0),
    totalPayBefore: money(200_000),
    totalPayAfter: money(200_000),
  });
  assert.equal(result.bonusNetDelta.cents, 0);
});

test("净额下降时停机并通知，不把负数当正常结果", () => {
  const result = calculateBonus({
    bonusGross: money(50_000),
    totalPayBefore: money(200_000),
    totalPayAfter: money(190_000),
  });
  assert.throws(
    () => assertBonusNetDeltaNotNegative(result),
    (error: unknown) =>
      error instanceof PayrollStopError && error.reason === "BONUS_NET_DELTA_NEGATIVE",
  );
});
