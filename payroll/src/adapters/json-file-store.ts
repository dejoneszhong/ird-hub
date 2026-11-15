import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ConfigError } from "../domain/errors.ts";
import { StoreWriteNotAllowedError } from "../ports/store.ts";
import type { Store, StoreDocument } from "../ports/store.ts";

/**
 * 每个文档一个 JSON 文件，写入走「临时文件 + rename」原子替换。
 * 同一文档只允许一个进程写（见 ports/store.ts 的角色划分），因此没有跨进程写锁。
 */
export class JsonFileStore implements Store {
  readonly #dir: string;
  readonly #role: string;
  readonly #writable: ReadonlySet<StoreDocument>;

  constructor(options: {
    readonly dir: string;
    readonly role: string;
    readonly writable: readonly StoreDocument[];
  }) {
    this.#dir = options.dir;
    this.#role = options.role;
    this.#writable = new Set(options.writable);
  }

  #pathFor(document: StoreDocument): string {
    return join(this.#dir, `${document}.json`);
  }

  /**
   * 启动自检：状态目录不可写时立刻给出可操作的错误，而不是让调度循环反复刷 EACCES。
   * 最常见的原因是 bind mount 的宿主目录属主与容器内 uid 不一致。
   */
  async ensureWritable(): Promise<void> {
    const probe = join(this.#dir, `.write-probe-${process.pid}`);
    try {
      await mkdir(this.#dir, { recursive: true });
      await writeFile(probe, "ok", "utf8");
    } catch (error) {
      const uid = typeof process.getuid === "function" ? process.getuid() : "unknown";
      throw new ConfigError(
        `状态目录 ${this.#dir} 不可写（容器内 uid=${uid}）：${error instanceof Error ? error.message : String(error)}。` +
          "若使用 bind mount，请确认宿主目录属主与容器内 uid 一致，或改用 compose.yaml 中的具名卷。",
      );
    }
    try {
      await rm(probe, { force: true });
    } catch {
      // 探测文件删不掉不影响运行。
    }
  }

  async read<T>(document: StoreDocument): Promise<T | undefined> {
    try {
      const raw = await readFile(this.#pathFor(document), "utf8");
      return JSON.parse(raw) as T;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  async write<T>(document: StoreDocument, value: T): Promise<void> {
    if (!this.#writable.has(document)) {
      throw new StoreWriteNotAllowedError(document, this.#role);
    }
    await mkdir(this.#dir, { recursive: true });
    const target = this.#pathFor(document);
    const temporary = `${target}.${process.pid}.tmp`;
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
    await rename(temporary, target);
  }
}
