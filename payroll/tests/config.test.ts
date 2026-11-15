import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config.ts";

const demo = { XERO_MODE: "demo", XERO_CLIENT_ID: "id", XERO_CLIENT_SECRET_FILE: "/secret", XERO_TENANT_ID: "tenant", XERO_BONUS_EARNINGS_TYPE: "bonus", PAY_PERIOD_ANCHOR_DATE: "2026-09-30", SMTP_HOST: "sandbox.smtp.mailtrap.io", SMTP_FROM: "payroll@example.invalid", SMTP_USER: "worker", SMTP_PASSWORD_FILE: "/run/secrets/smtp-password" };

test("demo requires complete SMTP settings", () => {
  for (const key of ["SMTP_HOST", "SMTP_FROM", "SMTP_USER", "SMTP_PASSWORD_FILE"] as const) {
    assert.throws(() => loadConfig({ ...demo, [key]: undefined }), new RegExp(key));
  }
});

test("SMTP port and secure values reject malformed input", () => {
  assert.throws(() => loadConfig({ ...demo, SMTP_PORT: "70000" }), /SMTP_PORT/);
  assert.throws(() => loadConfig({ ...demo, SMTP_SECURE: "sometimes" }), /SMTP_SECURE/);
});

test("OAuth setup boots without payroll or SMTP configuration but remains Demo-only", () => {
  const config = loadConfig({ XERO_MODE: "demo", OAUTH_SETUP_ENABLED: "true", XERO_CLIENT_ID: "new-app" });
  assert.equal(config.oauth.enabled, true);
  assert.equal(config.oauth.redirectUri, "https://docker.tail24acbd.ts.net:8445/oauth/callback");
  assert.equal(config.oauth.clientSecretFilePath, "/run/secrets/xero-client-secret");
  assert.equal(loadConfig({}).oauth.enabled, false);
  assert.throws(() => loadConfig({ OAUTH_SETUP_ENABLED: "true" }), /demo/);
  assert.throws(() => loadConfig({ XERO_MODE: "demo", OAUTH_SETUP_ENABLED: "true", SERVICE_ROLE: "scheduler", XERO_CLIENT_ID: "id" }), /setup|授权/);
});

test("OAuth rejects arbitrary origins and malformed enable flag", () => {
  for (const origin of ["http://docker.tail24acbd.ts.net:8445", "https://evil.test", "https://docker.tail24acbd.ts.net:8445/?x=1"]) {
    assert.throws(() => loadConfig({ XERO_MODE: "demo", OAUTH_SETUP_ENABLED: "true", XERO_CLIENT_ID: "id", OAUTH_EXTERNAL_ORIGIN: origin }), /origin/);
  }
  assert.throws(() => loadConfig({ OAUTH_SETUP_ENABLED: "yes" }), /OAUTH_SETUP_ENABLED/);
});

test("Demo mail cannot be configured for real SMTP delivery", () => {
  assert.throws(() => loadConfig({ ...demo, SMTP_HOST: "smtp.real.test" }), /Sandbox/);
  assert.throws(() => loadConfig({ ...demo, NOTIFY_TO: "real@example.com" }), /Sandbox/);
});

test("readonly 模式只允许 Web 进程，并要求完整的正式 Xero 只读定位配置", () => {
  const readonly = {
    XERO_MODE: "readonly",
    SERVICE_ROLE: "web",
    XERO_CLIENT_ID: "id",
    XERO_CLIENT_SECRET_FILE: "/secret",
    XERO_TOKEN_FILE: "/token",
    XERO_TENANT_ID: "tenant",
    XERO_PAYROLL_CALENDAR_ID: "calendar",
    XERO_EMPLOYEE_ID: "employee",
    XERO_BONUS_EARNINGS_TYPE: "bonus",
  };
  assert.equal(loadConfig(readonly).mode, "readonly");
  assert.throws(() => loadConfig({ ...readonly, SERVICE_ROLE: "scheduler" }), /readonly|只读/);
  assert.throws(() => loadConfig({ ...readonly, OAUTH_SETUP_ENABLED: "true" }), /readonly|只读/);
  for (const key of ["XERO_CLIENT_ID", "XERO_TENANT_ID", "XERO_PAYROLL_CALENDAR_ID", "XERO_EMPLOYEE_ID", "XERO_BONUS_EARNINGS_TYPE"] as const) {
    assert.throws(() => loadConfig({ ...readonly, [key]: undefined }), new RegExp(key));
  }
});

test("live 模式允许 web 与 scheduler，并要求正式工资定位配置", () => {
  const live = {
    XERO_MODE: "live", XERO_CLIENT_ID: "id", XERO_TENANT_ID: "tenant",
    XERO_PAYROLL_CALENDAR_ID: "calendar", XERO_EMPLOYEE_ID: "employee",
    XERO_BONUS_EARNINGS_TYPE: "bonus", PAY_PERIOD_ANCHOR_DATE: "2026-09-30", AUTOMATIC_BANK_TRANSFER: "587.20",
    PAY_PERIOD_START_OFFSET_DAYS: "-2", PAY_PERIOD_END_OFFSET_DAYS: "4",
  };
  assert.equal(loadConfig({ ...live, SERVICE_ROLE: "web" }).mode, "live");
  assert.equal(loadConfig({ ...live, SERVICE_ROLE: "scheduler" }).mode, "live");
  assert.equal(loadConfig(live).automaticBankTransferCents, 58_720);
  assert.equal(loadConfig(live).payPeriodStartOffsetDays, -2);
  assert.equal(loadConfig(live).payPeriodEndOffsetDays, 4);
  assert.throws(() => loadConfig({ ...live, AUTOMATIC_BANK_TRANSFER: "-587.20" }), /AUTOMATIC_BANK_TRANSFER/);
  for (const key of ["XERO_CLIENT_ID", "XERO_TENANT_ID", "XERO_PAYROLL_CALENDAR_ID", "XERO_EMPLOYEE_ID", "XERO_BONUS_EARNINGS_TYPE", "PAY_PERIOD_ANCHOR_DATE", "AUTOMATIC_BANK_TRANSFER"] as const) {
    assert.throws(() => loadConfig({ ...live, [key]: undefined }), new RegExp(key));
  }
});
