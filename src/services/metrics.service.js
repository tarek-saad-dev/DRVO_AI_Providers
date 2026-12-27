import fs from 'node:fs';
import path from 'node:path';

const METRICS_FILE = path.resolve(process.cwd(), 'data', 'metrics.json');

let store = loadMetrics();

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

  const m = store[provider];
  m.runs += 1;
  if (ok) {
    m.successes += 1;
    m.totalDurationMs += durationMs;
    m.minDurationMs = m.minDurationMs === null ? durationMs : Math.min(m.minDurationMs, durationMs);
    m.totalChars += chars;
    m.lastSuccessAt = new Date().toISOString();
  } else {
    m.failures += 1;
    m.lastErrorAt = new Date().toISOString();
    m.lastError = String(error || 'Unknown error').slice(0, 180);
  }

  persistMetrics();
}

export function getProviderMetricsSummary() {
  const out = {};
  for (const [name, m] of Object.entries(store)) {
    const avgSec = m.successes > 0 ? Number((m.totalDurationMs / m.successes / 1000).toFixed(2)) : null;
    const minSec = m.minDurationMs !== null ? Number((m.minDurationMs / 1000).toFixed(2)) : null;
    const successRate = m.runs > 0 ? Math.round((m.successes / m.runs) * 100) : null;
    out[name] = {
      runs: m.runs,
      successes: m.successes,
      failures: m.failures,
      successRate,
      avgSec,
      minSec,
      avgChars: m.successes > 0 ? Math.round(m.totalChars / m.successes) : 0,
      lastSuccessAt: m.lastSuccessAt,
      lastError: m.lastError
    };
  }
  return out;
}

export function resetProviderMetrics() {
  store = {};
  persistMetrics();
}
