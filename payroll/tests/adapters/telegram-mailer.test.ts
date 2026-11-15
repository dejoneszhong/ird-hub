import { test } from "node:test";
import assert from "node:assert/strict";
import { TelegramMailer } from "../../src/adapters/telegram-mailer.ts";
import { createMailer } from "../../src/adapters/factory.ts";
import { testConfig } from "../helpers.ts";
const config = { token: "123:private", chatId: "456" };
const message = { kind: "unposted-reminder" as const, to: "ignored@example.invalid", subject: "工资提醒", body: "请在 Xero 核对", createdAt: "2026-10-10T00:00:00Z" };
test("Telegram sends plain text to configured chat and validates API acceptance", async () => {
  let called = false;
  const sender = new TelegramMailer(config, (async (url, options) => {
    called = true;
    assert.equal(String(url), "https://api.telegram.org/bot123:private/sendMessage");
    assert.equal(options?.redirect, "error");
    assert.deepEqual(JSON.parse(String(options?.body)), { chat_id: "456", text: "工资提醒\n\n请在 Xero 核对", protect_content: true });
    return new Response('{"ok":true}');
  }) as typeof fetch);
  await sender.send(message); assert.ok(called);
});
test("Telegram failures never expose credentials and do not mark delivery successful", async () => {
  for (const send of [async () => new Response('{"ok":false}'), async () => new Response('{}', {status: 500}), async () => { throw new Error("https://api.telegram.org/bot123:private"); }]) {
    await assert.rejects(new TelegramMailer(config, send as typeof fetch).send(message), {message: "TELEGRAM_DELIVERY_FAILED"});
  }
});
test("Telegram selection takes precedence over fully configured SMTP and fails closed", () => {
  const base = { ...testConfig(), mode: "live" as const, notificationChannel: "telegram" as const, telegram: config, smtp: { host: "smtp.test", user: "u", from: "f", passwordFilePath: "secret", port: 587, secure: false } };
  assert.ok(createMailer(base) instanceof TelegramMailer);
  assert.throws(() => createMailer({...base, telegram: {token: "", chatId: ""}}), /TELEGRAM_NOT_CONFIGURED/);
});
