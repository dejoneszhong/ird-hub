import { readSecretFile } from "../security/secret-file.ts";
import nodemailer from "nodemailer";
import type { SmtpConfig } from "../config.ts";
import type { Mailer, MailMessage } from "../ports/mailer.ts";

interface Transport { sendMail(mail: Record<string, unknown>): Promise<unknown>; }
type TransportFactory = (options: { host: string; port: number; secure: boolean; requireTLS: boolean; tls: { rejectUnauthorized: boolean }; connectionTimeout: number; greetingTimeout: number; socketTimeout: number; auth: { user: string; pass: string } }) => Transport;

export const readSmtpPassword = (path: string) => readSecretFile(path, "SMTP_PASSWORD");

export class SmtpMailer implements Mailer {
  readonly #config: SmtpConfig; readonly #factory: TransportFactory;
  constructor(options: { readonly config: SmtpConfig; readonly transportFactory?: TransportFactory }) { this.#config = options.config; this.#factory = options.transportFactory ?? ((value) => nodemailer.createTransport(value) as Transport); }
  async send(message: MailMessage): Promise<void> {
    const pass = await readSmtpPassword(this.#config.passwordFilePath);
    try {
      const transport = this.#factory({ host: this.#config.host, port: this.#config.port, secure: this.#config.secure, requireTLS: true, tls: { rejectUnauthorized: true }, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 15_000, auth: { user: this.#config.user, pass } });
      const result = await transport.sendMail({ from: this.#config.from, to: message.to, subject: message.subject, text: message.body, messageId: message.messageId }) as { accepted?: unknown[]; rejected?: unknown[] };
      if (result.rejected?.length || result.accepted?.length === 0) throw new Error();
    } catch { throw new Error("SMTP_DELIVERY_FAILED"); }
  }
}
