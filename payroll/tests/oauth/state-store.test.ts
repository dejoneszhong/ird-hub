import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OAuthStateStore } from "../../src/oauth/state-store.ts";

test("state persists only digest, binds browser, expires and consumes once concurrently", async () => {
  const dir = await mkdtemp(join(tmpdir(), "oauth-state-"));
  const now = new Date("2026-09-27T00:00:00Z");
  try {
    const store = new OAuthStateStore(dir);
    const first = await store.issue("browser-a", now);
    assert.equal(Buffer.from(first.state, "base64url").length, 32);
    const files = await readdir(join(dir, "oauth-state"));
    assert.equal(files.join().includes(first.state), false);
    assert.equal((await readFile(join(dir, "oauth-state", files[0]!), "utf8")).includes(first.state), false);
    await assert.rejects(store.consume(first.state, "browser-b", now));
    await assert.rejects(store.consume(first.state, "browser-a", now));
    const second = await store.issue("browser-a", now);
    const results = await Promise.allSettled([store.consume(second.state, "browser-a", now), new OAuthStateStore(dir).consume(second.state, "browser-a", now)]);
    assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
    const expired = await store.issue("browser-a", now);
    await assert.rejects(store.consume(expired.state, "browser-a", new Date(now.getTime() + 600_000)));
    const bad = await store.issue("browser-a", now);
    const remaining = await readdir(join(dir, "oauth-state"));
    await writeFile(join(dir, "oauth-state", remaining[0]!), "bad-json");
    await assert.rejects(store.consume(bad.state, "browser-a", now), /OAUTH_STATE_INVALID/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
