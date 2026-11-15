import { setTimeout as delay } from "node:timers/promises";
import type { Clock } from "../ports/clock.ts";

export class SystemClock implements Clock {
  now(): Date {
    return new Date();
  }

  async sleep(milliseconds: number): Promise<void> {
    await delay(milliseconds);
  }
}

/** 测试用：时间可控、sleep 不真正等待，并能断言调度器实际请求了多长的退避。 */
export class FixedClock implements Clock {
  #current: Date;
  readonly #sleeps: number[] = [];

  constructor(start: Date) {
    this.#current = new Date(start.getTime());
  }

  now(): Date {
    return new Date(this.#current.getTime());
  }

  async sleep(milliseconds: number): Promise<void> {
    this.#sleeps.push(milliseconds);
    this.#current = new Date(this.#current.getTime() + milliseconds);
  }

  advance(milliseconds: number): void {
    this.#current = new Date(this.#current.getTime() + milliseconds);
  }

  sleeps(): readonly number[] {
    return [...this.#sleeps];
  }
}
