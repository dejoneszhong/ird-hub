import { test } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TokenStore } from "../../src/oauth/token-store.ts";
import { readSecretFile } from "../../src/security/secret-file.ts";

const tokens = { access_token: "access", refresh_token: "refresh", expires_at: 1999999999, token_type: "Bearer", scope: "offline_access" };
test("first authorization may acquire token lock before its first write", async () => {
  const dir = await mkdtemp(join(tmpdir(), "token-lock-"));
  try {
    const store = new TokenStore(join(dir, "secrets", "token.json"));
    await store.withLock(() => store.write(tokens));
    assert.equal((await store.read()).refresh_token, "refresh");
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test("independent web and scheduler token stores serialize refresh ownership", async () => {
  const dir = await mkdtemp(join(tmpdir(), "token-concurrency-")); const path = join(dir, "secrets", "token.json");
  const order: string[] = [];
  try {
    const first = new TokenStore(path); const second = new TokenStore(path);
    await Promise.all([
      first.withLock(async () => { order.push("web-start"); await new Promise(resolve => setTimeout(resolve, 60)); order.push("web-end"); }),
      new Promise<void>((resolve, reject) => setTimeout(() => { void second.withLock(async () => { order.push("scheduler"); }).then(resolve, reject); }, 10)),
    ]);
    assert.deepEqual(order, ["web-start", "web-end", "scheduler"]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test("token store atomically replaces 0600 tokens and strips unrelated metadata", async () => {
  const dir = await mkdtemp(join(tmpdir(), "token-store-")); const path = join(dir, "secrets", "token.json");
  try {
    const store = new TokenStore(path);
    await store.write({ ...tokens, tenant: "private-org" } as typeof tokens);
    assert.deepEqual(await store.read(), tokens);
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    assert.equal((await stat(join(dir, "secrets"))).mode & 0o777, 0o700);
    await store.write({ ...tokens, refresh_token: "rotated" });
    assert.equal((await store.read()).refresh_token, "rotated");
    await assert.rejects(store.write({ ...tokens, expires_at: NaN }));
    assert.equal((await store.read()).refresh_token, "rotated");
    assert.deepEqual(await readdir(join(dir, "secrets")), ["token.json"]);
    await chmod(path, 0o644);
    await assert.rejects(store.read(), /0600/);
    await assert.rejects(store.write(tokens), /0600/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test("secret reader rejects symlinks, directories, empty content and unsafe modes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "secret-file-")); const file = join(dir, "secret");
  try {
    await writeFile(file, "secret-value\n", { mode: 0o600 });
    assert.equal(await readSecretFile(file), "secret-value");
    const link = join(dir, "link"); await symlink(file, link);
    for (const path of [link, dir]) await assert.rejects(readSecretFile(path), /0600/);
    await writeFile(file, "\n"); await assert.rejects(readSecretFile(file));
    await writeFile(file, "secret-value"); await chmod(file, 0o644);
    await assert.rejects(readSecretFile(file), e => e instanceof Error && !e.message.includes("secret-value"));
    assert.equal(await readFile(file, "utf8"), "secret-value");
  } finally { await rm(dir, { recursive: true, force: true }); }
});
