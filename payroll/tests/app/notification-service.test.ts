import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryStore } from "../../src/adapters/memory-store.ts";
import { NotificationService } from "../../src/app/notification-service.ts";
import type { Mailer, MailMessage } from "../../src/ports/mailer.ts";
import type { PostState } from "../../src/app/state.ts";

class RecordingMailer implements Mailer {
  sent: MailMessage[] = [];
  attemptedMessageIds: Array<string | undefined> = [];
  failNext = false;
  async send(message: MailMessage): Promise<void> {
    this.attemptedMessageIds.push(message.messageId);
    if (this.failNext) { this.failNext = false; throw new Error("password=secret connection failed"); }
    this.sent.push(message);
  }
}

const message: MailMessage = {
  kind: "draft-reminder", to: "owner@example.test", subject: "Action required",
  body: "Post the pay run", createdAt: "2026-09-23T10:00:00.000Z",
};

test("notification is persisted before delivery and a normal second flush does not resend", async () => {
  const store = new MemoryStore({ role: "scheduler", writable: ["post"] });
  const mailer = new RecordingMailer();
  const service = new NotificationService({ store, mailer, now: () => new Date("2026-09-23T10:00:00Z") });
  await service.enqueue("2026-09-17:manual-post", message);
  assert.equal(store.peek<PostState>("post")?.notifications[0]?.deliveredAt, undefined);
  await service.flush(); await service.flush();
  assert.equal(mailer.sent.length, 1);
  assert.ok(store.peek<PostState>("post")?.notifications[0]?.deliveredAt);
});

test("failed SMTP remains pending and retry keeps the same Message-ID", async () => {
  const store = new MemoryStore({ role: "scheduler", writable: ["post"] });
  const mailer = new RecordingMailer();
  const service = new NotificationService({ store, mailer, now: () => new Date("2026-09-23T10:00:00Z") });
  mailer.failNext = true;
  await service.enqueue("2026-09-17:manual-post", message);
  await service.flush();
  const pending = store.peek<PostState>("post")?.notifications[0];
  assert.match(pending?.lastError ?? "", /connection failed/);
  assert.doesNotMatch(pending?.lastError ?? "", /secret/);
  await service.flush();
  assert.equal(mailer.attemptedMessageIds[0], mailer.attemptedMessageIds[1]);
});
