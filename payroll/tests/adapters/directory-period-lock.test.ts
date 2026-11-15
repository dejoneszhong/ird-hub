import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FixedClock } from "../../src/adapters/clock.ts";
import { DirectoryPeriodLock } from "../../src/adapters/directory-period-lock.ts";
import { LeaseBusyError, LeaseLostError } from "../../src/ports/period-lock.ts";

const TTL = 60_000;

async function fixture() {
  const rootDir = await mkdtemp(join(tmpdir(), "payroll-period-lock-"));
  const clock = new FixedClock(new Date("2026-09-23T10:00:00Z"));
  const options = { rootDir, clock, ttlMs: TTL, acquireTimeoutMs: 0 };
  return { rootDir, clock, first: new DirectoryPeriodLock(options), second: new DirectoryPeriodLock(options) };
}

test("two processes cannot hold the same live period lease", async () => {
  const f = await fixture();
  try {
    const guard = await f.first.acquire("2026-09-17", "web");
    await assert.rejects(() => f.second.acquire("2026-09-17", "scheduler"), LeaseBusyError);
    await guard.release();
  } finally { await rm(f.rootDir, { recursive: true, force: true }); }
});

test("acquire timeout does not wait forever", async () => {
  const f = await fixture();
  try {
    const guard = await f.first.acquire("2026-09-17", "web");
    await assert.rejects(() => f.second.acquire("2026-09-17", "scheduler"), /租约正被占用/);
    await guard.release();
  } finally { await rm(f.rootDir, { recursive: true, force: true }); }
});

test("expired lease can be taken over", async () => {
  const f = await fixture();
  try {
    await f.first.acquire("2026-09-17", "web");
    f.clock.advance(TTL + 1);
    const replacement = await f.second.acquire("2026-09-17", "scheduler");
    await replacement.assertCurrent();
    await replacement.release();
  } finally { await rm(f.rootDir, { recursive: true, force: true }); }
});

test("old holder cannot commit after stale takeover", async () => {
  const f = await fixture();
  try {
    const firstGuard = await f.first.acquire("2026-09-17", "web");
    f.clock.advance(TTL + 1);
    const secondGuard = await f.second.acquire("2026-09-17", "scheduler");
    await assert.rejects(() => firstGuard.assertCurrent(), LeaseLostError);
    await secondGuard.assertCurrent();
    await firstGuard.release();
    await secondGuard.assertCurrent();
    await secondGuard.release();
  } finally { await rm(f.rootDir, { recursive: true, force: true }); }
});

test("malformed or missing lease metadata is recoverable after the safety TTL", async () => {
  const f = await fixture();
  try {
    const lockDir = join(f.rootDir, "locks", "2026-09-17.lock");
    await mkdir(lockDir, { recursive: true });
    await writeFile(join(lockDir, "lease.json"), "not-json", "utf8");
    const old = new Date(f.clock.now().getTime() - TTL - 1);
    await utimes(lockDir, old, old);
    const guard = await f.first.acquire("2026-09-17", "web");
    await guard.assertCurrent();
    await guard.release();
  } finally { await rm(f.rootDir, { recursive: true, force: true }); }
});
