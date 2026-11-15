import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DiscoveryService } from "../../src/oauth/discovery-service.ts";
import { DiscoveryState } from "../../src/oauth/discovery-state.ts";

test("discovery requires explicit Demo and unique safe payroll choices, persists no employee secrets", async () => {
  const dir = await mkdtemp(join(tmpdir(), "discovery-"));
  const connections = [{ tenantId: "demo", tenantName: "Demo Company (NZ)" }, { tenantId: "live", tenantName: "Real Company" }];
  const calendar = { payrollCalendarID: "cal", name: "Weekly", calendarType: "Weekly", periodStartDate: "2026-09-24", periodEndDate: "2026-09-30", paymentDate: "2026-09-30" };
  let employees = [{ employeeID: "emp", firstName: "Demo", lastName: "Person", payrollCalendarID: "cal", taxNumber: "NEVER-EXPOSE" }];
  let earnings = [{ earningsRateID: "bonus", name: "Bonus", earningsType: "Bonus", rateType: "FixedAmount", currentRecord: true }];
  const service = new DiscoveryService(new DiscoveryState(dir), async () => ({ calendars: [calendar], employees, earnings }));
  try {
    await service.recordConnections(connections, "client");
    assert.equal((await service.state.read()).tenant, undefined);
    await assert.rejects(service.confirmDemoTenant("live", true));
    await assert.rejects(service.confirmDemoTenant("demo", false));
    await service.confirmDemoTenant("demo", true);
    const options = await service.discoverPayrollOptions();
    assert.ok(!JSON.stringify(options).includes("NEVER-EXPOSE"));
    const input = { calendarId: "cal", employeeId: "emp", earningsId: "bonus", confirmTaxable: true };
    await assert.rejects(service.saveConfirmedDemoConfig({ ...input, confirmTaxable: false }));
    employees = [...employees, { ...employees[0]!, employeeID: "emp2" }];
    await assert.rejects(service.saveConfirmedDemoConfig(input));
    employees = [employees[0]!]; earnings[0]!.earningsType = "RegularEarnings";
    await assert.rejects(service.saveConfirmedDemoConfig(input));
    earnings[0]!.earningsType = "Bonus"; calendar.calendarType = "Monthly";
    await assert.rejects(service.saveConfirmedDemoConfig(input));
    calendar.calendarType = "Weekly";
    const saved = await service.saveConfirmedDemoConfig(input);
    assert.equal(saved.payPeriodAnchorDate, "2026-09-30");
    assert.equal(saved.employeeId, "emp");
    const raw = await readFile(join(dir, "demo-connection.json"), "utf8");
    assert.ok(!raw.includes("NEVER-EXPOSE"));
    assert.equal((await new DiscoveryState(dir).read()).confirmed?.tenantId, "demo");
  } finally { await rm(dir, { recursive: true, force: true }); }
});
