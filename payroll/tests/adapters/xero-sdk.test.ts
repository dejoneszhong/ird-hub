import { test } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { XeroSdkPayrollAdapter } from "../../src/adapters/xero-sdk.ts";
import { XeroTransportError } from "../../src/domain/errors.ts";

test("demo token file with group/other permissions is rejected before network access", async () => {
  const dir = await mkdtemp(join(tmpdir(), "xero-token-mode-"));
  const token = join(dir, "token.json");
  try {
    await writeFile(token, "{}\n", { mode: 0o600 });
    await chmod(token, 0o644);
    const adapter = new XeroSdkPayrollAdapter({ clientId: "id", clientSecret: "secret", tenantId: "tenant", tokenFilePath: token });
    await assert.rejects(
      () => adapter.listPayRuns({ payrollCalendarId: "cal", payPeriodStartDate: "2026-09-17", payPeriodEndDate: "2026-09-23" }),
      (error: unknown) => error instanceof XeroTransportError && /0600/.test(error.message),
    );
  } finally { await rm(dir, { recursive: true, force: true }); }
});
