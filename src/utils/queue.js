/**
 * Lightweight in-memory concurrency queue to prevent spawning too many
 * Chromium instances simultaneously on a VPS.
 */
export class ConcurrencyQueue {
  constructor(maxConcurrent = 2) {
    this.maxConcurrent = Math.max(1, maxConcurrent);
    this.activeCount = 0;
    this.pending = [];
  }

  stats() {
    return {
      maxConcurrent: this.maxConcurrent,
      active: this.activeCount,
      queued: this.pending.length
    };
  }

  run(taskFn) {
    return new Promise((resolve, reject) => {
      const execute = async () => {
        this.activeCount += 1;
        try {
          const result = await taskFn();
          resolve(result);
        } catch (err) {
          reject(err);
        } finally {
          this.activeCount -= 1;
          this._next();
        }
      };

      if (this.activeCount < this.maxConcurrent) {
        execute();
      } else {
        this.pending.push(execute);
      }
    });
  }

  _next() {
    if (this.activeCount < this.maxConcurrent && this.pending.length > 0) {
      const nextTask = this.pending.shift();
      nextTask();
    }
  }
}
