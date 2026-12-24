/** In-process coordination. Enough here, because the API runs as a single instance. */

/** Runs jobs with the same key one after another. */
export class KeyedLock {
  private readonly tails = new Map<string, Promise<unknown>>();

  run<T>(key: string, job: () => Promise<T>): Promise<T> {
    const before = this.tails.get(key) ?? Promise.resolve();
    const mine = before.then(job, job);
    const tail = mine.catch(() => undefined).finally(() => this.tails.get(key) === tail && this.tails.delete(key));
    this.tails.set(key, tail);
    return mine;
  }
}

/** Runs at most `size` jobs at once; the rest wait in order. */
export class Slots {
  private readonly line: Array<() => void> = [];

  constructor(private free: number) {}

  async run<T>(job: () => Promise<T>): Promise<T> {
    if (this.free > 0) this.free--;
    else await new Promise<void>((go) => this.line.push(go));
    try {
      return await job();
    } finally {
      const next = this.line.shift();
      if (next) next();
      else this.free++;
    }
  }
}
