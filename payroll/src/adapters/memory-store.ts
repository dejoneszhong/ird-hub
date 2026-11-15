import { StoreWriteNotAllowedError } from "../ports/store.ts";
import type { Store, StoreDocument } from "../ports/store.ts";

/** 角色受限的内存状态存储，用于单元测试。 */
export class MemoryStore implements Store {
  readonly #documents = new Map<StoreDocument, unknown>();
  readonly #writable: ReadonlySet<StoreDocument>;
  readonly #role: string;

  constructor(options: { readonly role: string; readonly writable: readonly StoreDocument[] }) {
    this.#role = options.role;
    this.#writable = new Set(options.writable);
  }

  async read<T>(document: StoreDocument): Promise<T | undefined> {
    const stored = this.#documents.get(document);
    return stored === undefined ? undefined : (structuredClone(stored) as T);
  }

  async write<T>(document: StoreDocument, value: T): Promise<void> {
    if (!this.#writable.has(document)) {
      throw new StoreWriteNotAllowedError(document, this.#role);
    }
    this.#documents.set(document, structuredClone(value));
  }

  /** 测试断言用，绕过角色限制直接读原始内容。 */
  peek<T>(document: StoreDocument): T | undefined {
    const stored = this.#documents.get(document);
    return stored === undefined ? undefined : (structuredClone(stored) as T);
  }

  seed<T>(document: StoreDocument, value: T): void {
    this.#documents.set(document, structuredClone(value));
  }
}
