import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { Mailer, MailMessage } from "../ports/mailer.ts";

/** 骨架阶段的邮件出口：先落盘成 JSONL，真实 SMTP 适配器后接上。 */
export class OutboxMailer implements Mailer {
  readonly #messages: MailMessage[] = [];
  readonly #path: string | undefined;

  constructor(options: { readonly path?: string } = {}) {
    this.#path = options.path;
  }

  async send(message: MailMessage): Promise<void> {
    this.#messages.push(message);
    if (this.#path !== undefined) {
      await mkdir(dirname(this.#path), { recursive: true });
      await appendFile(this.#path, `${JSON.stringify(message)}\n`, "utf8");
    }
  }

  sent(): readonly MailMessage[] {
    return [...this.#messages];
  }
}
