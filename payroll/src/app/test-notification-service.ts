import { join } from "node:path";
import type { AppConfig } from "../config.ts";
import type { Mailer } from "../ports/mailer.ts";
import { JsonFileStore } from "../adapters/json-file-store.ts";
import { DirectoryPeriodLock } from "../adapters/directory-period-lock.ts";
import { SystemClock } from "../adapters/clock.ts";
import { SmtpMailer } from "../adapters/smtp-mailer.ts";
import { NotificationService } from "./notification-service.ts";
import { readPostState } from "./state.ts";
import { IRD_CAVEAT } from "./mail-templates.ts";

export class TestNotificationService {
  readonly #config: AppConfig; readonly #mailer: Mailer;
  constructor(config: AppConfig, mailer: Mailer = new SmtpMailer({ config: config.smtp })) { this.#config = config; this.#mailer = mailer; }
  async queueAndFlush(period: string): Promise<{ eventKey: string; delivered: boolean }> {
    const config = this.#config;
    if (config.mode !== "demo" || !config.oauth.enabled || config.smtp.host !== "sandbox.smtp.mailtrap.io" || !/^[^\s@,;]+@[^\s@,;]+\.invalid$/.test(config.notifyTo) || !config.smtp.user || !config.smtp.passwordFilePath || !config.smtp.from || !/^\d{4}-\d{2}-\d{2}$/.test(period)) throw new Error("SMTP_SANDBOX_NOT_CONFIGURED");
    const root = join(config.storeDir, "setup-notifications");
    const store = new JsonFileStore({ dir: root, role: "setup", writable: ["post"] });
    const clock = new SystemClock();
    return new DirectoryPeriodLock({ rootDir: root, clock, ttlMs: 120_000 }).withLease("test-email", "setup", async guard => {
      const service = new NotificationService({ store, mailer: this.#mailer });
      const eventKey = `smtp-test:${period}`;
      await guard.assertCurrent();
      await service.enqueue(eventKey, { kind: "smtp-test", to: config.notifyTo, subject: "[Demo] Payroll Helper SMTP 测试", body: `Demo 测试邮件；时区 Pacific/Auckland。\n${IRD_CAVEAT}`, createdAt: clock.now().toISOString() });
      await service.flush();
      return { eventKey, delivered: (await readPostState(store)).notifications.find(n => n.eventKey === eventKey)?.deliveredAt !== undefined };
    });
  }
}
