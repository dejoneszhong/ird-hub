import { PayrollStopError } from "./errors.ts";
import type { Money } from "./money.ts";
import { subtractMoney } from "./money.ts";

export interface BonusCalculation {
  /** 用户输入的税前 Bonus。 */
  readonly bonusGross: Money;
  /** 加入 Bonus 前同一 Draft payslip 的 totalPay。 */
  readonly totalPayBefore: Money;
  /** 加入 Bonus 并等 Xero 重算后读回的 totalPay。 */
  readonly totalPayAfter: Money;
  /** Bonus 税后增加额 = 加入后 - 加入前。 */
  readonly bonusNetDelta: Money;
  /** 本周人工转账总额 = 加入 Bonus 后 Xero 返回的 totalPay。 */
  readonly transferTotal: Money;
}

export function calculateBonus(input: {
  readonly bonusGross: Money;
  readonly totalPayBefore: Money;
  readonly totalPayAfter: Money;
}): BonusCalculation {
  const bonusNetDelta = subtractMoney(input.totalPayAfter, input.totalPayBefore);
  return {
    bonusGross: input.bonusGross,
    totalPayBefore: input.totalPayBefore,
    totalPayAfter: input.totalPayAfter,
    bonusNetDelta,
    transferTotal: input.totalPayAfter,
  };
}

/**
 * Xero 重算后净额反而下降，说明本地对 Draft 的理解和 Xero 不一致，
 * 必须停机通知，不能把负数当成正常结果展示给用户。
 */
export function assertBonusNetDeltaNotNegative(calculation: BonusCalculation): void {
  if (calculation.bonusNetDelta.cents < 0) {
    throw new PayrollStopError(
      "BONUS_NET_DELTA_NEGATIVE",
      `加入 Bonus 后 totalPay 反而减少 ${-calculation.bonusNetDelta.cents} 分，停止并需要人工核对 Xero`,
      {
        totalPayBeforeCents: calculation.totalPayBefore.cents,
        totalPayAfterCents: calculation.totalPayAfter.cents,
      },
    );
  }
}
