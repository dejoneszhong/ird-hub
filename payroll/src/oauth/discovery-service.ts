import type { Connection } from "./xero-oauth-client.ts";
import { DiscoveryState } from "./discovery-state.ts";
import type { ConfirmedDemoConfig } from "./discovery-state.ts";

export interface PayrollOptions {
  calendars: { id: string; name: string; type: string; paymentDate: string; periodStartDate: string; periodEndDate: string }[];
  employees: { id: string; name: string; calendarId: string; ended: boolean }[];
  earnings: { id: string; name: string; type: string; rateType: string; active: boolean }[];
}
export interface PayrollData { calendars: Record<string, unknown>[]; employees: Record<string, unknown>[]; earnings: Record<string, unknown>[]; }
const text = (value: unknown) => typeof value === "string" ? value : "";
export const isDemoName = (name: string) => /^Demo Company(?: \(NZ\))?$/i.test(name);
export class DiscoveryService {
  readonly state: DiscoveryState; readonly #fetch: (tenantId: string) => Promise<PayrollData>;
  constructor(state: DiscoveryState, fetch: (tenantId: string) => Promise<PayrollData>) { this.state = state; this.#fetch = fetch; }
  async recordConnections(connections: Connection[], clientId: string): Promise<void> {
    await this.state.write({ clientId, connections: connections.map(c => ({ tenantId: c.tenantId, tenantName: c.tenantName })) });
  }
  async confirmDemoTenant(tenantId: string, confirmed: boolean): Promise<void> {
    const state = await this.state.read();
    const candidates = state.connections?.filter(c => c.tenantId === tenantId) ?? [];
    if (!confirmed || candidates.length !== 1 || !isDemoName(candidates[0]!.tenantName)) throw new Error("DEMO_TENANT_CONFIRMATION_REQUIRED");
    await this.state.write({ ...state, tenant: candidates[0], confirmed: undefined });
  }
  async discoverPayrollOptions(): Promise<PayrollOptions> {
    const state = await this.state.read();
    if (!state.tenant || !isDemoName(state.tenant.tenantName)) throw new Error("DEMO_TENANT_CONFIRMATION_REQUIRED");
    const data = await this.#fetch(state.tenant.tenantId);
    return {
      calendars: data.calendars.map(c => ({ id: text(c.payrollCalendarID), name: text(c.name), type: text(c.calendarType), paymentDate: text(c.paymentDate).slice(0, 10), periodStartDate: text(c.periodStartDate).slice(0, 10), periodEndDate: text(c.periodEndDate).slice(0, 10) })),
      employees: data.employees.map(e => ({ id: text(e.employeeID), name: `${text(e.firstName)} ${text(e.lastName)}`, calendarId: text(e.payrollCalendarID), ended: !!e.endDate })),
      earnings: data.earnings.map(e => ({ id: text(e.earningsRateID), name: text(e.name), type: text(e.earningsType), rateType: text(e.rateType), active: e.currentRecord === true })),
    };
  }
  async saveConfirmedDemoConfig(input: { calendarId: string; employeeId: string; earningsId: string; confirmTaxable: boolean }): Promise<ConfirmedDemoConfig> {
    const options = await this.discoverPayrollOptions();
    const calendars = options.calendars.filter(c => c.id === input.calendarId && c.type === "Weekly");
    const employees = options.employees.filter(e => e.calendarId === input.calendarId && !e.ended);
    const earnings = options.earnings.filter(e => e.id === input.earningsId && ["Bonus", "LumpSum"].includes(e.type) && e.rateType === "FixedAmount" && e.active);
    if (!input.confirmTaxable || !input.calendarId || !input.employeeId || !input.earningsId || calendars.length !== 1 || employees.length !== 1 || employees[0]!.id !== input.employeeId || earnings.length !== 1) throw new Error("DEMO_PAYROLL_CHOICES_INVALID");
    const calendar = calendars[0]!;
    const payment = new Date(calendar.paymentDate + "T00:00:00Z");
    // Existing weekly engine treats payment date as period end; refuse incompatible calendars.
    if (!Number.isFinite(payment.getTime()) || payment.getUTCDay() !== 3 || calendar.periodEndDate !== calendar.paymentDate || Date.parse(calendar.periodStartDate) !== payment.getTime() - 6 * 86400000) throw new Error("DEMO_CALENDAR_UNSUPPORTED");
    const state = await this.state.read();
    if (!state.clientId || !state.tenant) throw new Error("DEMO_STATE_INVALID");
    const confirmed = { clientId: state.clientId, tenantId: state.tenant.tenantId, tenantName: state.tenant.tenantName, payrollCalendarId: input.calendarId, employeeId: input.employeeId, bonusEarningsType: input.earningsId, payPeriodAnchorDate: calendar.paymentDate, confirmedAt: new Date().toISOString() };
    await this.state.write({ ...state, confirmed }); return confirmed;
  }
}
