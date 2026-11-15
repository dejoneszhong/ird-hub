import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

export class OAuthStateStore {
  readonly #dir: string;
  constructor(root: string) { this.#dir = join(root, "oauth-state"); }
  async issue(sessionHash: string, now: Date): Promise<{ state: string; expiresAt: string }> {
    await mkdir(this.#dir, { recursive: true, mode: 0o700 });
    const state = randomBytes(32).toString("base64url");
    const expiresAt = new Date(now.getTime() + 600_000).toISOString();
    await writeFile(this.#path(state), JSON.stringify({ sessionHash, issuedAt: now.toISOString(), expiresAt }), { mode: 0o600, flag: "wx" });
    return { state, expiresAt };
  }
  async consume(state: string, sessionHash: string, now: Date): Promise<void> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(state)) throw new Error("OAUTH_STATE_INVALID");
    const consumed = join(this.#dir, `consumed-${randomUUID()}`);
    try {
      // A unique rename target gives exactly one consumer ownership, including invalid callbacks.
      await rename(this.#path(state), consumed);
      const record = JSON.parse(await readFile(consumed, "utf8"));
      if (record.sessionHash !== sessionHash || !(Date.parse(record.issuedAt) <= now.getTime()) || !(Date.parse(record.expiresAt) > now.getTime())) throw new Error();
    } catch { throw new Error("OAUTH_STATE_INVALID"); }
    finally { await unlink(consumed).catch(() => undefined); }
  }
  #path(state: string): string { return join(this.#dir, createHash("sha256").update(state).digest("hex") + ".json"); }
}
