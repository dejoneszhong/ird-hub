import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { Connection } from "./xero-oauth-client.ts";

export interface ConfirmedDemoConfig {
  clientId: string; tenantId: string; tenantName: string; payrollCalendarId: string; employeeId: string;
  bonusEarningsType: string; payPeriodAnchorDate: string; confirmedAt: string;
}
export interface SetupState {
  clientId?: string; connections?: Connection[]; tenant?: Connection; confirmed?: ConfirmedDemoConfig;
  setupKeyHash?: string; sessionHash?: string; authorized?: boolean;
}
export class DiscoveryState {
  readonly #root: string;
  constructor(root: string) { this.#root = root; }
  async read(): Promise<SetupState> {
    try {
      const value = JSON.parse(await readFile(join(this.#root, "demo-connection.json"), "utf8"));
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
      return value;
    } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return {}; throw new Error("DEMO_STATE_INVALID"); }
  }
  async write(value: SetupState): Promise<void> {
    await mkdir(this.#root, { recursive: true, mode: 0o700 });
    const target = join(this.#root, "demo-connection.json"); const temporary = `${target}.${randomUUID()}.tmp`;
    try {
      const file = await open(temporary, "wx", 0o600);
      try { await file.writeFile(JSON.stringify(value) + "\n"); await file.sync(); } finally { await file.close(); }
      await rename(temporary, target);
    } finally { await unlink(temporary).catch(() => undefined); }
  }
}
