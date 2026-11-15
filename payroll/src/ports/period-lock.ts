export interface LeaseGuard {
  assertCurrent(): Promise<void>;
  release(): Promise<void>;
}

export interface PeriodLock {
  acquire(periodKey: string, owner: string): Promise<LeaseGuard>;
  withLease<T>(periodKey: string, owner: string, action: (guard: LeaseGuard) => Promise<T>): Promise<T>;
}

export class LeaseBusyError extends Error {
  constructor(message: string) { super(message); this.name = "LeaseBusyError"; }
}

export class LeaseLostError extends Error {
  constructor(message: string) { super(message); this.name = "LeaseLostError"; }
}
