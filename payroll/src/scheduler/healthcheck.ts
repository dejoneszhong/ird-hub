import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { HEARTBEAT_FILE, HEARTBEAT_MAX_AGE_MS, heartbeatIsFresh } from "./heartbeat.ts";
import type { Heartbeat } from "./heartbeat.ts";

const storeDir = process.env.STORE_DIR ?? "./data";

try {
  const raw = await readFile(join(storeDir, HEARTBEAT_FILE), "utf8");
  const heartbeat = JSON.parse(raw) as Heartbeat;
  if (heartbeatIsFresh(heartbeat, new Date(), HEARTBEAT_MAX_AGE_MS)) {
    process.exit(0);
  }
  console.error(
    `Scheduler 心跳过期：最后一次 ${heartbeat.localTime}，超过 ${HEARTBEAT_MAX_AGE_MS / 1000} 秒未更新`,
  );
  process.exit(1);
} catch (error) {
  console.error(`无法读取 Scheduler 心跳：${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
