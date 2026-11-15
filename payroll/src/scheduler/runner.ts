import type { AppConfig } from "../config.ts";
import type { PayPeriod } from "../domain/selection.ts";
import type { Clock } from "../ports/clock.ts";
import type { Store } from "../ports/store.ts";
import { readPostState } from "../app/state.ts";
import { dueSchedulerActions } from "./plan.ts";
import type { SchedulerAction } from "./plan.ts";

/** 只依赖行为的最小接口：生产用真实服务，测试可以用计数替身。 */
export interface TuesdayCheckRunner {
  run(input: { readonly period: PayPeriod }): Promise<unknown>;
  remindIfUnposted(input: { readonly period: PayPeriod; readonly localDate: string }): Promise<unknown>;
  remindDraftReady?(input: { readonly period: PayPeriod }): Promise<unknown>;
  remindPostDue?(input: { readonly period: PayPeriod; readonly localDate: string }): Promise<unknown>;
}

export interface DraftInitializer {
  ensureDraft(period: PayPeriod): Promise<{ readonly payRunId: string }>;
}

export interface ManualPostingRunner {
  begin(input: { readonly period: PayPeriod }): Promise<unknown>;
  reconcile(input: { readonly period: PayPeriod }): Promise<unknown>;
}

export interface NotificationFlusher {
  flush(): Promise<void>;
}

export interface SchedulerRunnerDeps {
  readonly clock: Clock;
  readonly store: Store;
  readonly config: AppConfig;
  readonly tuesdayCheck: TuesdayCheckRunner;
  readonly draftInitializer: DraftInitializer;
  readonly manualPosting: ManualPostingRunner;
  readonly notifications: NotificationFlusher;
}

/**
 * 每一轮都重新读取持久状态再规划，因此：
 * - 重启后能接着做没做完的事（不依赖内存中的 completed 集合）；
 * - 同一时刻重复 tick 不会重复执行同一个到期动作（工作流与通知都在执行时落盘）。
 */
export class SchedulerRunner {
  readonly #clock: Clock;
  readonly #store: Store;
  readonly #config: AppConfig;
  readonly #tuesdayCheck: TuesdayCheckRunner;
  readonly #draftInitializer: DraftInitializer;
  readonly #manualPosting: ManualPostingRunner;
  readonly #notifications: NotificationFlusher;

  constructor(deps: SchedulerRunnerDeps) {
    this.#clock = deps.clock;
    this.#store = deps.store;
    this.#config = deps.config;
    this.#tuesdayCheck = deps.tuesdayCheck;
    this.#draftInitializer = deps.draftInitializer;
    this.#manualPosting = deps.manualPosting;
    this.#notifications = deps.notifications;
  }

  async tick(now: Date = this.#clock.now()): Promise<readonly SchedulerAction[]> {
    const state = await readPostState(this.#store);
    const actions = dueSchedulerActions(
      now,
      state,
      this.#config.payPeriodAnchorDate,
      this.#config.timezone,
      this.#config.payPeriodStartOffsetDays,
      this.#config.payPeriodEndOffsetDays,
    );

    for (const action of actions) {
      switch (action.kind) {
        case "initialize-draft": {
          const result = await this.#draftInitializer.ensureDraft(action.period);
          const latest = await readPostState(this.#store);
          await this.#store.write("post", {
            ...latest,
            draftInitialisations: [...latest.draftInitialisations.filter((item) => item.payPeriodStartDate !== action.period.payPeriodStartDate), {
              payPeriodStartDate: action.period.payPeriodStartDate,
              initializedAt: now.toISOString(),
              payRunId: result.payRunId,
            }],
          });
          await this.#tuesdayCheck.remindDraftReady?.({ period: action.period });
          break;
        }
        case "post-due-reminder":
          await this.#tuesdayCheck.remindPostDue?.({ period: action.period, localDate: action.localDate });
          break;
        case "daily-status-check":
          await this.#tuesdayCheck.run({ period: action.period });
          break;
        case "daily-post-reminder":
          await this.#tuesdayCheck.remindIfUnposted({ period: action.period, localDate: action.localDate });
          break;
        case "flush-notifications":
          await this.#notifications.flush();
          break;
      }
    }

    return actions;
  }
}
