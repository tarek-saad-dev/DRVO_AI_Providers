import fs from 'node:fs';
import path from 'node:path';

const METRICS_FILE = path.resolve(process.cwd(), 'data', 'metrics.json');
const MAX_WINDOW = 30;

let store = loadMetrics();
// Rolling in-memory window for live P50/P95 & recent success rate routing
const recentWindows = new Map();

function loadMetrics() {
  try {
    if (fs.existsSync(METRICS_FILE)) {
      return JSON.parse(fs.readFileSync(METRICS_FILE, 'utf8'));
    }
  } catch {
    // Ignore corrupt file and start fresh
  }
  return {};
}

function persistMetrics() {
  try {
    fs.mkdirSync(path.dirname(METRICS_FILE), { recursive: true });
    fs.writeFileSync(METRICS_FILE, JSON.stringify(store, null, 2));
  } catch {
    // Non-fatal
  }
}

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const idx = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, Math.min(sorted.length - 1, idx))];
}

export function recordProviderMetric({ provider, ok, durationMs, chars = 0, error = null }) {
  if (!provider) return;
  if (!store[provider]) {
    store[provider] = {
      runs: 0,
      successes: 0,
      failures: 0,
      totalDurationMs: 0,
      minDurationMs: null,
      totalChars: 0,
      lastSuccessAt: null,
      lastErrorAt: null,
      lastError: null
    };
  }

  const nowIso = new Date().toISOString();
  const safeDuration = Math.max(0, Math.round(Number(durationMs) || 0));
  const m = store[provider];
  m.runs += 1;
  if (ok) {
    m.successes += 1;
    m.totalDurationMs += safeDuration;
    m.minDurationMs = m.minDurationMs === null ? safeDuration : Math.min(m.minDurationMs, safeDuration);
    m.totalChars += chars;
    m.lastSuccessAt = nowIso;
  } else {
    m.failures += 1;
    m.lastErrorAt = nowIso;
    m.lastError = String(error || 'Unknown error').slice(0, 180);
  }

  const win = recentWindows.get(provider) || [];
  win.push({ ok: Boolean(ok), durationMs: safeDuration, at: Date.now() });
  if (win.length > MAX_WINDOW) win.splice(0, win.length - MAX_WINDOW);
  recentWindows.set(provider, win);

  persistMetrics();
}

/**
 * Returns rolling live latency (P50 / P95) and recent success rate for Latency-Aware Routing.
 */
export function getProviderLiveStats(provider) {
  const win = recentWindows.get(provider) || [];
  const total = win.length;
  const okItems = win.filter((x) => x.ok);
  const durations = okItems.map((x) => x.durationMs).sort((a, b) => a - b);
  const persisted = store[provider];

  if (total === 0) {
    const avgMs =
      persisted && persisted.successes > 0
        ? Math.round(persisted.totalDurationMs / persisted.successes)
        : null;
    const rate =
      persisted && persisted.runs > 0
        ? Number((persisted.successes / persisted.runs).toFixed(3))
        : null;
    return {
      samples: 0,
      recentSuccessRate: rate,
      p50Ms: avgMs,
      p95Ms: avgMs !== null ? Math.round(avgMs * 1.4) : null,
      avgMs
    };
  }

  const avgMs = durations.length
    ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length)
    : null;
  return {
    samples: total,
    recentSuccessRate: Number((okItems.length / total).toFixed(3)),
    p50Ms: percentile(durations, 50),
    p95Ms: percentile(durations, 95),
    avgMs
  };
}

export function getProviderMetricsSummary() {
  const out = {};
  for (const [name, m] of Object.entries(store)) {
    const live = getProviderLiveStats(name);
    const avgSec = m.successes > 0 ? Number((m.totalDurationMs / m.successes / 1000).toFixed(2)) : null;
    const minSec = m.minDurationMs !== null ? Number((m.minDurationMs / 1000).toFixed(2)) : null;
    const successRate = m.runs > 0 ? Math.round((m.successes / m.runs) * 100) : null;
    out[name] = {
      runs: m.runs,
      successes: m.successes,
      failures: m.failures,
      successRate,
      recentSuccessRate: live.recentSuccessRate !== null ? Math.round(live.recentSuccessRate * 100) : null,
      avgSec,
      minSec,
      p50Ms: live.p50Ms,
      p95Ms: live.p95Ms,
      avgChars: m.successes > 0 ? Math.round(m.totalChars / m.successes) : 0,
      lastSuccessAt: m.lastSuccessAt,
      lastError: m.lastError
    };
  }
  return out;
}

export function resetProviderMetrics() {
  store = {};
  recentWindows.clear();
  persistMetrics();
}
