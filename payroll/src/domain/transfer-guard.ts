/**
 * 过账金额核对（用户 2026-12-10）：Xero 过账后的本周税后总额若大于“银行自动转账 + 本周需手工转账”，
 * 说明草稿在工具外被改过或金额输错，转账会少转；页面需醒目警告，由人核对后处理，工具不改任何金额。
 */
export interface PostedOverTransfer {
  readonly postedCents: number;
  readonly transferCents: number;
  readonly autoCents: number;
  readonly manualCents: number;
}

export function postedOverTransfer(input: {
  /** Xero 已 Posted 的本人 payslip 税后总额；未 Posted 或读不到时为 undefined。 */
  readonly postedTotalPayCents: number | undefined;
  readonly snapshot?: {
    readonly automaticBankTransferCents?: number;
    readonly manualTransferAmountCents?: number;
    readonly bonusNetDeltaCents: number;
  };
  /** 配置里的银行自动转账；本周没建过工具草稿时用它。 */
  readonly automaticBankTransferCents: number;
}): PostedOverTransfer | undefined {
  if (input.postedTotalPayCents === undefined) return undefined;
  const autoCents = input.snapshot?.automaticBankTransferCents ?? input.automaticBankTransferCents;
  if (input.snapshot === undefined && autoCents <= 0) return undefined; // 未配置自动转账又无草稿：无从比较，不误报
  const manualCents = input.snapshot === undefined ? 0 : input.snapshot.manualTransferAmountCents ?? input.snapshot.bonusNetDeltaCents;
  const transferCents = autoCents + manualCents;
  return input.postedTotalPayCents > transferCents
    ? { postedCents: input.postedTotalPayCents, transferCents, autoCents, manualCents }
    : undefined;
}
