import { test } from "node:test";
import assert from "node:assert/strict";
import { createMailer } from "../../src/adapters/factory.ts";
import { SmtpMailer } from "../../src/adapters/smtp-mailer.ts";
import { OutboxMailer } from "../../src/adapters/outbox-mailer.ts";
import { testConfig } from "../helpers.ts";

test("正式配置完整时使用 SMTP，未配置时保留本地出口，mock 不发送邮件", () => {
  const base = testConfig();
  const smtp = { host: "smtp.gmail.com", port: 587, secure: false, user: "sender@example.test", from: "sender@example.test", passwordFilePath: "/run/secrets/smtp-password" };
  assert.ok(createMailer({ ...base, mode: "live", smtp }) instanceof SmtpMailer);
  assert.ok(createMailer({ ...base, mode: "live", smtp: { ...smtp, host: "" } }) instanceof OutboxMailer);
  assert.ok(createMailer({ ...base, mode: "mock", smtp }) instanceof OutboxMailer);
});
