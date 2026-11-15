import { request } from "node:https";
import type { Mailer, MailMessage } from "../ports/mailer.ts";

// Explicit IPv4 avoids the container's unreachable IPv6 and short dual-stack fallback.
const telegramFetch: typeof fetch = async (url, options) => new Promise<Response>((resolve, reject) => {
  const req = request(String(url), { method: "POST", family: 4, timeout: 15000,
    headers: { "Content-Type": "application/json" } }, (res) => {
    let body = "";
    res.on("data", (chunk) => { body += chunk; if (body.length > 65536) req.destroy(new Error("RESPONSE_TOO_LARGE")); });
    res.on("error", reject);
    res.on("end", () => resolve(new Response(body, { status: res.statusCode ?? 500 })));
  });
  req.on("timeout", () => req.destroy(new Error("TIMEOUT")));
  req.on("error", reject);
  req.end(String(options?.body ?? ""));
});

export class TelegramMailer implements Mailer {
  readonly #token: string;
  readonly #chatId: string;
  readonly #fetch: typeof fetch;
  constructor(config: { readonly token: string; readonly chatId: string }, send: typeof fetch = telegramFetch) {
    this.#token = config.token; this.#chatId = config.chatId; this.#fetch = send;
  }
  async send(message: MailMessage): Promise<void> {
    try {
      const text = `${message.subject}\n\n${message.body}`;
      if ([...text].length > 4096) throw new Error();
      const response = await this.#fetch(`https://api.telegram.org/bot${this.#token}/sendMessage`, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: this.#chatId, text, protect_content: true }),
      });
      const result = await response.json() as { ok?: boolean };
      if (!response.ok || result.ok !== true) throw new Error();
    } catch { throw new Error("TELEGRAM_DELIVERY_FAILED"); }
  }
}
