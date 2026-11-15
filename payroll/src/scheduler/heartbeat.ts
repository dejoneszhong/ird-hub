import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { SchedulerAction } from "./plan.ts";
import { formatZoned } from "../time/auckland.ts";

export const HEARTBEAT_FILE = "scheduler-heartbeat.json";
/** 心跳超过这个时长视为 Scheduler 已死（外部监控据此报警）。 */
export const HEARTBEAT_MAX_AGE_MS = 5 * 60 * 1000;

export interface Heartbeat {
  readonly at: string;
  readonly localTime: string;
  /** 本轮实际执行的到期动作，供外部监控判断 Scheduler 是否还在按持久状态工作。 */
  readonly dueActions: readonly string[];
  readonly nextAction: { readonly kind: string; readonly at: string } | null;
  readonly periodStartDate: string;
}

export async function writeHeartbeat(storeDir: string, file: Heartbeat): Promise<void> {
  await mkdir(storeDir, { recursive: true });
  const target = join(storeDir, HEARTBEAT_FILE);
  const temporary = `${target}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(file, null, 2)}\n`, "utf8");
  await rename(temporary, target);
}

export function heartbeatFrom(now: Date, actions: readonly SchedulerAction[]): Heartbeat {
  const first = actions[0];
  return {
    at: now.toISOString(),
    localTime: formatZoned(now),
    dueActions: actions.map((action) => action.kind),
    nextAction: first === undefined ? null : { kind: first.kind, at: first.at.toISOString() },
    periodStartDate: first !== undefined && "period" in first ? first.period.payPeriodStartDate : "",
  };
}

export function heartbeatIsFresh(heartbeat: Heartbeat, now: Date, maxAgeMs: number = HEARTBEAT_MAX_AGE_MS): boolean {
  const at = Date.parse(heartbeat.at);
  if (Number.isNaN(at)) return false;
  return now.getTime() - at <= maxAgeMs;
}
