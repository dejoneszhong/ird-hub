import { loadConfig } from "../config.ts";
import type { AppConfig } from "../config.ts";
import { DiscoveryState } from "./discovery-state.ts";
import { isDemoName } from "./discovery-service.ts";

export async function loadRuntimeConfig(env: Record<string, string | undefined>): Promise<AppConfig> {
  const mode = env.XERO_MODE?.trim() ?? "mock";
  const setupEnabled = (env.OAUTH_SETUP_ENABLED?.trim() ?? "false") === "true";
  if (mode !== "demo" || setupEnabled) return loadConfig(env);
  const state = await new DiscoveryState(env.STORE_DIR ?? "./data").read();
  const saved = state.confirmed;
  if (!state.authorized || !saved || saved.clientId !== env.XERO_CLIENT_ID || !isDemoName(saved.tenantName)) throw new Error("DEMO_SETUP_REQUIRED");
  const selected: Record<string, string> = { XERO_TENANT_ID: saved.tenantId, XERO_PAYROLL_CALENDAR_ID: saved.payrollCalendarId, XERO_EMPLOYEE_ID: saved.employeeId, XERO_BONUS_EARNINGS_TYPE: saved.bonusEarningsType, PAY_PERIOD_ANCHOR_DATE: saved.payPeriodAnchorDate };
  for (const [key, value] of Object.entries(selected)) {
    if (!value || (env[key]?.trim() && env[key]!.trim() !== value)) throw new Error("DEMO_CONFIG_MISMATCH");
  }
  return loadConfig({ ...env, ...selected });
}
