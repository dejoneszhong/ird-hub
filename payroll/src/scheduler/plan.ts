import { MONDAY_DRAFT, WEDNESDAY_POST } from "../app/state.ts";
import type { PostState } from "../app/state.ts";
import type { IsoDate } from "../domain/money.ts";
import type { PayPeriod } from "../domain/selection.ts";
import { AUCKLAND, currentPayPeriodFor, payPeriodDueAtOrBefore, payPeriodFor, zonedDateString, zonedTimeToUtc } from "../time/auckland.ts";

export type SchedulerActionKind = "daily-status-check" | "daily-post-reminder" | "initialize-draft" | "post-due-reminder" | "flush-notifications";
export interface SchedulerActionBase { readonly at: Date }
export type SchedulerAction =
  | (SchedulerActionBase & { readonly kind: "daily-status-check"; readonly period: PayPeriod })
  | (SchedulerActionBase & { readonly kind: "daily-post-reminder"; readonly period: PayPeriod; readonly localDate: IsoDate })
  | (SchedulerActionBase & { readonly kind: "initialize-draft"; readonly period: PayPeriod })
  | (SchedulerActionBase & { readonly kind: "post-due-reminder"; readonly period: PayPeriod; readonly localDate: IsoDate })
  | (SchedulerActionBase & { readonly kind: "flush-notifications" });

export function wednesdayCutoffAt(period: PayPeriod, timeZone: string = AUCKLAND): Date {
  return atLocalTime(period.paymentDate, WEDNESDAY_POST.hour, timeZone);
}

/** 每天07:00同步；从付款日次日（周四）起每天09:00提醒尚未确认 Posted。 */
export function dueSchedulerActions(
  now: Date, state: PostState, anchorPaymentDate: IsoDate, timeZone: string = AUCKLAND,
  startOffsetDays = -6, endOffsetDays = 0,
): readonly SchedulerAction[] {
  const actions: SchedulerAction[] = [];
  const today = zonedDateString(now, timeZone);
  const upcoming = payPeriodFor(now, anchorPaymentDate, timeZone, startOffsetDays, endOffsetDays);
  const current = currentPayPeriodFor(now, anchorPaymentDate, timeZone, startOffsetDays, endOffsetDays);
  const due = payPeriodDueAtOrBefore(now, anchorPaymentDate, timeZone, startOffsetDays, endOffsetDays);
  const reminderPeriod = today > current.paymentDate ? current : due;

  const mondayAt = atLocalTime(shiftIsoDate(upcoming.paymentDate, -2), MONDAY_DRAFT.hour, timeZone);
  const mondayDone = state.draftInitialisations.some((record) => record.payPeriodStartDate === upcoming.payPeriodStartDate);
  if (!mondayDone && now.getTime() >= mondayAt.getTime() && now.getTime() < wednesdayCutoffAt(upcoming, timeZone).getTime()) {
    actions.push({ kind: "initialize-draft", at: mondayAt, period: upcoming });
  }

  const checkAt = atLocalTime(today, 7, timeZone);
  const reminderCheck = state.tuesdayChecks.find((record) => record.payPeriodStartDate === reminderPeriod.payPeriodStartDate);
  const checkPeriods = [current];
  if (reminderPeriod.payPeriodStartDate !== current.payPeriodStartDate && reminderCheck?.payRunStatus !== "Posted") checkPeriods.push(reminderPeriod);
  for (const period of checkPeriods) {
    const checked = state.tuesdayChecks.find((record) => record.payPeriodStartDate === period.payPeriodStartDate);
    const checkedToday = checked !== undefined && zonedDateString(new Date(checked.checkedAt), timeZone) === today;
    if (!checkedToday && now.getTime() >= checkAt.getTime()) actions.push({ kind: "daily-status-check", at: checkAt, period });
  }

  const reminderAt = atLocalTime(today, 9, timeZone);
  const reminderKey = `${reminderPeriod.payPeriodStartDate}:unposted:${today}`;
  const reminderDone = state.notifications.some((item) => item.eventKey === reminderKey);
  const reminderCheckedToday = reminderCheck !== undefined && zonedDateString(new Date(reminderCheck.checkedAt), timeZone) === today;
  if (today >= shiftIsoDate(reminderPeriod.paymentDate, 1) && now.getTime() >= reminderAt.getTime() && reminderCheckedToday && reminderCheck.payRunStatus !== "Posted" && !reminderDone) {
    actions.push({ kind: "daily-post-reminder", at: reminderAt, period: reminderPeriod, localDate: today });
  }

  // 付款日（周三）09:00：当天状态已检查且仍未 Posted，提醒去 Xero Post and file。
  const dueToday = [current, upcoming, due].find((period) => period.paymentDate === today);
  if (dueToday !== undefined && now.getTime() >= reminderAt.getTime() && now.getTime() < wednesdayCutoffAt(dueToday, timeZone).getTime() + 12 * 3600_000) {
    const todayCheck = state.tuesdayChecks.find((record) => record.payPeriodStartDate === dueToday.payPeriodStartDate);
    const checkedToday = todayCheck !== undefined && zonedDateString(new Date(todayCheck.checkedAt), timeZone) === today;
    const dueKey = `${dueToday.payPeriodStartDate}:post-due:${today}`;
    if (checkedToday && todayCheck.payRunStatus !== "Posted" && !state.notifications.some((item) => item.eventKey === dueKey)) {
      actions.push({ kind: "post-due-reminder", at: reminderAt, period: dueToday, localDate: today });
    }
  }

  if (state.notifications.some((notification) => notification.deliveredAt === undefined)) actions.push({ kind: "flush-notifications", at: now });
  return actions;
}

function shiftIsoDate(value: IsoDate, days: number): IsoDate {
  const [year, month, day] = value.split("-").map(Number);
  const shifted = new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1));
  shifted.setUTCDate(shifted.getUTCDate() + days);
  return shifted.toISOString().slice(0, 10);
}
function atLocalTime(local: IsoDate, hour: number, timeZone: string): Date {
  const [year, month, day] = local.split("-").map(Number);
  return zonedTimeToUtc({ year: year ?? 0, month: month ?? 1, day: day ?? 1, hour, minute: 0 }, timeZone);
}
