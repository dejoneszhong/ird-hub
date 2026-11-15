import type { StopReason } from "../domain/errors.ts";
import { formatMoney } from "../domain/money.ts";
import type { Money } from "../domain/money.ts";
import type { PayPeriod } from "../domain/selection.ts";
import type { MailMessage } from "../ports/mailer.ts";
import { AUCKLAND, formatZoned } from "../time/auckland.ts";

/** Xero 只能证明 Posted，不能证明 IRD 最终接受；所有邮件都必须保留这句话。 */
export const IRD_CAVEAT =
  "Xero Payroll API 只能确认 pay run 状态为 Posted，不能证明 IRD 最终接受。" +
  "界面上不会出现“IRD 已接受”；请在 Xero 中核对 payday filing 结果。";

function periodLabel(period: PayPeriod): string {
  return `${period.payPeriodStartDate} ~ ${period.payPeriodEndDate}（付款日 ${period.paymentDate}）`;
}

const REASON_ADVICE: Record<StopReason, string> = {
  DRAFT_MISSING: "在 Xero（或本工具）为本周周期创建 Draft pay run，并确认已写入税前 Bonus。",
  DRAFT_AMBIGUOUS: "Xero 中同一周期存在多个 pay run，需要在 Xero 里删除或合并多余的 Draft。",
  PERIOD_MISMATCH: "Xero 中的 pay run 周期与预期不一致，需要核对 payroll calendar 设置。",
  PAY_RUN_ALREADY_POSTED: "该 pay run 已经是 Posted，本工具不会再修改，请直接在 Xero 中处理。",
  EMPLOYEE_MISMATCH: "pay run 中没有目标员工的 payslip，需要核对员工与 payroll calendar 配置。",
  LOCAL_STATE_MISMATCH: "本地记录的 PayRunID 与 Xero 当前事实不一致，需要人工核对后再决定。",
  POST_NOT_CONFIRMED: "过账结果无法确认，请先登录 Xero 查看该 pay run 的真实状态，再决定手工处理。",
  POSTING_REQUIRES_MANUAL_XERO:
    "Xero Payroll NZ API 没有过账端点，本工具无法自动 Posted。请登录 Xero，打开该 Draft pay run，" +
    "核对金额后点击「Post and file」人工完成过账与 IRD payday filing。",
  POSTING_LOCKED: "该周期已进入 Posted 流程，本工具禁止再修改该 pay run。",
  BONUS_NET_DELTA_NEGATIVE: "加入 Bonus 后净额反而下降，需要人工核对 Xero 计算明细。",
  BONUS_BASELINE_MISSING: "找不到无 Bonus 的历史 Posted payslip，不能可靠计算 Bonus 税后增量。",
};

/** 人工过账在 Xero 界面里的准确动作名，所有提醒都必须用它。 */
const MANUAL_ACTION = "登录 Xero → 打开该 Draft pay run → 核对金额 → 点击「Post and file」。";

interface AmountPreview {
  readonly bonusGross?: Money;
  readonly bonusNetDelta?: Money;
  readonly transferTotal?: Money;
}

function amountLines(preview: AmountPreview): readonly string[] {
  if (preview.bonusGross === undefined || preview.transferTotal === undefined) return [];
  return [
    `税前 Bonus：${formatMoney(preview.bonusGross)}`,
    `Bonus 税后增加额：${preview.bonusNetDelta === undefined ? "待确认" : formatMoney(preview.bonusNetDelta)}`,
    `本周人工转账总额（Xero totalPay）：${formatMoney(preview.transferTotal)}`,
  ];
}

export function draftReminderMail(input: {
  readonly to: string;
  readonly period: PayPeriod;
  readonly reason: StopReason;
  readonly message: string;
  readonly now: Date;
}): MailMessage {
  return {
    kind: "draft-reminder",
    to: input.to,
    subject: `[Xero Payroll] 本周没有唯一有效的 Draft：${input.period.payPeriodStartDate}~${input.period.payPeriodEndDate}`,
    body: [
      `检查时间：${formatZoned(input.now, AUCKLAND)}`,
      `工资周期：${periodLabel(input.period)}`,
      `问题代码：${input.reason}`,
      `问题说明：${input.message}`,
      "",
      `建议动作：${REASON_ADVICE[input.reason]}`,
      "",
      "本工具不会自动创建或猜测 pay run；周三 10:00 之前没有唯一有效 Draft 就不会过账。",
      IRD_CAVEAT,
    ].join("\n"),
    createdAt: input.now.toISOString(),
  };
}

export function unpostedReminderMail(input: {
  readonly to: string;
  readonly period: PayPeriod;
  readonly payRunId?: string;
  readonly message: string;
  readonly now: Date;
}): MailMessage {
  return {
    kind: "unposted-reminder",
    to: input.to,
    subject: `[Xero Payroll] 本周工资仍未 Posted：${input.period.paymentDate}`,
    body: [
      `检查时间：${formatZoned(input.now, AUCKLAND)}`,
      `工资周期：${periodLabel(input.period)}`,
      ...(input.payRunId === undefined ? [] : [`PayRunID：${input.payRunId}`]),
      `当前状态：${input.message}`,
      "",
      `需要你做的事：${MANUAL_ACTION}`,
      "本工具不会也无法自动过账。",
      "",
      IRD_CAVEAT,
    ].join("\n"),
    createdAt: input.now.toISOString(),
  };
}

export function draftReadyMail(input: {
  readonly to: string;
  readonly period: PayPeriod;
  readonly now: Date;
}): MailMessage {
  return {
    kind: "draft-ready",
    to: input.to,
    subject: `[Xero Payroll] 本周 Draft 已建：请提交 Bonus（付款日 ${input.period.paymentDate}）`,
    body: [
      `工资周期：${periodLabel(input.period)}`,
      "",
      "需要你做的事：打开工资页面，选择「无 Bonus」或填写税前 Bonus 并提交；周三 10:00 前可随时更新。",
      "周三在 Xero 人工 Post and file。",
    ].join("\n"),
    createdAt: input.now.toISOString(),
  };
}

export function postDueMail(input: {
  readonly to: string;
  readonly period: PayPeriod;
  readonly payRunId?: string;
  readonly now: Date;
}): MailMessage {
  return {
    kind: "post-due",
    to: input.to,
    subject: `[Xero Payroll] 今天付款日：请在 Xero Post and file（${input.period.paymentDate}）`,
    body: [
      `工资周期：${periodLabel(input.period)}`,
      ...(input.payRunId === undefined ? [] : [`PayRunID：${input.payRunId}`]),
      "",
      `需要你做的事：${MANUAL_ACTION}`,
      "完成后工具会自动复核；周四起仍未 Posted 会每天再提醒。",
      "",
      IRD_CAVEAT,
    ].join("\n"),
    createdAt: input.now.toISOString(),
  };
}

export function postSuccessMail(input: {
  readonly to: string;
  readonly period: PayPeriod;
  readonly payRunId: string;
  readonly postedAt: Date;
  readonly bonusGross: Money;
  readonly bonusNetDelta: Money;
  readonly transferTotal: Money;
}): MailMessage {
  return {
    kind: "post-success",
    to: input.to,
    subject: `[Xero Payroll] 本周工资已 Xero Posted：${input.period.paymentDate}`,
    body: [
      `过账时间：${formatZoned(input.postedAt, AUCKLAND)}`,
      `工资周期：${periodLabel(input.period)}`,
      `PayRunID：${input.payRunId}`,
      "",
      `税前 Bonus：${formatMoney(input.bonusGross)}`,
      `Bonus 税后增加额：${formatMoney(input.bonusNetDelta)}`,
      `本周人工转账总额（Xero totalPay）：${formatMoney(input.transferTotal)}`,
      "",
      IRD_CAVEAT,
    ].join("\n"),
    createdAt: input.postedAt.toISOString(),
  };
}

/** 周三 10:00 的主提醒：请人工在 Xero 执行 Post and file。 */
export function manualPostRequiredMail(input: {
  readonly to: string;
  readonly period: PayPeriod;
  readonly payRunId?: string;
  readonly amounts?: AmountPreview;
  readonly now: Date;
}): MailMessage {
  const lines = [
    `提醒时间：${formatZoned(input.now, AUCKLAND)}`,
    `工资周期：${periodLabel(input.period)}`,
  ];
  if (input.payRunId !== undefined) lines.push(`PayRunID：${input.payRunId}`);
  lines.push(...amountLines(input.amounts ?? {}));
  lines.push(
    "",
    "本周已到周三 10:00 截止时间，本工具不再接受本周期修改。",
    `需要你做的事：${MANUAL_ACTION}`,
    "本工具不会也无法自动过账；完成 Xero 操作后，本工具会每 5 分钟复核并自动同步结果。",
    "",
    IRD_CAVEAT,
  );
  return {
    kind: "manual-post-required",
    to: input.to,
    subject: `[Xero Payroll] 请在 Xero 执行 Post and file：${input.period.paymentDate}`,
    body: lines.join("\n"),
    createdAt: input.now.toISOString(),
  };
}

/** 仍为 Draft 超过 30 分钟时的延迟提醒（每个周期只发一次）。 */
export function manualPostDelayedMail(input: {
  readonly to: string;
  readonly period: PayPeriod;
  readonly payRunId?: string;
  readonly waitedMinutes: number;
  readonly amounts?: AmountPreview;
  readonly now: Date;
}): MailMessage {
  const lines = [
    `提醒时间：${formatZoned(input.now, AUCKLAND)}`,
    `工资周期：${periodLabel(input.period)}`,
    `已等待：约 ${input.waitedMinutes} 分钟（Xero 中该 pay run 仍然是 Draft）`,
  ];
  if (input.payRunId !== undefined) lines.push(`PayRunID：${input.payRunId}`);
  lines.push(...amountLines(input.amounts ?? {}));
  lines.push("", `需要你做的事：${MANUAL_ACTION}`, "", IRD_CAVEAT);
  return {
    kind: "manual-post-delayed",
    to: input.to,
    subject: `[Xero Payroll] 仍在等待 Xero 过账（已约 ${input.waitedMinutes} 分钟）`,
    body: lines.join("\n"),
    createdAt: input.now.toISOString(),
  };
}

/** 仍为 Draft 超过 2 小时时的升级提醒（每个周期只发一次）；升级后仍会继续复核。 */
export function manualPostEscalatedMail(input: {
  readonly to: string;
  readonly period: PayPeriod;
  readonly payRunId?: string;
  readonly waitedMinutes: number;
  readonly amounts?: AmountPreview;
  readonly now: Date;
}): MailMessage {
  const lines = [
    `升级时间：${formatZoned(input.now, AUCKLAND)}`,
    `工资周期：${periodLabel(input.period)}`,
    `已等待：约 ${input.waitedMinutes} 分钟，该 pay run 仍然是 Draft，需要人工处理。`,
  ];
  if (input.payRunId !== undefined) lines.push(`PayRunID：${input.payRunId}`);
  lines.push(...amountLines(input.amounts ?? {}));
  lines.push(
    "",
    `需要你做的事：${MANUAL_ACTION}`,
    "本工具会继续每 5 分钟复核；完成过账后会自动恢复为 XeroPosted 并发送成功邮件。",
    "",
    IRD_CAVEAT,
  );
  return {
    kind: "manual-post-escalated",
    to: input.to,
    subject: `[Xero Payroll] 需要处理：等待 Xero 过账已超过 2 小时`,
    body: lines.join("\n"),
    createdAt: input.now.toISOString(),
  };
}

/** 从 NeedsAttention 恢复到正常复核时的通知（每个周期只发一次）。 */
export function workflowRecoveredMail(input: {
  readonly to: string;
  readonly period: PayPeriod;
  readonly payRunId?: string;
  readonly message: string;
  readonly now: Date;
}): MailMessage {
  const lines = [
    `恢复时间：${formatZoned(input.now, AUCKLAND)}`,
    `工资周期：${periodLabel(input.period)}`,
    `恢复说明：${input.message}`,
  ];
  if (input.payRunId !== undefined) lines.push(`PayRunID：${input.payRunId}`);
  lines.push("", IRD_CAVEAT);
  return {
    kind: "workflow-recovered",
    to: input.to,
    subject: `[Xero Payroll] 已恢复：本周工资复核回到正常等待状态`,
    body: lines.join("\n"),
    createdAt: input.now.toISOString(),
  };
}
