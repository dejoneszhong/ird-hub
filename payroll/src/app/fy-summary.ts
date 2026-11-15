import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { findPaySlip } from "../domain/payrun.ts";
import type { ReadOnlyXeroPayrollPort } from "../ports/xero.ts";

export interface FyMonthRow {
  readonly month: string;
  readonly runs: number;
  readonly grossCents: number;
  readonly taxCents: number;
  readonly kiwisaverCents: number;
  readonly otherCents: number;
  readonly netCents: number;
}

export interface FySummary {
  readonly fyLabel: string;
  readonly fyStart: string;
  readonly asOf: string;
  readonly runs: number;
  readonly totals: Omit<FyMonthRow, "month">;
  /** gross − tax − KiwiSaver − 其他扣款 − 净额；非 0 说明某周期净额大于 税前−税−KiwiSaver（异常），页面须提示。 */
  readonly unreconciledCents: number;
  readonly months: readonly FyMonthRow[];
}

/** 新西兰个人财年：4 月 1 日至次年 3 月 31 日，按付款日归属。 */
export function fyStartOf(todayIso: string): string {
  const [year, month] = todayIso.split("-").map(Number) as [number, number];
  return `${month >= 4 ? year : year - 1}-04-01`;
}

export function classifyDeduction(name: string): "tax" | "kiwisaver" | "other" {
  if (/^employee tax/i.test(name) || /^paye/i.test(name)) return "tax";
  if (/kiwisaver/i.test(name)) return "kiwisaver";
  return "other";
}

type Detail = { grossCents: number; taxCents: number; kiwisaverCents: number; otherCents: number; netCents: number };

export type FySummaryResult =
  | { readonly ready: true; readonly summary: FySummary }
  | { readonly ready: false; readonly done: number; readonly total: number; readonly message?: string };

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * 只读：统计本财年已 Posted 的工资单。
 * Xero 限额按 App 共用（每分钟 60、每天 5000），所以：已 Posted 周期的明细只读一次并落盘；
 * 后台慢速逐个读取，遇到 429/网络失败等待后继续，页面轮询进度，不阻塞请求。
 */
export class FySummaryService {
  readonly #xero: ReadOnlyXeroPayrollPort;
  readonly #calendarId: string;
  readonly #employeeId: string;
  readonly #ttlMs: number;
  readonly #spacingMs: number;
  readonly #retryMs: number;
  readonly #cacheFile: string | undefined;
  readonly #summaryDir: string | undefined;
  readonly #paused: boolean;
  #detail = new Map<string, Detail>();
  #loaded = false;
  #cache: { key: string; at: number; value: FySummary } | undefined;
  #running: Promise<void> | undefined;
  #progress = { done: 0, total: 0 };
  #lastError: string | undefined;

  constructor(input: { xero: ReadOnlyXeroPayrollPort; payrollCalendarId: string; employeeId: string; ttlMs?: number; spacingMs?: number; retryMs?: number; cacheFile?: string; summaryDir?: string; paused?: boolean }) {
    this.#xero = input.xero;
    this.#calendarId = input.payrollCalendarId;
    this.#employeeId = input.employeeId;
    this.#ttlMs = input.ttlMs ?? 60 * 60 * 1000;
    this.#spacingMs = input.spacingMs ?? 1200;
    this.#retryMs = input.retryMs ?? 20_000;
    this.#cacheFile = input.cacheFile;
    this.#summaryDir = input.summaryDir;
    this.#paused = input.paused ?? false;
  }

  /** 已保存的各财年汇总（落盘，新的财年在前）；暂停 Xero 调用期间页面只读它们。 */
  async savedAll(): Promise<readonly FySummary[]> {
    if (this.#summaryDir === undefined) return [];
    try {
      const names = (await readdir(this.#summaryDir)).filter((name) => /^fy-summary-\d{4}\.json$/.test(name));
      const years: FySummary[] = [];
      for (const name of names) {
        try { years.push(JSON.parse(await readFile(join(this.#summaryDir, name), "utf8")) as FySummary); } catch { /* 跳过损坏文件 */ }
      }
      return years.sort((x, y) => y.fyStart.localeCompare(x.fyStart));
    } catch { return []; }
  }

  /** 计算指定财年（endIso 为统计截止日）并落盘；过去财年只需算一次。 */
  async computeFy(fyStart: string, endIso: string, now: Date): Promise<FySummary> {
    await this.#loadDisk();
    return this.#compute(fyStart, endIso, now);
  }

  async get(todayIso: string, now: Date, refresh = false): Promise<FySummaryResult> {
    if (this.#paused) throw new Error("Xero 调用已暂停");
    await this.#loadDisk();
    const key = fyStartOf(todayIso);
    if (!refresh && this.#cache !== undefined && this.#cache.key === key && now.getTime() - this.#cache.at < this.#ttlMs) return { ready: true, summary: this.#cache.value };
    if (this.#running === undefined) {
      this.#lastError = undefined;
      this.#running = this.#compute(key, todayIso, now).then(() => undefined).catch((error: unknown) => {
        this.#lastError = error instanceof Error ? error.message : String(error);
      }).finally(() => { this.#running = undefined; });
    }
    // 已有完整缓存时先返回旧值，后台继续刷新。
    if (this.#cache !== undefined && this.#cache.key === key) return { ready: true, summary: this.#cache.value };
    return { ready: false, done: this.#progress.done, total: this.#progress.total, ...(this.#lastError === undefined ? {} : { message: this.#lastError }) };
  }

  async #loadDisk(): Promise<void> {
    if (this.#loaded) return;
    this.#loaded = true;
    if (this.#cacheFile === undefined) return;
    try {
      const raw = JSON.parse(await readFile(this.#cacheFile, "utf8")) as Record<string, Detail>;
      for (const [id, row] of Object.entries(raw)) this.#detail.set(id, row);
    } catch { /* 首次没有缓存文件 */ }
  }

  async #saveDisk(): Promise<void> {
    if (this.#cacheFile === undefined) return;
    try {
      await mkdir(dirname(this.#cacheFile), { recursive: true });
      const tmp = `${this.#cacheFile}.tmp`;
      await writeFile(tmp, JSON.stringify(Object.fromEntries(this.#detail)), { encoding: "utf8", mode: 0o600 });
      await rename(tmp, this.#cacheFile);
    } catch { /* 缓存写失败不影响本次结果 */ }
  }

  async #compute(fyStart: string, todayIso: string, now: Date): Promise<FySummary> {
    let runs;
    for (let attempt = 0; ; attempt += 1) {
      try { runs = await this.#xero.listPayRunsForCalendar(this.#calendarId); break; }
      catch (error) { if (attempt >= 3) throw error; await sleep(this.#retryMs); }
    }
    const posted = runs
      .filter((run) => run.payRunStatus === "Posted" && run.paymentDate >= fyStart && run.paymentDate <= todayIso)
      .sort((a, b) => a.paymentDate.localeCompare(b.paymentDate));
    this.#progress = { done: posted.filter((run) => this.#detail.has(run.payRunId)).length, total: posted.length };
    for (const run of posted) {
      if (this.#detail.has(run.payRunId)) continue;
      for (let attempt = 0; ; attempt += 1) {
        try {
          const full = await this.#xero.getPayRun(run.payRunId);
          const slip = full === null ? undefined : findPaySlip(full, this.#employeeId);
          if (slip !== undefined) {
            const row: Detail = { grossCents: 0, taxCents: 0, kiwisaverCents: 0, otherCents: 0, netCents: slip.totalPay.cents };
            for (const line of slip.earningsLines) row.grossCents += line.amount.cents;
            for (const line of slip.deductions) {
              const kind = classifyDeduction(line.name);
              if (kind === "tax") row.taxCents += line.amount.cents;
              else if (kind === "kiwisaver") row.kiwisaverCents += line.amount.cents;
              else row.otherCents += line.amount.cents;
            }
            this.#detail.set(run.payRunId, row);
            await this.#saveDisk();
          }
          break;
        } catch (error) {
          if (attempt >= 4) throw error;
          await sleep(this.#retryMs);
        }
      }
      this.#progress = { done: posted.filter((item) => this.#detail.has(item.payRunId)).length, total: posted.length };
      await sleep(this.#spacingMs);
    }
    const months = new Map<string, { runs: number } & Detail>();
    for (const run of posted) {
      const row = this.#detail.get(run.payRunId);
      if (row === undefined) continue;
      const month = run.paymentDate.slice(0, 7);
      const acc = months.get(month) ?? { runs: 0, grossCents: 0, taxCents: 0, kiwisaverCents: 0, otherCents: 0, netCents: 0 };
      // 其他扣款按实际差额算（税前 − 税 − KiwiSaver − 净额），不直接累加 Xero 的明细行：
      // 个别明细行（如 Statutory deduction）与 KiwiSaver 金额重复，累加会重复扣减。
      acc.runs += 1; acc.grossCents += row.grossCents; acc.taxCents += row.taxCents; acc.kiwisaverCents += row.kiwisaverCents; acc.otherCents += Math.max(0, row.grossCents - row.taxCents - row.kiwisaverCents - row.netCents); acc.netCents += row.netCents;
      months.set(month, acc);
    }
    const rows: FyMonthRow[] = [...months.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([month, value]) => ({ month, ...value }));
    const totals = rows.reduce((sum, row) => ({
      runs: sum.runs + row.runs, grossCents: sum.grossCents + row.grossCents, taxCents: sum.taxCents + row.taxCents,
      kiwisaverCents: sum.kiwisaverCents + row.kiwisaverCents, otherCents: sum.otherCents + row.otherCents, netCents: sum.netCents + row.netCents,
    }), { runs: 0, grossCents: 0, taxCents: 0, kiwisaverCents: 0, otherCents: 0, netCents: 0 });
    const startYear = Number(fyStart.slice(0, 4));
    const summary: FySummary = {
        fyLabel: `${startYear}/${String(startYear + 1).slice(2)}`, fyStart, asOf: now.toISOString(), runs: totals.runs, totals,
        unreconciledCents: totals.grossCents - totals.taxCents - totals.kiwisaverCents - totals.otherCents - totals.netCents,
        months: rows,
    };
    if (this.#summaryDir !== undefined) {
      try { const file = join(this.#summaryDir, `fy-summary-${fyStart.slice(0, 4)}.json`); const tmp = `${file}.tmp`; await writeFile(tmp, JSON.stringify(summary), { encoding: "utf8", mode: 0o600 }); await rename(tmp, file); } catch { /* 汇总缓存写失败不影响本次结果 */ }
    }
    this.#cache = { key: fyStart, at: now.getTime(), value: summary };
    return summary;
  }
}
