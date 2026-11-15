import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../../src/config.ts";
import { XeroOAuthClient } from "../../src/oauth/xero-oauth-client.ts";

test("OAuth client binds state and callback, requests minimal scopes, sanitizes SDK errors", async () => {
  const config = loadConfig({ XERO_MODE: "demo", OAUTH_SETUP_ENABLED: "true", XERO_CLIENT_ID: "new-app" });
  let seen: any; let callback = ""; let fullOrgDetails: boolean | undefined;
  const tokens = { access_token: "access", refresh_token: "refresh", expires_at: 1999999999, token_type: "Bearer", scope: config.oauth.scopes.join(" ") };
  const client = new XeroOAuthClient(config, async () => "client-secret", options => {
    seen = options;
    return { buildConsentUrl: async () => "https://login.xero.com/?state=" + options.state,
      apiCallback: async (url: string) => { callback = url; return tokens; },
      updateTenants: async (value?: boolean) => { fullOrgDetails = value; return [{ tenantId: "id", tenantName: "Demo Company (NZ)", secret: "hidden" }]; } };
  });
  assert.match(await client.authorizationUrl("test-state"), /test-state/);
  assert.equal(seen.redirectUris[0], "https://docker.tail24acbd.ts.net:8445/oauth/callback");
  assert.ok(seen.scopes.includes("payroll.settings.read"));
  const url = config.oauth.redirectUri + "?code=one&state=test-state";
  assert.deepEqual((await client.exchange(url, "test-state")).connections, [{ tenantId: "id", tenantName: "Demo Company (NZ)" }]);
  assert.equal(fullOrgDetails, false, "payroll-only OAuth must not call accounting organisations API");
  assert.equal(callback, url);
  await assert.rejects(client.exchange("https://evil.test/?code=x", "s"));
  const failed = new XeroOAuthClient(config, async () => "client-secret", () => ({ buildConsentUrl: async () => { throw new Error("client-secret access code=secret"); }, apiCallback: async () => tokens, updateTenants: async () => [] }));
  await assert.rejects(failed.authorizationUrl("s"), e => e instanceof Error && e.message === "OAUTH_AUTHORIZATION_FAILED");
});
