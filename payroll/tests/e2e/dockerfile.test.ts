import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("生产镜像从 lockfile 安装 runtime dependencies", async () => {
  const dockerfile = await readFile(new URL("../../Dockerfile", import.meta.url), "utf8");
  assert.match(dockerfile, /^COPY package\.json package-lock\.json \.\/$/m);
  assert.match(dockerfile, /^RUN npm ci --omit=dev$/m);
});

test("Compose 允许覆盖本机监听端口且仍只绑定回环地址", async () => {
  const compose = await readFile(new URL("../../compose.yaml", import.meta.url), "utf8");
  assert.match(compose, /127\.0\.0\.1:\$\{WEB_BIND_PORT:-8080\}:8080/);
  assert.doesNotMatch(compose, /funnel/i);
  for (const target of ["xero-client-secret", "oauth-setup-token", "smtp-password"]) {
    assert.match(compose, new RegExp(`target: /run/secrets/${target}`));
  }
  assert.match(compose, /payroll-data:\/app\/data/);
});
