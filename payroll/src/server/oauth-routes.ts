import { createHash } from "node:crypto";
import { lstat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AppConfig } from "../config.ts";
import { SystemClock } from "../adapters/clock.ts";
import { DirectoryPeriodLock } from "../adapters/directory-period-lock.ts";
import { readSecretFile } from "../security/secret-file.ts";
import { OAuthStateStore } from "../oauth/state-store.ts";
import { createSetupSession, verifySetupCookie } from "../oauth/session.ts";
import { XeroOAuthClient } from "../oauth/xero-oauth-client.ts";
import { TokenStore } from "../oauth/token-store.ts";
import { DiscoveryState } from "../oauth/discovery-state.ts";
import { DiscoveryService } from "../oauth/discovery-service.ts";
import { fetchPayrollOptions } from "../oauth/payroll-discovery-client.ts";
import { renderOAuthPage } from "./oauth-page.ts";

export interface OAuthDependencies {
  config: AppConfig; states: OAuthStateStore; state: DiscoveryState; tokens: TokenStore;
  client: Pick<XeroOAuthClient, "authorizationUrl" | "exchange">; discovery: DiscoveryService;
  lock: DirectoryPeriodLock; now: () => Date;
  testEmail?: () => Promise<{ eventKey: string; delivered: boolean }>;
}
export function createOAuthDependencies(config: AppConfig): OAuthDependencies {
  const state = new DiscoveryState(config.storeDir);
  return { config, state, states: new OAuthStateStore(config.storeDir), tokens: new TokenStore(config.xero.tokenFilePath), client: new XeroOAuthClient(config), discovery: new DiscoveryService(state, tenant => fetchPayrollOptions(config, tenant)), lock: new DirectoryPeriodLock({ rootDir: config.storeDir, clock: new SystemClock(), ttlMs: 120_000 }), now: () => new Date() };
}
export async function handleOAuthRoute(req: IncomingMessage, res: ServerResponse, deps: OAuthDependencies): Promise<boolean> {
  const url = new URL(req.url ?? "/", deps.config.oauth.externalOrigin);
  if (url.pathname !== "/oauth" && !url.pathname.startsWith("/oauth/")) return false;
  res.setHeader("Cache-Control", "no-store"); res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Content-Security-Policy", "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
  res.setHeader("X-Content-Type-Options", "nosniff");
  const send = (status: number, text: string, html = false) => { res.writeHead(status, { "content-type": html ? "text/html; charset=utf-8" : "text/plain; charset=utf-8" }); res.end(text); };
  const redirect = (path: string) => { res.writeHead(302, { location: path }); res.end(); };
  if (!deps.config.oauth.enabled || deps.config.mode !== "demo") { send(404, "not found"); return true; }
  try {
    if (req.method === "GET" && url.pathname === "/oauth") { send(200, renderOAuthPage(deps.config), true); return true; }
    if (req.method === "GET" && url.pathname === "/oauth/error") { send(400, "授权未完成，请重新打开 /oauth。若已取得 token 但保存失败，请更换配置密钥后重新授权。"); return true; }
    const allowedGet = ["/oauth/callback", "/oauth/result", "/oauth/options"];
    const allowedPost = ["/oauth/start", "/oauth/unlock", "/oauth/tenant", "/oauth/confirm", "/oauth/test-email"];
    if (!(req.method === "GET" && allowedGet.includes(url.pathname)) && !(req.method === "POST" && allowedPost.includes(url.pathname))) { send(404, "not found"); return true; }
    if (req.method === "POST" && req.headers.origin !== deps.config.oauth.externalOrigin) { send(403, "OAUTH_ORIGIN_DENIED"); return true; }
    const secret = await readSecretFile(deps.config.oauth.setupTokenFilePath, "SETUP");
    const keyHash = createHash("sha256").update(secret).digest("hex");
    const now = deps.now();
    if (req.method === "POST" && ["/oauth/start", "/oauth/unlock"].includes(url.pathname)) {
      const body = await form(req);
      const session = createSetupSession(body.get("setupToken") ?? "", secret, now);
      await deps.lock.withLease("oauth-setup", "oauth", async () => {
        const current = await deps.state.read();
        if (url.pathname === "/oauth/unlock") {
          if (current.setupKeyHash !== keyHash || current.clientId !== deps.config.xero.clientId) throw new Error("OAUTH_SESSION_INVALID");
          await deps.state.write({ ...current, sessionHash: session.sessionHash });
          res.setHeader("set-cookie", session.cookie); redirect("/oauth/result"); return;
        }
        const tokenExists = await lstat(deps.config.xero.tokenFilePath).then(() => true, e => { if (e.code === "ENOENT") return false; throw e; });
        if (current.setupKeyHash === keyHash && (current.authorized || tokenExists)) { send(409, "OAUTH_ALREADY_AUTHORIZED"); return; }
        if (tokenExists && !current.setupKeyHash) { send(409, "OAUTH_STATE_RECOVERY_REQUIRED"); return; }
        const issued = await deps.states.issue(session.sessionHash, now);
        const consent = await deps.client.authorizationUrl(issued.state);
        await deps.state.write({ clientId: deps.config.xero.clientId, setupKeyHash: keyHash, sessionHash: session.sessionHash, authorized: false });
        res.setHeader("set-cookie", session.cookie); redirect(consent);
      });
      return true;
    }
    let sessionHash = "";
    try { sessionHash = verifySetupCookie(req.headers.cookie ?? "", secret, now); }
    catch { if (url.pathname !== "/oauth/callback") throw new Error("OAUTH_SESSION_INVALID"); }
    if (url.pathname === "/oauth/callback") {
      await deps.lock.withLease("oauth-setup", "oauth", async () => {
        const stateValue = url.searchParams.get("state") ?? "";
        await deps.states.consume(stateValue, sessionHash, now);
        const current = await deps.state.read();
        if (!sessionHash || current.sessionHash !== sessionHash || current.setupKeyHash !== keyHash || current.authorized || !url.searchParams.get("code") || url.searchParams.has("error") || url.searchParams.getAll("state").length !== 1 || url.searchParams.getAll("code").length !== 1) throw new Error("OAUTH_CALLBACK_INVALID");
        const cleanUrl = deps.config.oauth.redirectUri + "?" + new URLSearchParams({ code: url.searchParams.get("code")!, state: stateValue });
        const exchanged = await deps.client.exchange(cleanUrl, stateValue);
        await deps.tokens.withLock(() => deps.tokens.write(exchanged.tokens));
        await deps.state.write({ ...current, authorized: true, connections: exchanged.connections });
        redirect("/oauth/result");
      });
      return true;
    }
    await deps.lock.withLease("oauth-setup", "oauth", async () => {
      const current = await deps.state.read();
      if (current.sessionHash !== sessionHash || current.setupKeyHash !== keyHash || current.clientId !== deps.config.xero.clientId) throw new Error("OAUTH_SESSION_INVALID");
      if (req.method === "GET") {
        const options = url.pathname === "/oauth/options" ? await deps.discovery.discoverPayrollOptions() : undefined;
        send(200, renderOAuthPage(deps.config, current, options), true); return;
      }
      if (url.pathname === "/oauth/test-email") {
        if (!deps.testEmail) { send(409, "SMTP_SANDBOX_NOT_CONFIGURED"); return; }
        const result = await deps.testEmail(); send(result.delivered ? 200 : 503, JSON.stringify(result)); return;
      }
      if (!current.authorized || current.confirmed) { send(409, "DEMO_SETUP_NOT_EDITABLE"); return; }
      const body = await form(req);
      if (url.pathname === "/oauth/tenant") await deps.discovery.confirmDemoTenant(body.get("tenantId") ?? "", body.get("confirmDemo") === "true");
      if (url.pathname === "/oauth/confirm") await deps.discovery.saveConfirmedDemoConfig({ calendarId: body.get("calendarId") ?? "", employeeId: body.get("employeeId") ?? "", earningsId: body.get("earningsId") ?? "", confirmTaxable: body.get("confirmTaxable") === "true" });
      redirect("/oauth/result");
    });
  } catch (error) {
    if (url.pathname === "/oauth/callback") redirect("/oauth/error");
    else {
      const code = error instanceof Error && /^(?:OAUTH|DEMO)_[A-Z_]+$/.test(error.message) ? error.message : "OAUTH_SETUP_FAILED";
      send(["OAUTH_SETUP_DENIED", "OAUTH_SESSION_INVALID"].includes(code) ? 403 : 400, code);
    }
  }
  return true;
}
async function form(req: IncomingMessage): Promise<URLSearchParams> {
  if (!req.headers["content-type"]?.startsWith("application/x-www-form-urlencoded")) throw new Error("OAUTH_FORM_INVALID");
  let body = "";
  for await (const chunk of req) { body += chunk.toString(); if (Buffer.byteLength(body) > 4096) throw new Error("OAUTH_FORM_INVALID"); }
  return new URLSearchParams(body);
}
