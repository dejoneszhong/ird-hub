/**
 * 本地状态分成两份文档，避免两个进程写同一个文件：
 * - `draft`：只由 web 进程写（Draft 关联 ID、金额快照、审计）。
 * - `post`：只由 scheduler 进程写（Posted 锁定、尝试次数、结果、审计）。
 * 每个进程对自己的文档可写，对对方的文档只能读。
 */
export type StoreDocument = "draft" | "post";

export interface Store {
  read<T>(document: StoreDocument): Promise<T | undefined>;
  write<T>(document: StoreDocument, value: T): Promise<void>;
}

export class StoreWriteNotAllowedError extends Error {
  readonly document: StoreDocument;

  constructor(document: StoreDocument, role: string) {
    super(`当前角色 ${role} 不允许写入 ${document} 状态文档`);
    this.name = "StoreWriteNotAllowedError";
    this.document = document;
  }
}
