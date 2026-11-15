import { randomUUID } from "node:crypto";
import { LeaseBusyError, LeaseLostError } from "../ports/period-lock.ts";
import type { LeaseGuard, PeriodLock } from "../ports/period-lock.ts";

export class MemoryPeriodLock implements PeriodLock {
  readonly #tokens = new Map<string, string>();
  async acquire(periodKey: string, owner: string): Promise<LeaseGuard> {
    if (this.#tokens.has(periodKey)) throw new LeaseBusyError(`周期 ${periodKey} 的租约正被 ${owner} 以外的操作占用`);
    const token = randomUUID(); this.#tokens.set(periodKey, token);
    return {
      assertCurrent: async () => { if (this.#tokens.get(periodKey) !== token) throw new LeaseLostError("周期租约已丢失"); },
      release: async () => { if (this.#tokens.get(periodKey) === token) this.#tokens.delete(periodKey); },
    };
  }
  async withLease<T>(periodKey: string, owner: string, action: (guard: LeaseGuard) => Promise<T>): Promise<T> {
    const guard = await this.acquire(periodKey, owner);
    try { return await action(guard); } finally { await guard.release(); }
  }
}
