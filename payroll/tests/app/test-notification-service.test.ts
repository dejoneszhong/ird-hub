import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config.ts";
import { TestNotificationService } from "../../src/app/test-notification-service.ts";
import { JsonFileStore } from "../../src/adapters/json-file-store.ts";
import { readPostState } from "../../src/app/state.ts";
import type { MailMessage } from "../../src/ports/mailer.ts";

test("sandbox test is durable, retryable, deduplicated across concurrent services", async () => {
  const root = await mkdtemp(join(tmpdir(), "smtp-test-service-"));
  const config = loadConfig({ XERO_MODE: "demo", OAUTH_SETUP_ENABLED: "true", XERO_CLIENT_ID: "id", STORE_DIR: root, SMTP_HOST: "sandbox.smtp.mailtrap.io", SMTP_USER: "test", SMTP_FROM: "helper@example.invalid", SMTP_PASSWORD_FILE: "/unused", NOTIFY_TO: "test@example.invalid" });
  const messages: MailMessage[] = []; let fail = true;
  const store = new JsonFileStore({ dir: join(root, "setup-notifications"), role: "scheduler", writable: ["post"] });
  const mailer = { send: async (message: MailMessage) => {
    assert.equal((await readPostState(store)).notifications.length, 1);
    messages.push(message); if (fail) throw new Error("SMTP_DELIVERY_FAILED");
  } };
  try {
    const service = new TestNotificationService(config, mailer);
    assert.equal((await service.queueAndFlush("2026-09-24")).delivered, false);
    const pending = (await readPostState(store)).notifications[0]!;
    assert.equal(pending.attempts, 1); assert.equal(pending.deliveredAt, undefined);
    fail = false;
    const results = await Promise.all([service.queueAndFlush("2026-09-24"), new TestNotificationService(config, mailer).queueAndFlush("2026-09-24")]);
    assert.ok(results.every(r => r.delivered)); assert.equal(messages.length, 2);
    assert.equal(messages[0]!.messageId, messages[1]!.messageId);
    assert.match(messages[0]!.body, /Pacific\/Auckland/); assert.match(messages[0]!.body, /IRD/);
    assert.equal((await readPostState(store)).notifications.length, 1);
    await assert.rejects(new TestNotificationService({ ...config, smtp: { ...config.smtp, host: "smtp.real.test" } }, mailer).queueAndFlush("2026-09-24"));
  } finally { await rm(root, { recursive: true, force: true }); }
});
