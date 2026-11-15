import type { IsoTimestamp } from "../domain/money.ts";

export type MailKind =
  | "smtp-test"
  | "draft-reminder"
  | "manual-post-required"
  | "manual-post-delayed"
  | "manual-post-escalated"
  | "workflow-recovered"
  | "post-success"
  | "unposted-reminder"
  | "draft-ready"
  | "post-due";

export interface MailMessage {
  readonly messageId?: string;
  readonly kind: MailKind;
  readonly to: string;
  readonly subject: string;
  readonly body: string;
  readonly createdAt: IsoTimestamp;
}

export interface Mailer {
  send(message: MailMessage): Promise<void>;
}
