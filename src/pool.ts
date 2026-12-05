// Ahmet Akif, STUDENT_NUMBER

/**
 * Generic async connection/resource pool with FIFO waiting queue.
 * Ensures at most `items.length` concurrent borrowers at a time.
 */
export class Pool<T> {
  #idle: T[];
  #waiting: ((item: T) => void)[] = [];

  constructor(items: T[]) {
    if (items.length === 0) {
      throw new Error("Pool requires at least one item");
    }
    this.#idle = [...items];
  }

  /** Borrow an idle item, or wait in FIFO order until one is released. */
  acquire(): Promise<T> {
    const item = this.#idle.pop();
    if (item !== undefined) return Promise.resolve(item);
    return new Promise((resolve) => this.#waiting.push(resolve));
  }

  /** Return an item to the next waiting caller, or back to the idle list. */
  release(item: T): void {
    const next = this.#waiting.shift();
    if (next) next(item);
    else this.#idle.push(item);
  }

  /** Run `fn` with a borrowed item, always releasing it in `finally`. */
  async use<R>(fn: (item: T) => Promise<R>): Promise<R> {
    const item = await this.acquire();
    try {
      return await fn(item);
    } finally {
      this.release(item);
    }
  }
}
