import { ConfigError } from "../domain/errors.ts";
import { JsonFileStore } from "../adapters/json-file-store.ts";
import { SystemClock } from "../adapters/clock.ts";
import { DirectoryPeriodLock } from "../adapters/directory-period-lock.ts";
import { createMailer, createXeroPort } from "../adapters/factory.ts";
import { NotificationService } from "../app/notification-service.ts";
import { ManualPostingService } from "../app/posting-service.ts";
import { TuesdayCheckService } from "../app/tuesday-check.ts";
import { DraftService } from "../app/draft-service.ts";
import { loadRuntimeConfig } from "../oauth/runtime-config.ts";
import { formatZoned } from "../time/auckland.ts";
import { heartbeatFrom, writeHeartbeat } from "./heartbeat.ts";
import { SchedulerRunner } from "./runner.ts";

const WATCH_INTERVAL_MS = 60_000;

/**
 * Scheduler 主循环：每分钟按持久状态推导一次到期动作。
 * 不做「内存里的完成集合」判断，因此进程重启后能补跑漏掉的周二检查与周三人工过账提醒。
 */
async function main(): Promise<void> {
  const config = await loadRuntimeConfig(process.env);
  if (config.serviceRole !== "scheduler") {
    throw new ConfigError(`本进程只应作为 scheduler 运行，收到 SERVICE_ROLE=${config.serviceRole}`);
  }

  const clock = new SystemClock();
  const store = new JsonFileStore({ dir: config.storeDir, role: "scheduler", writable: ["post"] });
  await store.ensureWritable();
  const xero = createXeroPort(config);
  const mailer = createMailer(config);
  const periodLock = new DirectoryPeriodLock({ rootDir: config.storeDir, clock });

  const notifications = new NotificationService({ store, mailer, now: () => clock.now() });
  const tuesdayCheck = new TuesdayCheckService({ xero, store, notifications, clock, config, periodLock });
  const manualPosting = new ManualPostingService({ xero, store, mailer, clock, config, periodLock });
  const draftInitializer = new DraftService({ xero, store, clock, config, periodLock });
  const runner = new SchedulerRunner({
    clock,
    store,
    config,
    tuesdayCheck,
    draftInitializer,
    manualPosting,
    notifications,
  });

  log(`Scheduler 启动。时区 ${config.timezone}，状态目录 ${config.storeDir}`);
  if (config.missingIntegrationConfig.length > 0) {
    log(`以下联调配置仍为空（mock 模式可忽略）：${config.missingIntegrationConfig.join(", ")}`);
  }

  for (;;) {
    try {
      const now = clock.now();
      const actions = await runner.tick(now);
      await writeHeartbeat(config.storeDir, heartbeatFrom(now, actions));
      if (actions.length > 0) {
        log(`本轮到期动作：${actions.map((action) => action.kind).join(", ")}`);
      }
      await clock.sleep(WATCH_INTERVAL_MS);
    } catch (error) {
      // 调度循环不允许因为单次异常退出；外部健康检查会发现心跳是否还在更新。
      log(`本轮执行异常：${error instanceof Error ? error.message : String(error)}`);
      await new Promise((resolve) => setTimeout(resolve, 5_000));
    }
  }
}

function log(message: string): void {
  console.log(`[scheduler ${formatZoned(new Date())}] ${message}`);
}

await main();
