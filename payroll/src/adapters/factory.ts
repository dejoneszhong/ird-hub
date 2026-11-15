import { ConfigError } from "../domain/errors.ts";
import type { AppConfig } from "../config.ts";
import type { Mailer } from "../ports/mailer.ts";
import type { ReadOnlyXeroPayrollPort, XeroPayrollPort } from "../ports/xero.ts";
import { MockXeroPayroll } from "./mock-xero.ts";
import { OutboxMailer } from "./outbox-mailer.ts";
import { XeroSdkPayrollAdapter } from "./xero-sdk.ts";
import { TelegramMailer } from "./telegram-mailer.ts";
import { SmtpMailer } from "./smtp-mailer.ts";
import { join } from "node:path";

/**
 * 当前只有 mock 实现。这里刻意不提供任何 live 分支：
 * 骨架阶段不存在能连上真实 Xero 的代码路径。
 */
export function createXeroPort(config: AppConfig, seedPayRuns: readonly never[] = []): XeroPayrollPort {
  if (config.mode === "demo" || config.mode === "live") {
    return new XeroSdkPayrollAdapter({
      clientId: config.xero.clientId,
      clientSecretFilePath: config.xero.clientSecretFilePath,
      tenantId: config.xero.tenantId,
      tokenFilePath: config.xero.tokenFilePath,
    });
  }
  if (config.mode !== "mock") {
    throw new ConfigError(`未实现的 Xero 模式：${config.mode}`);
  }
  return new MockXeroPayroll({
    payrollCalendarId: config.payrollCalendarId,
    employeeId: config.employeeId,
    bonusEarningsType: config.bonusEarningsType,
    payRuns: seedPayRuns,
  });
}

export function createReadOnlyXeroPort(config: AppConfig): ReadOnlyXeroPayrollPort {
  if (config.mode !== "readonly") throw new ConfigError("只读 Xero 端口仅允许 readonly 模式");
  const adapter = new XeroSdkPayrollAdapter({
    clientId: config.xero.clientId,
    clientSecretFilePath: config.xero.clientSecretFilePath,
    tenantId: config.xero.tenantId,
    tokenFilePath: config.xero.tokenFilePath,
  });
  return {
    listPayRunsForCalendar: (calendarId) => adapter.listPayRunsForCalendar(calendarId),
    getPayRun: (payRunId) => adapter.getPayRun(payRunId),
  };
}

export function createMailer(config: AppConfig): Mailer {
  if (config.mode === "live" && config.notificationChannel === "telegram") {
    if (!config.telegram?.token || !config.telegram.chatId) throw new ConfigError("TELEGRAM_NOT_CONFIGURED");
    return new TelegramMailer(config.telegram);
  }
  if (config.mode === "demo" || (config.mode === "live" && config.smtp.host && config.smtp.user && config.smtp.from && config.smtp.passwordFilePath)) return new SmtpMailer({ config: config.smtp });
  return new OutboxMailer({ path: join(config.storeDir, "mail-outbox.jsonl") });
}
