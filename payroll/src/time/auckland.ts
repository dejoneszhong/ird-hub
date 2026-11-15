import { ConfigError } from "../domain/errors.ts";
import type { IsoDate } from "../domain/money.ts";
import type { PayPeriod } from "../domain/selection.ts";

/** 全项目唯一的时区；界面、日志和定时任务都必须显式使用它。 */
export const AUCKLAND = "Pacific/Auckland" as const;

export interface ZonedParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

export interface WeeklySchedule {
  /** 0=周日 … 6=周六，按奥克兰本地星期计算。 */
  readonly weekday: number;
  readonly hour: number;
  readonly minute: number;
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  const cached = formatterCache.get(timeZone);
  if (cached !== undefined) return cached;
  const created = new Intl.DateTimeFormat("en-NZ", {
    timeZone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  formatterCache.set(timeZone, created);
  return created;
}

export function zonedParts(instant: Date, timeZone: string = AUCKLAND): ZonedParts {
  const parts = formatterFor(timeZone).formatToParts(instant);
  const lookup = (type: Intl.DateTimeFormatPartTypes): number => {
    const found = parts.find((part) => part.type === type);
    return Number(found?.value ?? "0");
  };
  const rawHour = lookup("hour");
  return {
    year: lookup("year"),
    month: lookup("month"),
    day: lookup("day"),
    // 部分 ICU 数据在午夜返回 24。
    hour: rawHour === 24 ? 0 : rawHour,
    minute: lookup("minute"),
    second: lookup("second"),
  };
}

function offsetMilliseconds(instant: Date, timeZone: string): number {
  const parts = zonedParts(instant, timeZone);
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  const truncated = Math.floor(instant.getTime() / 1000) * 1000;
  return asUtc - truncated;
}

/**
 * 把奥克兰本地墙上时间转换为 UTC 瞬间。
 * 09:00 / 10:00 都落在 DST 切换的 02:00~03:00 窗口之外，因此不会遇到不存在或重复的本地时间。
 */
export function zonedTimeToUtc(
  parts: Omit<ZonedParts, "second"> & { readonly second?: number },
  timeZone: string = AUCKLAND,
): Date {
  const utcGuess = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second ?? 0,
  );
  const firstOffset = offsetMilliseconds(new Date(utcGuess), timeZone);
  const candidate = utcGuess - firstOffset;
  const secondOffset = offsetMilliseconds(new Date(candidate), timeZone);
  return new Date(secondOffset === firstOffset ? candidate : utcGuess - secondOffset);
}

export function toIsoDate(value: string): IsoDate {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new ConfigError(`日期必须是 YYYY-MM-DD，收到 ${JSON.stringify(value)}`);
  }
  return value;
}

export function zonedDateString(instant: Date, timeZone: string = AUCKLAND): IsoDate {
  const parts = zonedParts(instant, timeZone);
  return `${String(parts.year).padStart(4, "0")}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

/** 形如 `2026-09-23 13:45:02 +12:00 (Pacific/Auckland)`，日志和邮件统一用它。 */
export function formatZoned(instant: Date, timeZone: string = AUCKLAND): string {
  const parts = zonedParts(instant, timeZone);
  const offset = offsetMilliseconds(instant, timeZone);
  const sign = offset < 0 ? "-" : "+";
  const absolute = Math.abs(offset);
  const hours = String(Math.floor(absolute / 3_600_000)).padStart(2, "0");
  const minutes = String(Math.floor((absolute % 3_600_000) / 60_000)).padStart(2, "0");
  const date = `${String(parts.year).padStart(4, "0")}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
  const clock = `${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}:${String(parts.second).padStart(2, "0")}`;
  return `${date} ${clock} ${sign}${hours}:${minutes} (${timeZone})`;
}

function shiftDate(parts: ZonedParts, days: number): { year: number; month: number; day: number } {
  const base = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  base.setUTCDate(base.getUTCDate() + days);
  return { year: base.getUTCFullYear(), month: base.getUTCMonth() + 1, day: base.getUTCDate() };
}

/** 严格晚于 after 的下一次本地调度时刻。 */
export function nextOccurrence(
  after: Date,
  schedule: WeeklySchedule,
  timeZone: string = AUCKLAND,
): Date {
  for (let dayOffset = 0; dayOffset <= 21; dayOffset += 1) {
    const localDay = shiftDate(zonedParts(after, timeZone), dayOffset);
    const weekday = new Date(Date.UTC(localDay.year, localDay.month - 1, localDay.day)).getUTCDay();
    if (weekday !== schedule.weekday) continue;
    const candidate = zonedTimeToUtc(
      { ...localDay, hour: schedule.hour, minute: schedule.minute, second: 0 },
      timeZone,
    );
    if (candidate.getTime() > after.getTime()) return candidate;
  }
  throw new ConfigError("无法在未来三周内找到匹配的调度时刻");
}

/** 把 YYYY-MM-DD 转成 UTC 午夜的 Date，仅用于日历日算术。 */
function dateOnlyUtc(isoDate: IsoDate): Date {
  const [year, month, day] = isoDate.split("-").map(Number);
  return new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1));
}

/**
 * 周周期按 7 天对齐到锚点付款日；当前周期是「付款日不早于今天」的那一个。
 * 锚点必须由用户确认真实 payroll calendar 后替换。
 */
export function payPeriodFor(
  instant: Date,
  anchorPaymentDate: IsoDate,
  timeZone: string = AUCKLAND,
  startOffsetDays = -6,
  endOffsetDays = 0,
): PayPeriod {
  const anchor = dateOnlyUtc(toIsoDate(anchorPaymentDate));
  const today = dateOnlyUtc(zonedDateString(instant, timeZone));
  const diffDays = Math.round((today.getTime() - anchor.getTime()) / 86_400_000);
  const periodsAhead = Math.ceil(diffDays / 7);
  const payment = new Date(anchor.getTime());
  payment.setUTCDate(payment.getUTCDate() + periodsAhead * 7);
  const start = new Date(payment.getTime());
  start.setUTCDate(start.getUTCDate() + startOffsetDays);
  const end = new Date(payment.getTime());
  end.setUTCDate(end.getUTCDate() + endOffsetDays);
  const iso = (value: Date): IsoDate => value.toISOString().slice(0, 10);
  return {
    payPeriodStartDate: iso(start),
    payPeriodEndDate: iso(end),
    paymentDate: iso(payment),
  };
}

/** 返回日期实际落入的工资周期；周期跨过付款日时不会在付款日后提前切到下周。 */
export function currentPayPeriodFor(
  instant: Date,
  anchorPaymentDate: IsoDate,
  timeZone: string = AUCKLAND,
  startOffsetDays = -6,
  endOffsetDays = 0,
): PayPeriod {
  const today = zonedDateString(instant, timeZone);
  const upcoming = payPeriodFor(instant, anchorPaymentDate, timeZone, startOffsetDays, endOffsetDays);
  if (upcoming.payPeriodStartDate <= today && today <= upcoming.payPeriodEndDate) return upcoming;
  const due = payPeriodDueAtOrBefore(instant, anchorPaymentDate, timeZone, startOffsetDays, endOffsetDays);
  if (due.payPeriodStartDate <= today && today <= due.payPeriodEndDate) return due;
  return upcoming;
}

/**
 * 最近一个「付款日不晚于今天」的周周期（floor 对齐）。
 *
 * 与 payPeriodFor() 的 ceil 语义相反：后者给出「即将到来」的周期，供 Web 展示；
 * 本函数给出「已经到期」的周期，供 Scheduler 在上线/重启后补跑漏掉的周三人工过账提醒。
 * 例如周四重启时，它指向刚刚过去的那个周三所对应的周期，而不是下周三。
 */
export function payPeriodDueAtOrBefore(
  instant: Date,
  anchorPaymentDate: IsoDate,
  timeZone: string = AUCKLAND,
  startOffsetDays = -6,
  endOffsetDays = 0,
): PayPeriod {
  const anchor = dateOnlyUtc(toIsoDate(anchorPaymentDate));
  const today = dateOnlyUtc(zonedDateString(instant, timeZone));
  const diffDays = Math.round((today.getTime() - anchor.getTime()) / 86_400_000);
  const periodsAhead = Math.floor(diffDays / 7);
  const payment = new Date(anchor.getTime());
  payment.setUTCDate(payment.getUTCDate() + periodsAhead * 7);
  const start = new Date(payment.getTime());
  start.setUTCDate(start.getUTCDate() + startOffsetDays);
  const end = new Date(payment.getTime());
  end.setUTCDate(end.getUTCDate() + endOffsetDays);
  const iso = (value: Date): IsoDate => value.toISOString().slice(0, 10);
  return {
    payPeriodStartDate: iso(start),
    payPeriodEndDate: iso(end),
    paymentDate: iso(payment),
  };
}

export function isSamePeriod(left: PayPeriod, right: PayPeriod): boolean {
  return (
    left.payPeriodStartDate === right.payPeriodStartDate &&
    left.payPeriodEndDate === right.payPeriodEndDate
  );
}
