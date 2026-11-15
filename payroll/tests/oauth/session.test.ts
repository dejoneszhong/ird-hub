import { test } from "node:test";
import assert from "node:assert/strict";
import { createSetupSession, verifySetupCookie } from "../../src/oauth/session.ts";

test("setup cookie hides secret and rejects tampering, expiration and rotated keys", () => {
  const secret = "s".repeat(48); const now = new Date("2026-09-27T00:00:00Z");
  assert.throws(() => createSetupSession("wrong", secret, now));
  const session = createSetupSession(secret, secret, now);
  assert.ok(session.cookie.includes("HttpOnly; Secure; SameSite=Lax; Max-Age=600; Path=/oauth"));
  assert.ok(!session.cookie.includes(secret));
  const cookie = session.cookie.split(";")[0]!;
  assert.equal(verifySetupCookie(cookie, secret, now), session.sessionHash);
  assert.throws(() => verifySetupCookie(cookie + "x", secret, now));
  assert.throws(() => verifySetupCookie(cookie, "new-key".repeat(8), now));
  assert.throws(() => verifySetupCookie(cookie, secret, new Date(now.getTime() + 600_000)));
  assert.throws(() => verifySetupCookie(cookie, secret, new Date(now.getTime() - 1)));
});
