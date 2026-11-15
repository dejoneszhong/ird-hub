import { XeroClient } from "xero-node";
import type { AppConfig } from "../config.ts";
import type { PayrollData } from "./discovery-service.ts";
import { TokenStore } from "./token-store.ts";
import { readSecretFile } from "../security/secret-file.ts";

export async function fetchPayrollOptions(config: AppConfig, tenantId: string): Promise<PayrollData> {
  const store = new TokenStore(config.xero.tokenFilePath);
  return store.withLock(async () => {
    try {
      const client = new XeroClient({ clientId: config.xero.clientId, clientSecret: await readSecretFile(config.xero.clientSecretFilePath), scopes: [...config.oauth.scopes], httpTimeout: 15_000 });
      const tokens = await store.read(); client.setTokenSet(tokens);
      if (tokens.expires_at! <= Date.now() / 1000 + 120) { await client.initialize(); await store.write(await client.refreshToken()); }
      async function pages(fetchPage: (page: number) => Promise<unknown[]>): Promise<Record<string, unknown>[]> {
        const all: Record<string, unknown>[] = [];
        for (let page = 1; page <= 20; page++) {
          const values = await fetchPage(page); all.push(...values as Record<string, unknown>[]);
          if (values.length < 100) return all;
        }
        throw new Error("DISCOVERY_TOO_MANY_RESULTS");
      }
      const calendars = await pages(async page => (await client.payrollNZApi.getPayRunCalendars(tenantId, page)).body.payRunCalendars ?? []);
      const employees = await pages(async page => (await client.payrollNZApi.getEmployees(tenantId, undefined, page)).body.employees ?? []);
      const earnings = await pages(async page => (await client.payrollNZApi.getEarningsRates(tenantId, page)).body.earningsRates ?? []);
      return { calendars, employees, earnings };
    } catch { throw new Error("DEMO_DISCOVERY_FAILED"); }
  });
}
