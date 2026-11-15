import { createHash } from "node:crypto";
import type { Mailer, MailMessage } from "../ports/mailer.ts";
import type { Store } from "../ports/store.ts";
import { readPostState } from "./state.ts";

function safeError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.replace(/(password|secret|token)\s*[=:]\s*\S+/gi, "$1=[redacted]").slice(0, 500);
}

export class NotificationService {
  readonly #store: Store;
  readonly #mailer: Mailer;
  readonly #now: () => Date;
  constructor(deps: { readonly store: Store; readonly mailer: Mailer; readonly now?: () => Date }) {
    this.#store = deps.store; this.#mailer = deps.mailer; this.#now = deps.now ?? (() => new Date());
  }

  async enqueue(eventKey: string, message: MailMessage): Promise<void> {
    const state = await readPostState(this.#store);
    if (state.notifications.some((item) => item.eventKey === eventKey)) return;
    const messageId = `<${createHash("sha256").update(eventKey).digest("hex")}@xero-payroll-helper.local>`;
    await this.#store.write("post", {
      ...state, version: state.version + 1,
      notifications: [...state.notifications, { eventKey, message: { ...message, messageId }, attempts: 0, queuedAt: this.#now().toISOString() }],
    });
  }

  async flush(): Promise<void> {
    let state = await readPostState(this.#store);
    for (const pending of state.notifications.filter((item) => item.deliveredAt === undefined)) {
      try {
        await this.#mailer.send(pending.message);
        state = { ...state, version: state.version + 1, notifications: state.notifications.map((item) => item.eventKey === pending.eventKey ? { ...item, attempts: item.attempts + 1, deliveredAt: this.#now().toISOString(), lastError: undefined } : item) };
      } catch (error) {
        state = { ...state, version: state.version + 1, notifications: state.notifications.map((item) => item.eventKey === pending.eventKey ? { ...item, attempts: item.attempts + 1, lastError: safeError(error) } : item) };
      }
      await this.#store.write("post", state);
    }
  }
}
