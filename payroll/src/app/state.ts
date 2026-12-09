import type { IsoDate, IsoTimestamp } from "../domain/money.ts";
import type { StopReason } from "../domain/errors.ts";
import type { WeeklySchedule } from "../time/auckland.ts";
import type { MailMessage } from "../ports/mailer.ts";
import type { Store } from "../ports/store.ts";

export interface AuditEntry {
  readonly at: IsoTimestamp;
  readonly event: string;
  readonly detail: Readonly<Record<string, unknown>>;
}

export interface DraftSnapshot {
  readonly payPeriodStartDate: IsoDate;
  readonly payPeriodEndDate: IsoDate;
  readonly paymentDate: IsoDate;
  readonly payRunId: string;
  readonly paySlipId: string;
  readonly bonusGrossCents: number;
  readonly bonusNetDeltaCents: number;
  readonly totalPayBeforeCents: number;
  readonly totalPayAfterCents: number;
  readonly automaticBankTransferCents?: number;
  readonly manualTransferAmountCents?: number;
  readonly updatedAt: IsoTimestamp;
  readonly idempotencyKey: string;
  readonly unchanged: boolean;
}

/** 由 web 进程独占写入。 */
/** 用户点过“去转账”。只表示“可能已转”，用来提示 24 小时内别重复转；金额变了就不再算。 */
export interface TransferClick {
  readonly payPeriodStartDate: IsoDate;
  readonly amountCents: number;
  readonly clickedAt: IsoTimestamp;
}

export interface DraftState {
  readonly version: number;
  readonly snapshots: readonly DraftSnapshot[];
  readonly audit: readonly AuditEntry[];
  readonly transferClicks?: readonly TransferClick[];
}

/** 点击后多久内按钮显示“待确认”。 */
export const TRANSFER_PENDING_MS = 24 * 60 * 60_000;

/** 该周期、该金额在 24 小时内是否点过“去转账”；返回最近一次点击。 */
export function pendingTransfer(
  state: DraftState | undefined,
  periodStart: IsoDate,
  amountCents: number | undefined,
  now: Date,
): TransferClick | undefined {
  if (amountCents === undefined) return undefined;
  const hits = (state?.transferClicks ?? []).filter(
    (c) => c.payPeriodStartDate === periodStart && c.amountCents === amountCents
      && now.getTime() - new Date(c.clickedAt).getTime() < TRANSFER_PENDING_MS
      && new Date(c.clickedAt).getTime() <= now.getTime() + 60_000,
  );
  return hits.sort((a, b) => b.clickedAt.localeCompare(a.clickedAt))[0];
}

export interface PostingLock {
  readonly payPeriodStartDate: IsoDate;
  readonly lockedAt: IsoTimestamp;
}

export interface PostResultRecord {
  readonly payPeriodStartDate: IsoDate;
  readonly payPeriodEndDate: IsoDate;
  readonly payRunId?: string;
  readonly status: "Xero Posted" | "Post Failed";
  readonly postedAt?: IsoTimestamp;
  readonly attempts: number;
  readonly reason?: StopReason;
  readonly message: string;
  readonly bonusGrossCents?: number;
  readonly bonusNetDeltaCents?: number;
  readonly totalPayCents?: number;
}

export interface TuesdayCheckRecord {
  readonly payPeriodStartDate: IsoDate;
  readonly checkedAt: IsoTimestamp;
  readonly ok: boolean;
  readonly reason?: StopReason;
  readonly message: string;
  readonly payRunId?: string;
  readonly payRunStatus?: "Draft" | "Posted";
  /** 仅网页实时检查：已 Posted 时本人 payslip 的税后总额（分），用于过账金额核对。 */
  readonly totalPayCents?: number;
  readonly lastQuerySucceededAt?: IsoTimestamp;
  readonly lastQueryError?: string;
}

export interface DraftInitialisationRecord {
  readonly payPeriodStartDate: IsoDate;
  readonly initializedAt: IsoTimestamp;
  readonly payRunId: string;
}

export type PayrollWorkflowStatus =
  | "DraftMissing"
  | "DraftReady"
  | "AwaitingManualPost"
  | "NeedsAttention"
  | "XeroPosted";

export interface PeriodWorkflowRecord {
  readonly payPeriodStartDate: IsoDate;
  readonly payPeriodEndDate: IsoDate;
  readonly paymentDate: IsoDate;
  readonly payRunId?: string;
  readonly status: PayrollWorkflowStatus;
  readonly filingStatus: "Unknown";
  readonly awaitingSince?: IsoTimestamp;
  readonly postedAt?: IsoTimestamp;
  readonly lastCheckedAt?: IsoTimestamp;
  readonly nextCheckAt?: IsoTimestamp;
  readonly attemptCount: number;
  readonly lastErrorCode?: StopReason;
  readonly lastErrorMessage?: string;
  readonly bonusGrossCents?: number;
  readonly bonusNetDeltaCents?: number;
  readonly totalPayCents?: number;
}

export interface PendingNotification {
  readonly eventKey: string;
  readonly message: MailMessage;
  readonly attempts: number;
  readonly queuedAt: IsoTimestamp;
  readonly deliveredAt?: IsoTimestamp;
  readonly lastError?: string;
}

/** 由 scheduler 进程独占写入。 */
export interface PostState {
  readonly version: number;
  readonly workflows: readonly PeriodWorkflowRecord[];
  readonly notifications: readonly PendingNotification[];
  readonly locks: readonly PostingLock[];
  readonly results: readonly PostResultRecord[];
  readonly tuesdayChecks: readonly TuesdayCheckRecord[];
  readonly draftInitialisations: readonly DraftInitialisationRecord[];
  readonly audit: readonly AuditEntry[];
}

export function emptyDraftState(): DraftState {
  return { version: 0, snapshots: [], audit: [] };
}

export function emptyPostState(): PostState {
  return { version: 2, workflows: [], notifications: [], locks: [], results: [], tuesdayChecks: [], draftInitialisations: [], audit: [] };
}

export function normalisePostState(raw: unknown): PostState {
  if (raw === undefined) return emptyPostState();
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("post 状态必须是 JSON 对象");
  }
  const source = raw as Partial<PostState>;
  const results = Array.isArray(source.results) ? source.results : [];
  const existing = Array.isArray(source.workflows) ? source.workflows : [];
  const migrated = results.map((result): PeriodWorkflowRecord => ({
    payPeriodStartDate: result.payPeriodStartDate,
    payPeriodEndDate: result.payPeriodEndDate,
    paymentDate: result.payPeriodEndDate,
    ...(result.payRunId === undefined ? {} : { payRunId: result.payRunId }),
    status: result.status === "Xero Posted" ? "XeroPosted" : "NeedsAttention",
    filingStatus: "Unknown",
    ...(result.postedAt === undefined ? {} : { postedAt: result.postedAt }),
    attemptCount: result.attempts,
    ...(result.reason === undefined ? {} : { lastErrorCode: result.reason }),
    ...(result.message === undefined ? {} : { lastErrorMessage: result.message }),
    ...(result.bonusGrossCents === undefined ? {} : { bonusGrossCents: result.bonusGrossCents }),
    ...(result.bonusNetDeltaCents === undefined ? {} : { bonusNetDeltaCents: result.bonusNetDeltaCents }),
    ...(result.totalPayCents === undefined ? {} : { totalPayCents: result.totalPayCents }),
  }));
  const workflows = [...existing];
  for (const item of migrated) {
    if (!workflows.some((current) => current.payPeriodStartDate === item.payPeriodStartDate)) workflows.push(item);
  }
  return {
    version: 2,
    workflows,
    notifications: Array.isArray(source.notifications) ? source.notifications : [],
    locks: Array.isArray(source.locks) ? source.locks : [],
    results,
    tuesdayChecks: Array.isArray(source.tuesdayChecks) ? source.tuesdayChecks : [],
    draftInitialisations: Array.isArray(source.draftInitialisations) ? source.draftInitialisations : [],
    audit: Array.isArray(source.audit) ? source.audit : [],
  };
}

export async function readPostState(store: Store): Promise<PostState> {
  return normalisePostState(await store.read<unknown>("post"));
}

export function workflowFor(state: PostState, payPeriodStartDate: IsoDate): PeriodWorkflowRecord | undefined {
  return state.workflows.find((item) => item.payPeriodStartDate === payPeriodStartDate);
}

export function visibleWorkflow(
  state: PostState,
  period: { readonly payPeriodStartDate: IsoDate; readonly payPeriodEndDate: IsoDate; readonly paymentDate: IsoDate },
  snapshot: DraftSnapshot | undefined,
): PeriodWorkflowRecord | undefined {
  const persisted = workflowFor(state, period.payPeriodStartDate);
  if (persisted !== undefined) return persisted;
  const check = state.tuesdayChecks.find((item) => item.payPeriodStartDate === period.payPeriodStartDate);
  if (snapshot === undefined && check === undefined) return undefined;
  return {
    ...period,
    ...(snapshot === undefined ? {} : { payRunId: snapshot.payRunId, bonusGrossCents: snapshot.bonusGrossCents, bonusNetDeltaCents: snapshot.bonusNetDeltaCents, totalPayCents: snapshot.totalPayAfterCents }),
    status: check?.payRunStatus === "Posted" ? "XeroPosted" : check?.ok === false ? "NeedsAttention" : check?.payRunStatus === "Draft" || snapshot !== undefined ? "DraftReady" : "DraftMissing",
    filingStatus: "Unknown",
    attemptCount: 0,
    ...(check === undefined ? {} : { lastCheckedAt: check.checkedAt }),
    ...(check?.payRunId === undefined ? {} : { payRunId: check.payRunId }),
    ...(check?.payRunStatus === "Posted" ? { postedAt: check.checkedAt } : {}),
    ...(check?.payRunStatus === "Posted" || check?.reason === undefined ? {} : { lastErrorCode: check.reason }),
    ...(check === undefined || check.payRunStatus === "Posted" ? {} : { lastErrorMessage: check.message }),
  };
}

export function upsertWorkflow(state: PostState, workflow: PeriodWorkflowRecord): PostState {
  const workflows = state.workflows.filter((item) => item.payPeriodStartDate !== workflow.payPeriodStartDate);
  return { ...state, workflows: [...workflows, workflow] };
}

export function isTerminalWorkflow(workflow: PeriodWorkflowRecord): boolean {
  return workflow.status === "XeroPosted";
}

export function latestSnapshot(
  state: DraftState | undefined,
  payPeriodStartDate: IsoDate,
): DraftSnapshot | undefined {
  if (state === undefined) return undefined;
  return state.snapshots.find((item) => item.payPeriodStartDate === payPeriodStartDate);
}

export function isPostingStarted(state: PostState, payPeriodStartDate: IsoDate): boolean {
  return state.locks.some((lock) => lock.payPeriodStartDate === payPeriodStartDate);
}

export function findPostResult(
  state: PostState,
  payPeriodStartDate: IsoDate,
): PostResultRecord | undefined {
  return state.results.find((item) => item.payPeriodStartDate === payPeriodStartDate);
}

/** 调度时刻定义，全部按奥克兰本地时间。 */
export const TUESDAY_CHECK: WeeklySchedule = { weekday: 2, hour: 9, minute: 0 };
export const MONDAY_DRAFT: WeeklySchedule = { weekday: 1, hour: 9, minute: 0 };
export const WEDNESDAY_POST: WeeklySchedule = { weekday: 3, hour: 10, minute: 0 };
