/**
 * Adaptive Priority + Aging ConcurrencyQueue (P0..P4).
 * - P0: Critical incident / owner override (reserved for authorized callers)
 * - P1: Interactive user / live customer waiting
 * - P2: Active task with near deadline (default)
 * - P3: Normal background task
 * - P4: Low-priority maintenance / benchmarks
 *
 * Priority Aging prevents starvation: every `agingIntervalMs` (default 15s) spent waiting,
 * a queued task's effective priority improves by 1 level (up to P1).
 */
export function normalizePriority(raw, { allowCritical = false } = {}) {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const clamped = Math.max(allowCritical ? 0 : 1, Math.min(4, Math.round(raw)));
    return clamped;
  }
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'p0' || s === 'critical') return allowCritical ? 0 : 1;
  if (s === 'p1' || s === 'interactive' || s === 'high') return 1;
  if (s === 'p2' || s === 'normal' || s === 'deadline') return 2;
  if (s === 'p3' || s === 'background' || s === 'low') return 3;
  if (s === 'p4' || s === 'batch' || s === 'benchmark') return 4;
  return 2;
}

export class ConcurrencyQueue {
  constructor(maxConcurrent = 2, { agingIntervalMs = 15000 } = {}) {
    this.maxConcurrent = Math.max(1, maxConcurrent);
    this.agingIntervalMs = Math.max(1000, agingIntervalMs);
    this.activeCount = 0;
    this.pending = [];
    this.seq = 0;
  }

  stats() {
    const byPriority = { P0: 0, P1: 0, P2: 0, P3: 0, P4: 0 };
    for (const item of this.pending) {
      byPriority[`P${item.priority}`] = (byPriority[`P${item.priority}`] || 0) + 1;
    }
    return {
      maxConcurrent: this.maxConcurrent,
      active: this.activeCount,
      queued: this.pending.length,
      byPriority
    };
  }

  run(taskFn, options = {}) {
    const priority = normalizePriority(options.priority, { allowCritical: Boolean(options.allowCritical) });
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
        this.pending.push({
          execute,
          priority,
          enqueuedAt: Date.now(),
          seq: ++this.seq
        });
      }
    });
  }

  _effectivePriority(item, now) {
    if (item.priority <= 1) return item.priority;
    const waited = Math.max(0, now - item.enqueuedAt);
    const boost = Math.floor(waited / this.agingIntervalMs);
    return Math.max(1, item.priority - boost);
  }

  _next() {
    if (this.activeCount >= this.maxConcurrent || this.pending.length === 0) return;
    const now = Date.now();
    let bestIdx = 0;
    let bestEff = this._effectivePriority(this.pending[0], now);

    for (let i = 1; i < this.pending.length; i += 1) {
      const eff = this._effectivePriority(this.pending[i], now);
      if (eff < bestEff || (eff === bestEff && this.pending[i].seq < this.pending[bestIdx].seq)) {
        bestEff = eff;
        bestIdx = i;
      }
    }

    const [nextItem] = this.pending.splice(bestIdx, 1);
    nextItem.execute();
  }
}
