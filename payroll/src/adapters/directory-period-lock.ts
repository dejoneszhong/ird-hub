import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Clock } from "../ports/clock.ts";
import { LeaseBusyError, LeaseLostError } from "../ports/period-lock.ts";
import type { LeaseGuard, PeriodLock } from "../ports/period-lock.ts";

interface LeaseMetadata { token: string; owner: string; pid: number; hostname: string; acquiredAt: string; expiresAt: string; }

export class DirectoryPeriodLock implements PeriodLock {
  readonly #rootDir: string; readonly #clock: Clock; readonly #ttlMs: number; readonly #timeoutMs: number;
  constructor(options: { rootDir: string; clock: Clock; ttlMs?: number; acquireTimeoutMs?: number }) {
    this.#rootDir = options.rootDir; this.#clock = options.clock; this.#ttlMs = options.ttlMs ?? 30_000; this.#timeoutMs = options.acquireTimeoutMs ?? 5_000;
  }

  async acquire(periodKey: string, owner: string): Promise<LeaseGuard> {
    const locksDir = join(this.#rootDir, "locks");
    await mkdir(locksDir, { recursive: true });
    const lockDir = join(locksDir, `${safeKey(periodKey)}.lock`);
    const deadline = this.#clock.now().getTime() + this.#timeoutMs;
    for (;;) {
      const token = randomUUID();
      const candidate = `${lockDir}.candidate-${token}`;
      try {
        const acquiredAt = this.#clock.now();
        const metadata: LeaseMetadata = { token, owner, pid: process.pid, hostname: hostname(), acquiredAt: acquiredAt.toISOString(), expiresAt: new Date(acquiredAt.getTime() + this.#ttlMs).toISOString() };
        await mkdir(candidate);
        await writeMetadata(candidate, metadata);
        await rename(candidate, lockDir);
        return this.#guard(lockDir, metadata);
      } catch (error) {
        await rm(candidate, { recursive: true, force: true }).catch(() => undefined);
        if (!isCode(error, "EEXIST") && !isCode(error, "ENOTEMPTY")) throw error;
        const current = await readMetadata(lockDir).catch(() => undefined);
        const malformedStale = current === undefined && await lockDirectoryExpired(lockDir, this.#clock.now().getTime(), this.#ttlMs);
        if ((current !== undefined && Date.parse(current.expiresAt) <= this.#clock.now().getTime()) || malformedStale) {
          const tombstone = `${lockDir}.stale-${randomUUID()}`;
          try { await rename(lockDir, tombstone); await rm(tombstone, { recursive: true, force: true }); continue; }
          catch (takeoverError) { if (isCode(takeoverError, "ENOENT")) continue; throw takeoverError; }
        }
        if (this.#clock.now().getTime() >= deadline) throw new LeaseBusyError(`周期 ${periodKey} 的租约正被占用`);
        await this.#clock.sleep(Math.min(50, Math.max(1, deadline - this.#clock.now().getTime())));
      }
    }
  }

  async withLease<T>(periodKey: string, owner: string, action: (guard: LeaseGuard) => Promise<T>): Promise<T> {
    const guard = await this.acquire(periodKey, owner);
    try { return await action(guard); } finally { await guard.release(); }
  }

  #guard(lockDir: string, initial: LeaseMetadata): LeaseGuard {
    let released = false;
    let metadata = initial;
    const heartbeat = setInterval(() => {
      void (async () => {
        if (released) return;
        const current = await readMetadata(lockDir).catch(() => undefined);
        if (current?.token !== metadata.token) return;
        metadata = { ...metadata, expiresAt: new Date(this.#clock.now().getTime() + this.#ttlMs).toISOString() };
        await writeMetadata(lockDir, metadata).catch(() => undefined);
      })();
    }, Math.max(10, Math.floor(this.#ttlMs / 3)));
    heartbeat.unref();
    return {
      assertCurrent: async () => {
        const current = await readMetadata(lockDir).catch(() => undefined);
        if (current?.token !== metadata.token || Date.parse(current.expiresAt) <= this.#clock.now().getTime()) throw new LeaseLostError("周期租约已丢失或过期");
      },
      release: async () => {
        released = true; clearInterval(heartbeat);
        const current = await readMetadata(lockDir).catch(() => undefined);
        if (current?.token === metadata.token) await rm(lockDir, { recursive: true, force: true });
      },
    };
  }
}

function safeKey(value: string): string { return value.replace(/[^A-Za-z0-9._-]/g, "_"); }
function isCode(error: unknown, code: string): boolean { return typeof error === "object" && error !== null && "code" in error && (error as { code?: string }).code === code; }
async function readMetadata(lockDir: string): Promise<LeaseMetadata> { return JSON.parse(await readFile(join(lockDir, "lease.json"), "utf8")) as LeaseMetadata; }
async function writeMetadata(lockDir: string, value: LeaseMetadata): Promise<void> {
  const temporary = join(lockDir, `lease.${value.token}.tmp`);
  await writeFile(temporary, `${JSON.stringify(value)}\n`, { encoding: "utf8", mode: 0o600 });
  await rename(temporary, join(lockDir, "lease.json"));
}
async function lockDirectoryExpired(lockDir: string, now: number, ttlMs: number): Promise<boolean> {
  try { return (await stat(lockDir)).mtimeMs + ttlMs <= now; }
  catch (error) { if (isCode(error, "ENOENT")) return true; throw error; }
}
