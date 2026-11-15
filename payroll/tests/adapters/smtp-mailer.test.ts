import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile, rm, mkdtemp, symlink, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SmtpMailer } from "../../src/adapters/smtp-mailer.ts";

test("SMTP maps text mail and reads password at send time", async () => {
  const passwordFilePath = "/tmp/xero-payroll-smtp-password-test";
  await writeFile(passwordFilePath, "super-secret\n", { mode: 0o600 });
  let sent: Record<string, unknown> | undefined;
  const transport = { sendMail: async (mail: Record<string, unknown>) => { sent = mail; return {}; } };
  try {
    const mailer = new SmtpMailer({ config: { host: "smtp.test", port: 465, secure: true, user: "worker", passwordFilePath, from: "payroll@example.test" }, transportFactory: (options) => { assert.equal(options.auth.pass, "super-secret"); return transport; } });
    await mailer.send({ messageId: "<stable@test>", kind: "draft-reminder", to: "owner@example.test", subject: "Action", body: "Post now", createdAt: "2026-09-23T10:00:00Z" });
    assert.deepEqual(sent, { from: "payroll@example.test", to: "owner@example.test", subject: "Action", text: "Post now", messageId: "<stable@test>" });
  } finally { await rm(passwordFilePath, { force: true }); }
});

test("SMTP rejects unsafe password files before connecting and requires TLS", async () => {
  const root = await mkdtemp(join(tmpdir(), "smtp-secret-")); const path = join(root, "secret");
  const message = { kind: "draft-reminder" as const, to: "test@example.invalid", subject: "Test", body: "Test", createdAt: new Date().toISOString() };
  let calls = 0;
  const factory = (options: any) => { calls++; assert.equal(options.requireTLS, true); assert.equal(options.tls.rejectUnauthorized, true); return { sendMail: async () => ({ accepted: [message.to], rejected: [] }) }; };
  const send = (file: string) => new SmtpMailer({ config: { host: "sandbox.smtp.mailtrap.io", port: 2525, secure: false, user: "user", passwordFilePath: file, from: "test@example.invalid" }, transportFactory: factory }).send(message);
  try {
    await writeFile(path, "secret", { mode: 0o600 }); await symlink(path, join(root, "link"));
    for (const file of [join(root, "link"), root]) await assert.rejects(send(file));
    await chmod(path, 0o644); await assert.rejects(send(path));
    await chmod(path, 0o600); await writeFile(path, "\n"); await assert.rejects(send(path));
    assert.equal(calls, 0);
    await writeFile(path, "secret"); await send(path); assert.equal(calls, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("SMTP errors cannot persist credentials and rejected recipients are not successful", async () => {
  const root = await mkdtemp(join(tmpdir(), "smtp-errors-")); const path = join(root, "secret"); await writeFile(path, "private-password", { mode: 0o600 });
  const message = { kind: "draft-reminder" as const, to: "test@example.invalid", subject: "Test", body: "Test", createdAt: new Date().toISOString() };
  try {
    for (const sendMail of [async () => { throw new Error("535 private-password AUTH failed"); }, async () => ({ accepted: [], rejected: [message.to] })]) {
      const mailer = new SmtpMailer({ config: { host: "sandbox.smtp.mailtrap.io", port: 2525, secure: false, user: "user", passwordFilePath: path, from: message.to }, transportFactory: () => ({ sendMail }) });
      await assert.rejects(mailer.send(message), e => e instanceof Error && e.message === "SMTP_DELIVERY_FAILED");
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});
