import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, rename, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import type { TokenSetParameters } from "xero-node";
import { readSecretFile } from "../security/secret-file.ts";
import { DirectoryPeriodLock } from "../adapters/directory-period-lock.ts";
import { SystemClock } from "../adapters/clock.ts";

function validated(input: TokenSetParameters): TokenSetParameters {
  if (!input || typeof input.access_token !== "string" || !input.access_token || typeof input.refresh_token !== "string" || !input.refresh_token || !Number.isFinite(input.expires_at) || typeof input.scope !== "string" || input.token_type !== "Bearer") throw new Error("OAUTH_TOKEN_INVALID");
  return { access_token: input.access_token, refresh_token: input.refresh_token, expires_at: input.expires_at, token_type: input.token_type, scope: input.scope };
}
export class TokenStore {
  readonly #path: string;
  constructor(path: string) { this.#path = path; }
  async read(): Promise<TokenSetParameters> {
    const raw = await readSecretFile(this.#path, "TOKEN");
    try { return validated(JSON.parse(raw)); } catch { throw new Error("OAUTH_TOKEN_INVALID"); }
  }
  async write(input: TokenSetParameters): Promise<void> {
    const value = validated(input);
    const dir = dirname(this.#path);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const dirInfo = await lstat(dir);
    if (!dirInfo.isDirectory() || (dirInfo.mode & 0o077) !== 0) throw new Error("OAUTH_TOKEN_DIRECTORY_UNSAFE");
    try { await readSecretFile(this.#path, "TOKEN"); }
    catch (error) {
      try { await lstat(this.#path); } catch (statError) { if ((statError as NodeJS.ErrnoException).code === "ENOENT") { /* first write */ } else throw error; }
      // Existing invalid files must never be silently repaired or replaced.
      if (await lstat(this.#path).then(() => true, e => { if (e.code === "ENOENT") return false; throw e; })) throw error;
    }
    const temporary = `${this.#path}.${randomUUID()}.tmp`;
    try {
      const file = await open(temporary, "wx", 0o600);
      try { await file.writeFile(JSON.stringify(value) + "\n"); await file.sync(); } finally { await file.close(); }
      await rename(temporary, this.#path);
      const directory = await open(dir, "r");
      try { await directory.sync(); } finally { await directory.close(); }
    } finally { await unlink(temporary).catch(() => undefined); }
  }
  async withLock<T>(action: () => Promise<T>): Promise<T> {
    await mkdir(dirname(this.#path), { recursive: true, mode: 0o700 });
    return new DirectoryPeriodLock({ rootDir: dirname(this.#path), clock: new SystemClock(), ttlMs: 120_000, acquireTimeoutMs: 30_000 }).withLease("oauth-token", "xero-client", async guard => {
      await guard.assertCurrent(); return action();
    });
  }
}
