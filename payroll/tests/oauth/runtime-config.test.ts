import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadRuntimeConfig } from "../../src/oauth/runtime-config.ts";
import { DiscoveryState } from "../../src/oauth/discovery-state.ts";

test("runtime Demo requires confirmed state tied to client and rejects environment overrides", async () => {
  const root = await mkdtemp(join(tmpdir(), "runtime-demo-"));
  const env = { XERO_MODE: "demo", XERO_CLIENT_ID: "client", STORE_DIR: root, SMTP_HOST: "sandbox.smtp.mailtrap.io", SMTP_USER: "user", SMTP_FROM: "test@example.invalid", SMTP_PASSWORD_FILE: "/secret" };
  try {
    await assert.rejects(loadRuntimeConfig(env), /DEMO_SETUP_REQUIRED/);
    await new DiscoveryState(root).write({ authorized: true, confirmed: { clientId: "client", tenantId: "demo", tenantName: "Demo Company (NZ)", payrollCalendarId: "cal", employeeId: "emp", bonusEarningsType: "bonus", payPeriodAnchorDate: "2026-09-30", confirmedAt: new Date().toISOString() } });
    assert.equal((await loadRuntimeConfig(env)).employeeId, "emp");
    await assert.rejects(loadRuntimeConfig({ ...env, XERO_TENANT_ID: "live" }), /DEMO_CONFIG_MISMATCH/);
    await assert.rejects(loadRuntimeConfig({ ...env, XERO_MODE: " demo ", XERO_TENANT_ID: "unconfirmed", XERO_PAYROLL_CALENDAR_ID: "other", XERO_EMPLOYEE_ID: "other", XERO_BONUS_EARNINGS_TYPE: "other", PAY_PERIOD_ANCHOR_DATE: "2026-09-30" }), /DEMO_CONFIG_MISMATCH/);
    await assert.rejects(loadRuntimeConfig({ ...env, XERO_CLIENT_ID: "another-client" }), /DEMO_SETUP_REQUIRED/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
