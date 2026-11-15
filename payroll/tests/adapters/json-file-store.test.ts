import { test } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JsonFileStore } from "../../src/adapters/json-file-store.ts";
import { ConfigError } from "../../src/domain/errors.ts";
import { StoreWriteNotAllowedError } from "../../src/ports/store.ts";

test("web 角色只能写 draft，scheduler 角色只能写 post", async () => {
  const dir = await mkdtemp(join(tmpdir(), "xph-store-"));
  const web = new JsonFileStore({ dir, role: "web", writable: ["draft"] });
  const scheduler = new JsonFileStore({ dir, role: "scheduler", writable: ["post"] });

  await web.write("draft", { payRunId: "PR-1" });
  await scheduler.write("post", { status: "Xero Posted" });

  await assert.rejects(() => web.write("post", {}), StoreWriteNotAllowedError);
  await assert.rejects(() => scheduler.write("draft", {}), StoreWriteNotAllowedError);

  assert.deepEqual(await scheduler.read("draft"), { payRunId: "PR-1" });
  assert.deepEqual(await web.read("post"), { status: "Xero Posted" });
});

test("未写入的文档返回 undefined，写入后落盘为可读 JSON", async () => {
  const dir = await mkdtemp(join(tmpdir(), "xph-store-"));
  const store = new JsonFileStore({ dir, role: "web", writable: ["draft"] });
  assert.equal(await store.read("draft"), undefined);

  await store.write("draft", { version: 1, snapshots: [] });
  const raw = await readFile(join(dir, "draft.json"), "utf8");
  assert.equal(JSON.parse(raw).version, 1);
});

test("状态目录不可写时启动自检给出可操作的错误", async (context) => {
  if (typeof process.getuid === "function" && process.getuid() === 0) {
    context.skip("以 root 运行时权限检查无意义");
    return;
  }
  const dir = await mkdtemp(join(tmpdir(), "xph-store-"));
  await chmod(dir, 0o500);
  const store = new JsonFileStore({ dir: join(dir, "nested"), role: "web", writable: ["draft"] });

  await assert.rejects(
    () => store.ensureWritable(),
    (error: unknown) =>
      error instanceof ConfigError &&
      error.message.includes("不可写") &&
      error.message.includes("bind mount"),
  );
});
