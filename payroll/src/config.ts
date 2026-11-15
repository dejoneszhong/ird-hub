import { ConfigError } from "./domain/errors.ts";
import { parseMoney } from "./domain/money.ts";

export type ServiceRole = "web" | "scheduler";
/**
 * mock：离线夹具，默认。
 * demo：Xero Demo Company 真实 API（Phase 3 端到端验证用）。
 * live：用户明确批准的正式 Draft 工作流；仍不提供自动 Post。
 */
export type XeroMode = "mock" | "demo" | "readonly" | "live";
export interface SmtpConfig { readonly host: string; readonly port: number; readonly secure: boolean; readonly user: string; readonly passwordFilePath: string; readonly from: string; }

export interface AppConfig {
  readonly oauth: { readonly enabled: boolean; readonly externalOrigin: string; readonly redirectUri: string; readonly setupTokenFilePath: string; readonly clientSecretFilePath: string; readonly scopes: readonly string[] };
  readonly mode: XeroMode;
  readonly serviceRole: ServiceRole;
  readonly storeDir: string;
  readonly timezone: "Pacific/Auckland";
  readonly port: number;
  readonly payrollCalendarId: string;
  readonly employeeId: string;
  /** Bonus 对应的应税 earnings 项目名称或 ID。 */
  readonly bonusEarningsType: string;
  /** 某个已知付款日；周周期按 7 天对齐到这一天。需用户确认后替换。 */
  readonly payPeriodAnchorDate: string;
  readonly payPeriodStartOffsetDays: number;
  readonly payPeriodEndOffsetDays: number;
  readonly automaticBankTransferCents: number;
  readonly notifyTo: string;
  /** 仅 demo 模式使用；真实凭证只从环境或 Docker secret 注入，不写入仓库。 */
  readonly xero: {
    readonly clientId: string;
    readonly clientSecretFilePath: string;
    readonly tenantId: string;
    readonly tokenFilePath: string;
  };
  readonly notificationChannel?: "smtp" | "telegram";
  readonly telegram?: { readonly token: string; readonly chatId: string };
  readonly smtp: SmtpConfig;
  /** 尚未配置真实凭证（仅影响提示，不影响 mock 运行）。 */
  readonly missingIntegrationConfig: readonly string[];
}

/** mock 模式下的占位值，绝不能出现在生产环境。 */
const MOCK_DEFAULTS = {
  payrollCalendarId: "MOCK-PAYROLL-CALENDAR",
  employeeId: "MOCK-EMPLOYEE",
  bonusEarningsType: "MOCK-BONUS-EXTRA-PAY",
  // 占位锚点：用户确认真实 payroll calendar 后必须替换。
  payPeriodAnchorDate: "2026-09-30",
  notifyTo: "mock-recipient@example.invalid",
} as const;

function readEnv(env: Record<string, string | undefined>, key: string): string | undefined {
  const raw = env[key];
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

export function loadConfig(env: Record<string, string | undefined>): AppConfig {
  const rawMode = readEnv(env, "XERO_MODE") ?? "mock";
  if (rawMode === "production") throw new ConfigError("请使用明确的 XERO_MODE=live 启用正式写入模式");
  if (rawMode !== "mock" && rawMode !== "demo" && rawMode !== "readonly" && rawMode !== "live") {
    throw new ConfigError(`XERO_MODE 只能是 mock、demo、readonly 或 live，收到 ${JSON.stringify(rawMode)}`);
  }
  const mode: XeroMode = rawMode;
  const setupFlag = readEnv(env, "OAUTH_SETUP_ENABLED") ?? "false";
  if (!["true", "false"].includes(setupFlag)) throw new ConfigError("OAUTH_SETUP_ENABLED 必须是 true 或 false");
  const externalOrigin = readEnv(env, "OAUTH_EXTERNAL_ORIGIN") ?? "https://docker.tail24acbd.ts.net:8445";
  if (externalOrigin !== "https://docker.tail24acbd.ts.net:8445") throw new ConfigError("OAuth origin 必须是已登记的 tailnet HTTPS 地址");
  const oauth = {
    enabled: setupFlag === "true", externalOrigin, redirectUri: `${externalOrigin}/oauth/callback`,
    setupTokenFilePath: readEnv(env, "OAUTH_SETUP_TOKEN_FILE") ?? "/run/secrets/oauth-setup-token",
    clientSecretFilePath: readEnv(env, "XERO_CLIENT_SECRET_FILE") ?? "/run/secrets/xero-client-secret",
    scopes: ["openid", "profile", "email", "offline_access", "payroll.employees.read", "payroll.payruns", "payroll.payslip", "payroll.settings.read"],
  };
  if (oauth.enabled && mode !== "demo") throw new ConfigError("OAuth setup 仅支持 demo；readonly 只读模式禁止 setup");

  const rawRole = readEnv(env, "SERVICE_ROLE") ?? "web";
  if (oauth.enabled && rawRole === "scheduler") throw new ConfigError("授权 setup 期间禁止 scheduler 启动");
  if (rawRole !== "web" && rawRole !== "scheduler") {
    throw new ConfigError(`SERVICE_ROLE 只能是 web 或 scheduler，收到 ${JSON.stringify(rawRole)}`);
  }
  if (mode === "readonly" && rawRole !== "web") throw new ConfigError("readonly 只读模式只允许 web 进程，禁止 scheduler");

  const rawPort = readEnv(env, "PORT") ?? "8080";
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ConfigError(`PORT 不是有效端口：${JSON.stringify(rawPort)}`);
  }

  const timezone = readEnv(env, "APP_TIMEZONE") ?? "Pacific/Auckland";
  if (timezone !== "Pacific/Auckland") {
    throw new ConfigError(`时区固定为 Pacific/Auckland，收到 ${JSON.stringify(timezone)}`);
  }

  const payrollCalendarId = readEnv(env, "XERO_PAYROLL_CALENDAR_ID") ?? MOCK_DEFAULTS.payrollCalendarId;
  const employeeId = readEnv(env, "XERO_EMPLOYEE_ID") ?? MOCK_DEFAULTS.employeeId;
  const bonusEarningsType = readEnv(env, "XERO_BONUS_EARNINGS_TYPE") ?? MOCK_DEFAULTS.bonusEarningsType;
  const payPeriodAnchorDate = readEnv(env, "PAY_PERIOD_ANCHOR_DATE") ?? MOCK_DEFAULTS.payPeriodAnchorDate;
  const payPeriodStartOffsetRaw = readEnv(env, "PAY_PERIOD_START_OFFSET_DAYS") ?? "-6";
  const payPeriodEndOffsetRaw = readEnv(env, "PAY_PERIOD_END_OFFSET_DAYS") ?? "0";
  const payPeriodStartOffsetDays = Number(payPeriodStartOffsetRaw);
  const payPeriodEndOffsetDays = Number(payPeriodEndOffsetRaw);
  if (!Number.isInteger(payPeriodStartOffsetDays) || !Number.isInteger(payPeriodEndOffsetDays) || payPeriodStartOffsetDays > payPeriodEndOffsetDays) {
    throw new ConfigError("工资周期相对付款日的起止偏移必须是有效整数且开始不晚于结束");
  }
  const notifyTo = readEnv(env, "NOTIFY_TO") ?? MOCK_DEFAULTS.notifyTo;
  const automaticBankTransferRaw = readEnv(env, "AUTOMATIC_BANK_TRANSFER") ?? (mode === "mock" || mode === "demo" ? "2000.00" : "");
  let automaticBankTransferCents = 0;
  if (automaticBankTransferRaw !== "") {
    try { automaticBankTransferCents = parseMoney(automaticBankTransferRaw).cents; }
    catch { throw new ConfigError(`AUTOMATIC_BANK_TRANSFER 不是有效金额：${JSON.stringify(automaticBankTransferRaw)}`); }
    if (automaticBankTransferCents < 0) throw new ConfigError("AUTOMATIC_BANK_TRANSFER 不得为负数");
  }
  const notificationChannel = readEnv(env, "NOTIFICATION_CHANNEL") ?? "smtp";
  if (notificationChannel !== "smtp" && notificationChannel !== "telegram") throw new ConfigError("NOTIFICATION_CHANNEL 无效");
  const telegram = { token: readEnv(env, "TELEGRAM_BOT_TOKEN") ?? "", chatId: readEnv(env, "TELEGRAM_CHAT_ID") ?? "" };
  if (mode === "live" && notificationChannel === "telegram" && (!/^\d+:[A-Za-z0-9_-]+$/.test(telegram.token) || !/^-?\d+$/.test(telegram.chatId))) throw new ConfigError("TELEGRAM_NOT_CONFIGURED");
  const rawSmtpPort = readEnv(env, "SMTP_PORT") ?? "587";
  const smtpPort = Number(rawSmtpPort);
  if (!Number.isInteger(smtpPort) || smtpPort < 1 || smtpPort > 65535) throw new ConfigError(`SMTP_PORT 不是有效端口：${JSON.stringify(rawSmtpPort)}`);
  const rawSmtpSecure = readEnv(env, "SMTP_SECURE") ?? "false";
  if (rawSmtpSecure !== "true" && rawSmtpSecure !== "false") throw new ConfigError(`SMTP_SECURE 只能是 true 或 false，收到 ${JSON.stringify(rawSmtpSecure)}`);
  const smtp = { host: readEnv(env, "SMTP_HOST") ?? "", port: smtpPort, secure: rawSmtpSecure === "true", user: readEnv(env, "SMTP_USER") ?? "", passwordFilePath: readEnv(env, "SMTP_PASSWORD_FILE") ?? "", from: readEnv(env, "SMTP_FROM") ?? "" };
  if (mode === "demo" && ((smtp.host && smtp.host !== "sandbox.smtp.mailtrap.io") || !/^[^\s@,;]+@[^\s@,;]+\.invalid$/.test(notifyTo))) throw new ConfigError("Demo 邮件仅允许 Mailtrap Sandbox 与 .invalid 测试收件人");

  if (!/^\d{4}-\d{2}-\d{2}$/.test(payPeriodAnchorDate)) {
    throw new ConfigError(
      `PAY_PERIOD_ANCHOR_DATE 必须是 YYYY-MM-DD，收到 ${JSON.stringify(payPeriodAnchorDate)}`,
    );
  }

  const missingIntegrationConfig = [
    "XERO_CLIENT_ID",
    "XERO_CLIENT_SECRET_FILE",
    "XERO_TENANT_ID",
    "SMTP_HOST",
  ].filter((key) => readEnv(env, key) === undefined);

  const xero = {
    clientId: readEnv(env, "XERO_CLIENT_ID") ?? "",
    clientSecretFilePath: oauth.clientSecretFilePath,
    tenantId: readEnv(env, "XERO_TENANT_ID") ?? "",
    tokenFilePath: readEnv(env, "XERO_TOKEN_FILE") ?? `${readEnv(env, "STORE_DIR") ?? "./data"}/secrets/xero-payroll-token.json`,
  };

  if (mode === "demo") {
    // demo 模式必须有真实令牌文件，缺任何一项都直接拒绝启动，避免半配置状态下发出请求。
    const required: Array<[string, string]> = [
      ["XERO_CLIENT_ID", xero.clientId],
      ...(!oauth.enabled ? [
      ["XERO_TENANT_ID", xero.tenantId],
      ["XERO_BONUS_EARNINGS_TYPE", readEnv(env, "XERO_BONUS_EARNINGS_TYPE") ?? ""],
      ["PAY_PERIOD_ANCHOR_DATE", readEnv(env, "PAY_PERIOD_ANCHOR_DATE") ?? ""],
      ["SMTP_HOST", smtp.host], ["SMTP_FROM", smtp.from], ["SMTP_USER", smtp.user], ["SMTP_PASSWORD_FILE", smtp.passwordFilePath],
      ] as Array<[string, string]> : []),
    ];
    const missing = required.filter(([, value]) => value === "").map(([key]) => key);
    if (missing.length > 0) {
      throw new ConfigError(`demo 模式缺少必要配置：${missing.join(", ")}`);
    }
  }
  if (mode === "readonly") {
    const required: Array<[string, string]> = [
      ["XERO_CLIENT_ID", xero.clientId],
      ["XERO_TENANT_ID", xero.tenantId],
      ["XERO_PAYROLL_CALENDAR_ID", readEnv(env, "XERO_PAYROLL_CALENDAR_ID") ?? ""],
      ["XERO_EMPLOYEE_ID", readEnv(env, "XERO_EMPLOYEE_ID") ?? ""],
      ["XERO_BONUS_EARNINGS_TYPE", readEnv(env, "XERO_BONUS_EARNINGS_TYPE") ?? ""],
    ];
    const missing = required.filter(([, value]) => value === "").map(([key]) => key);
    if (missing.length > 0) throw new ConfigError(`readonly 模式缺少必要配置：${missing.join(", ")}`);
  }
  if (mode === "live") {
    const required: Array<[string, string]> = [
      ["XERO_CLIENT_ID", xero.clientId], ["XERO_TENANT_ID", xero.tenantId],
      ["XERO_PAYROLL_CALENDAR_ID", readEnv(env, "XERO_PAYROLL_CALENDAR_ID") ?? ""],
      ["XERO_EMPLOYEE_ID", readEnv(env, "XERO_EMPLOYEE_ID") ?? ""],
      ["XERO_BONUS_EARNINGS_TYPE", readEnv(env, "XERO_BONUS_EARNINGS_TYPE") ?? ""],
      ["PAY_PERIOD_ANCHOR_DATE", readEnv(env, "PAY_PERIOD_ANCHOR_DATE") ?? ""],
      ["AUTOMATIC_BANK_TRANSFER", automaticBankTransferRaw],
      ["PAY_PERIOD_START_OFFSET_DAYS", readEnv(env, "PAY_PERIOD_START_OFFSET_DAYS") ?? ""],
      ["PAY_PERIOD_END_OFFSET_DAYS", readEnv(env, "PAY_PERIOD_END_OFFSET_DAYS") ?? ""],
    ];
    const missing = required.filter(([, value]) => value === "").map(([key]) => key);
    if (missing.length > 0) throw new ConfigError(`live 模式缺少必要配置：${missing.join(", ")}`);
  }

  return {
    mode,
    oauth,
    serviceRole: rawRole,
    storeDir: readEnv(env, "STORE_DIR") ?? "./data",
    timezone: "Pacific/Auckland",
    port,
    payrollCalendarId,
    employeeId,
    bonusEarningsType,
    payPeriodAnchorDate,
    payPeriodStartOffsetDays,
    payPeriodEndOffsetDays,
    automaticBankTransferCents,
    notifyTo,
    xero,
    smtp,
    notificationChannel,
    telegram,
    missingIntegrationConfig,
  };
}
