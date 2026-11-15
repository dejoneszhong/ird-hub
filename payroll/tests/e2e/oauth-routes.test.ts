import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config.ts";
import { createOAuthDependencies, handleOAuthRoute } from "../../src/server/oauth-routes.ts";

test("HTTP OAuth validates setup and callback, persists tokens and refuses silent overwrite", async () => {
  const root = await mkdtemp(join(tmpdir(), "oauth-http-")); const secret = "setup-secret-".repeat(4);
  const secretFile = join(root, "setup-secret"); await writeFile(secretFile, secret, { mode: 0o600 });
  const config = loadConfig({ XERO_MODE: "demo", OAUTH_SETUP_ENABLED: "true", XERO_CLIENT_ID: "demo-client", STORE_DIR: root, OAUTH_SETUP_TOKEN_FILE: secretFile });
  const deps = createOAuthDependencies(config); let exchanged = 0;
  deps.client = {
    authorizationUrl: async state => "https://login.xero.com/?state=" + state,
    exchange: async (url, state) => {
      assert.equal(new URL(url).origin, config.oauth.externalOrigin);
      assert.equal(new URL(url).searchParams.get("state"), state); exchanged++;
      return { tokens: { access_token: "access-private", refresh_token: "refresh-private", token_type: "Bearer", expires_at: 1999999999, scope: config.oauth.scopes.join(" ") }, connections: [{ tenantId: "demo", tenantName: "Demo Company (NZ)" }] };
    },
  };
  const server = createServer((req, res) => { void handleOAuthRoute(req, res, deps).then(handled => { if (!handled) { res.writeHead(404); res.end(); } }); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const post = (path: string, body: Record<string, string>, cookie = "", origin = config.oauth.externalOrigin) => fetch(base + path, { method: "POST", headers: { origin, cookie, host: "evil.test", "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body), redirect: "manual" });
  try {
    assert.equal((await fetch(base + "/oauth/start")).status, 404);
    assert.equal((await post("/oauth/start", { setupToken: "wrong" })).status, 403);
    assert.equal((await post("/oauth/start", { setupToken: secret }, "", "https://evil.test")).status, 403);
    const begin = await post("/oauth/start", { setupToken: secret });
    assert.equal(begin.status, 302);
    const cookie = begin.headers.get("set-cookie")!.split(";")[0]!;
    const state = new URL(begin.headers.get("location")!).searchParams.get("state")!;
    const realTokens = deps.tokens;
    deps.tokens = { withLock: async (action: () => Promise<unknown>) => action(), write: async () => { throw new Error("disk full"); } } as never;
    const failedCallback = await fetch(base + `/oauth/callback?code=private-code&state=${state}`, { headers: { cookie, host: "evil.test" }, redirect: "manual" });
    assert.equal(failedCallback.status, 302); assert.equal(failedCallback.headers.get("location"), "/oauth/error");
    assert.equal((await deps.state.read()).authorized, false, "token persistence failure must not mark OAuth authorized");
    assert.equal(exchanged, 1);
    const replay = await fetch(base + `/oauth/callback?code=private-code&state=${state}`, { headers: { cookie }, redirect: "manual" });
    assert.equal(replay.headers.get("location"), "/oauth/error"); assert.equal(exchanged, 1);
    deps.tokens = realTokens;
    const retryBegin = await post("/oauth/start", { setupToken: secret });
    const retryCookie = retryBegin.headers.get("set-cookie")!.split(";")[0]!;
    const retryState = new URL(retryBegin.headers.get("location")!).searchParams.get("state")!;
    const callback = await fetch(base + `/oauth/callback?code=private-code&state=${retryState}`, { headers: { cookie: retryCookie, host: "evil.test" }, redirect: "manual" });
    assert.equal(callback.status, 302); assert.equal(callback.headers.get("location"), "/oauth/result");
    assert.equal(exchanged, 2);
    assert.equal((await deps.tokens.read()).refresh_token, "refresh-private");
    const result = await fetch(base + "/oauth/result", { headers: { cookie: retryCookie } });
    const html = await result.text(); assert.ok(html.includes("Demo Company (NZ)"));
    for (const value of [secret, "access-private", "refresh-private", "private-code"]) assert.ok(!html.includes(value));
    assert.equal((await post("/oauth/start", { setupToken: secret })).status, 409);
    await fetch(base + `/oauth/callback?code=private-code&state=${retryState}`, { headers: { cookie: retryCookie }, redirect: "manual" });
    assert.equal(exchanged, 2);
    assert.equal((await fetch(base + "/oauth/result")).status, 403);
    let mailCalls = 0;
    deps.testEmail = async () => { mailCalls++; return { eventKey: "smtp-test:2026-09-24", delivered: true }; };
    assert.equal((await post("/oauth/test-email", {}, retryCookie, "https://evil.test")).status, 403);
    assert.equal((await post("/oauth/test-email", {})).status, 403);
    assert.equal((await fetch(base + "/oauth/test-email", { headers: { cookie: retryCookie } })).status, 404);
    const emailed = await post("/oauth/test-email", {}, retryCookie);
    assert.equal(emailed.status, 200); assert.deepEqual(await emailed.json(), { eventKey: "smtp-test:2026-09-24", delivered: true });
    assert.equal(mailCalls, 1);
    const disabled = { ...deps, config: loadConfig({}) };
    deps.config = disabled.config;
    assert.equal((await fetch(base + "/oauth")).status, 404);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); await rm(root, { recursive: true, force: true }); }
});
