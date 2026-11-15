/** 停机并通知的原因。每个原因都会映射到一封明确的失败/提醒邮件。 */
export type StopReason =
  | "DRAFT_MISSING"
  | "DRAFT_AMBIGUOUS"
  | "PERIOD_MISMATCH"
  | "PAY_RUN_ALREADY_POSTED"
  | "EMPLOYEE_MISMATCH"
  | "LOCAL_STATE_MISMATCH"
  | "POST_NOT_CONFIRMED"
  | "POSTING_REQUIRES_MANUAL_XERO"
  | "POSTING_LOCKED"
  | "BONUS_NET_DELTA_NEGATIVE"
  | "BONUS_BASELINE_MISSING";

/**
 * 设计里所有「停止并通知」的路径都抛出这个错误。
 * 调用方必须把它当成「不许猜、不许重试」的终态信号，而不是可忽略的异常。
 */
export class PayrollStopError extends Error {
  readonly reason: StopReason;
  readonly details: Readonly<Record<string, unknown>>;

  constructor(reason: StopReason, message: string, details: Readonly<Record<string, unknown>> = {}) {
    super(message);
    this.name = "PayrollStopError";
    this.reason = reason;
    this.details = details;
  }
}

/** 网络/超时类错误。允许先向 Xero 查询真实状态，再决定是否重试。 */
export class XeroTransportError extends Error {
  constructor(message: string, options: { cause?: unknown } = {}) {
    super(message, options);
    this.name = "XeroTransportError";
  }
}

/** Xero 明确拒绝的请求（如对已 Posted 的 pay run 写入）。不属于可重试的网络故障。 */
export class XeroApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "XeroApiError";
    this.status = status;
  }
}

export class InvalidAmountError extends Error {
  readonly input: string;

  constructor(input: string, message: string) {
    super(message);
    this.name = "InvalidAmountError";
    this.input = input;
  }
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

/**
 * Xero 公开 API 不提供该能力。
 * Payroll NZ API 的 PayRuns 端点只有 GET / GET by ID / POST(新建 Draft)，
 * 没有任何把 pay run 置为 Posted 的端点，过账只能在 Xero 界面里人工完成。
 */
export class XeroUnsupportedByApiError extends Error {
  readonly operation: string;

  constructor(operation: string, message: string) {
    super(message);
    this.name = "XeroUnsupportedByApiError";
    this.operation = operation;
  }
}
