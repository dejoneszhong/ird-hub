import { TokenStore } from "../oauth/token-store.ts";
import { readSecretFile } from "../security/secret-file.ts";
import { setTimeout as delay } from "node:timers/promises";
import { XeroClient } from "xero-node";
import type { TokenSetParameters } from "xero-node";
import { XeroApiError, XeroTransportError } from "../domain/errors.ts";
import type { XeroPayrollPort } from "../ports/xero.ts";
import type {
  CreatedPayRun,
  CreateDraftPayRunInput,
  ListPayRunsQuery,
  UpsertBonusEarningInput,
} from "../ports/xero.ts";
import {
  buildBonusPayslipUpdate,
  toDomainPayRun,
} from "./xero-mapping.ts";
import type { XeroPayRunJson, XeroPaySlipJson } from "./xero-mapping.ts";

const MAX_PAGES = 20;
const PAGE_SIZE = 100;
/** 令牌过期前多久主动刷新。 */
const REFRESH_SKEW_SECONDS = 120;

export interface XeroSdkAdapterOptions {
  readonly clientId: string;
  readonly clientSecret?: string;
  readonly clientSecretFilePath?: string;
  readonly tenantId: string;
  /**
   * OAuth2 令牌文件（含 refresh token）。必须位于仓库之外、权限 600，
   * 由未提交的环境文件或 Docker secret 指向。内容绝不允许写日志。
   */
  readonly tokenFilePath: string;
  readonly scopes?: string[];
}

export async function hydratePayRun(
  payRun: XeroPayRunJson,
  fetchPaySlip: (paySlipId: string) => Promise<XeroPaySlipJson>,
) {
  const detailed = await Promise.all((payRun.paySlips ?? []).map(async (summary) => {
    if (typeof summary.paySlipID !== "string") return summary;
    return { ...summary, ...(await fetchPaySlip(summary.paySlipID)) };
  }));
  return toDomainPayRun({ ...payRun, paySlips: detailed });
}

/**
 * 用官方 xero-node SDK 实现 XeroPayrollPort。
 *
 * 能力边界（依据 Xero 官方 Payroll NZ 文档，2026-09 核对）：
 * - PayRuns 端点只有 GET / GET by ID / POST（新建 Draft）；
 * - Payslips 端点只有 GET / PUT（增删改行项目）；
 * - **没有任何端点可以把 pay run 置为 Posted**，过账只能在 Xero 界面人工完成。
 *   因此本适配器根本不实现过账方法：自动过账在这里是编译期错误，而不是运行期假装成功。
 */
export class XeroSdkPayrollAdapter implements XeroPayrollPort {
  readonly #client: XeroClient;
  readonly #tenantId: string;
  readonly #tokenFilePath: string;
  readonly #secretPath?: string;

  constructor(options: XeroSdkAdapterOptions) {
    this.#tenantId = options.tenantId;
    this.#tokenFilePath = options.tokenFilePath;
    this.#secretPath = options.clientSecretFilePath;
    this.#client = new XeroClient({
      clientId: options.clientId,
      clientSecret: options.clientSecret ?? "",
      httpTimeout: 15_000,
      redirectUris: ["http://localhost:8080/callback"],
      scopes: options.scopes ?? [
        "offline_access",
        "payroll.employees",
        "payroll.payruns",
        "payroll.payslip",
        "payroll.settings",
      ],
    });
  }

  async listPayRunsForCalendar(payrollCalendarId: string) {
    return this.#call("listPayRuns", async () => {
      const collected: XeroPayRunJson[] = [];
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        const { body } = await this.#client.payrollNZApi.getPayRuns(this.#tenantId, page);
        const runs = (body.payRuns ?? []) as XeroPayRunJson[];
        collected.push(...runs);
        if (runs.length < PAGE_SIZE) break;
      }
      return collected.filter((run) => run.payrollCalendarID === payrollCalendarId).map(toDomainPayRun);
    });
  }

  async listPayRuns(query: ListPayRunsQuery) {
    return this.#call("listPayRuns", async () => {
      const collected: XeroPayRunJson[] = [];
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        const { body } = await this.#client.payrollNZApi.getPayRuns(this.#tenantId, page);
        const runs = (body.payRuns ?? []) as XeroPayRunJson[];
        collected.push(...runs);
        if (runs.length < PAGE_SIZE) break;
      }
      // Payroll NZ 的 GET PayRuns 不支持按 calendar 或周期过滤，只能在本地筛。
      return collected
        .filter(
          (run) =>
            run.payrollCalendarID === query.payrollCalendarId &&
            typeof run.periodStartDate === "string" &&
            run.periodStartDate.slice(0, 10) === query.payPeriodStartDate &&
            typeof run.periodEndDate === "string" &&
            run.periodEndDate.slice(0, 10) === query.payPeriodEndDate,
        )
        .map(toDomainPayRun);
    });
  }

  async getPayRun(payRunId: string) {
    return this.#call("getPayRun", async () => {
      try {
        const { body } = await this.#client.payrollNZApi.getPayRun(this.#tenantId, payRunId);
        const payRun = body.payRun as XeroPayRunJson | undefined;
        if (payRun === undefined) return null;
        return hydratePayRun(payRun, async (paySlipId) => {
          const { body: paySlipBody } = await this.#client.payrollNZApi.getPaySlip(this.#tenantId, paySlipId);
          const paySlip = paySlipBody.paySlip as XeroPaySlipJson | undefined;
          if (paySlip === undefined) throw new XeroApiError(500, "Xero Payslip 明细为空");
          return paySlip;
        });
      } catch (error) {
        if (statusOf(error) === 404) return null;
        throw error;
      }
    });
  }

  async createDraftPayRun(input: CreateDraftPayRunInput): Promise<CreatedPayRun> {
    return this.#call("createDraftPayRun", async () => {
      const { body } = await this.#client.payrollNZApi.createPayRun(
        this.#tenantId,
        {
          payRunType: "Scheduled",
          payrollCalendarID: input.payrollCalendarId,
          periodStartDate: input.payPeriodStartDate,
          periodEndDate: input.payPeriodEndDate,
          paymentDate: input.paymentDate,
        } as never,
        input.idempotencyKey,
      );
      const payRun = body.payRun as XeroPayRunJson | undefined;
      if (payRun?.payRunID === undefined) {
        throw new XeroApiError(500, "Xero 创建 pay run 后未返回 payRunID");
      }
      return { payRunId: payRun.payRunID };
    });
  }

  async upsertDraftBonusEarning(input: UpsertBonusEarningInput): Promise<void> {
    await this.#call("upsertDraftBonusEarning", async () => {
      // 必须先读回完整 payslip：PUT 会删除请求体里缺失的行项目。
      const current = await this.#client.payrollNZApi.getPaySlip(this.#tenantId, input.paySlipId);
      const paySlip = current.body.paySlip as XeroPaySlipJson | undefined;
      if (paySlip === undefined) {
        throw new XeroApiError(404, `找不到 payslip ${input.paySlipId}`);
      }
      const update = buildBonusPayslipUpdate(paySlip, {
        earningsRateId: input.earningsType,
        amount: input.amount,
      });
      await this.#client.payrollNZApi.updatePaySlipLineItems(
        this.#tenantId,
        input.paySlipId,
        update as never,
        input.idempotencyKey,
      );
    });
  }

  // ---- 内部 ----

  async #call<T>(operation: string, action: () => Promise<T>): Promise<T> {
    return new TokenStore(this.#tokenFilePath).withLock(() => this.#lockedCall(operation, action));
  }

  async #lockedCall<T>(operation: string, action: () => Promise<T>): Promise<T> {
    try { await this.#ensureTokens(operation); }
    catch (error) {
      if (error instanceof XeroTransportError) throw error;
      throw new XeroTransportError(`Xero ${operation} 令牌准备失败：${describe(error)}`, { cause: error });
    }
    const readOnly = operation === "listPayRuns" || operation === "getPayRun";
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await action();
      } catch (error) {
        if (error instanceof XeroApiError) throw error;
        const status = statusOf(error);
        if (readOnly && attempt < 2 && (status === undefined || status === 429 || status >= 500)) {
          await delay(retryDelayMs(error, attempt));
          continue;
        }
        if (status !== undefined) {
          throw new XeroApiError(status, `Xero ${operation} 失败（HTTP ${status}）：${describe(error)}`);
        }
        throw new XeroTransportError(`Xero ${operation} 网络失败：${describe(error)}`, { cause: error });
      }
    }
  }

  async #ensureTokens(operation: string): Promise<void> {
    const store = new TokenStore(this.#tokenFilePath);
    const tokens = await store.read();
    this.#client.setTokenSet(tokens);
    if (!isExpiringSoon(tokens)) return;
    if (this.#secretPath && this.#client.config) this.#client.config.clientSecret = await readSecretFile(this.#secretPath);
    await this.#client.initialize();
    const refreshed = await this.#client.refreshToken();
    await store.write(refreshed);
  }
}

function isExpiringSoon(tokens: TokenSetParameters): boolean {
  const expiresAt = tokens.expires_at;
  if (typeof expiresAt !== "number") return false;
  return expiresAt - REFRESH_SKEW_SECONDS <= Math.floor(Date.now() / 1000);
}

function statusOf(error: unknown): number | undefined {
  const candidate = error as { response?: { status?: number }; statusCode?: number; status?: number };
  return candidate?.response?.status ?? candidate?.statusCode ?? candidate?.status;
}

/** 只提取错误消息用于日志，绝不打印令牌或请求头。 */
function describe(error: unknown): string {
  return error instanceof Error && /0600/.test(error.message) ? "凭证必须为 0600 普通文件" : "请求失败，请核对授权或网络";
}

function retryDelayMs(error: unknown, attempt: number): number {
  const candidate = error as { response?: { headers?: Record<string, string | string[] | undefined> } };
  const raw = candidate.response?.headers?.["retry-after"];
  const seconds = Number(Array.isArray(raw) ? raw[0] : raw);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(5_000, seconds * 1_000);
  return 250 * (2 ** attempt);
}
