#!/usr/bin/env node
/**
 * DRVO AI Providers — 24-Hour Gradual Stability & Soak Monitor
 *
 * Safe for production VPS: probes /health (RAM, CPU, disk, queue, circuits, warm tabs)
 * and sends lightweight rotating canary prompts at a gentle interval (default every 10 min)
 * so rate limits and VPS services are never stressed.
 *
 * Usage on VPS (run in background via PM2 or nohup):
 *   node benchmarks/soak-24h.mjs --base-url http://127.0.0.1:3055 --hours 24 --interval-min 10
 */
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

function parseArgs(argv) {
  const cfg = {
    baseUrl: 'http://127.0.0.1:3055',
    hours: 24,
    intervalMin: 10,
    providers: ['groq', 'gemini', 'deepseek', 'qwen', 'gemini-web', 'chatgpt']
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--base-url') cfg.baseUrl = argv[++i];
    else if (a === '--hours') cfg.hours = Math.max(0.05, Number(argv[++i]) || 24);
    else if (a === '--interval-min') cfg.intervalMin = Math.max(0.5, Number(argv[++i]) || 10);
    else if (a === '--providers') cfg.providers = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
  }
  return cfg;
}

const cfg = parseArgs(process.argv.slice(2));
const outDir = path.resolve(process.cwd(), 'benchmarks', 'results');
fs.mkdirSync(outDir, { recursive: true });
const logPath = path.join(outDir, 'soak-24h.jsonl');
const reportPath = path.join(outDir, 'soak-24h-summary.json');

function readDiskUsagePct() {
  try {
    if (process.platform === 'linux') {
      const out = execSync("df -P / | awk 'NR==2 {print $5}'", { encoding: 'utf8' }).trim();
      return Number.parseInt(out.replace('%', ''), 10);
    }
  } catch {}
  return null;
}

async function runCycle(cycleIdx) {
  const provider = cfg.providers[cycleIdx % cfg.providers.length];
  const health = await fetch(`${cfg.baseUrl}/health`).then((r) => r.json()).catch((e) => ({ error: e.message }));

  // Adaptive Background Throttling: defer P4 soak probe if VPS CPU PSI is elevated or interactive queue is active
  const cpuPsi10 = health?.system?.psi?.cpu?.someAvg10 ?? 0;
  const activeQueue = health?.queue?.active ?? 0;
  if (cpuPsi10 > 20 || activeQueue > 0) {
    const deferredRecord = {
      ts: new Date().toISOString(),
      cycle: cycleIdx + 1,
      provider,
      ok: true,
      deferred: true,
      deferReason: cpuPsi10 > 20 ? `cpu_psi_${cpuPsi10}` : `active_queue_${activeQueue}`,
      http: 0,
      ms: 0,
      diskPct: readDiskUsagePct(),
      system: health.system || null,
      openCircuits: health.circuits?.openCount ?? null
    };
    fs.appendFileSync(logPath, JSON.stringify(deferredRecord) + '\n', 'utf8');
    console.log(`[soak #${deferredRecord.cycle}] DEFERRED (${deferredRecord.deferReason}) to protect interactive P0/P1 traffic`);
    return deferredRecord;
  }

  const t0 = Date.now();
  let ok = false;
  let http = 0;
  let error = null;
  let transport = null;

  try {
    const res = await fetch(`${cfg.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-DRVO-Priority': 'P4'
      },
      body: JSON.stringify({
        model: provider,
        priority: 'P4',
        timeout_ms: 45000,
        messages: [{ role: 'user', content: 'Reply OK.' }]
      })
    });
    http = res.status;
    transport = res.headers.get('x-drvo-transport');
    const json = await res.json().catch(() => ({}));
    ok = res.ok && Boolean(json?.choices?.[0]?.message?.content);
    error = ok ? null : json?.error?.message || `HTTP ${http}`;
  } catch (err) {
    error = err.message;
  }

  const record = {
    ts: new Date().toISOString(),
    cycle: cycleIdx + 1,
    provider,
    ok,
    http,
    ms: Date.now() - t0,
    transport,
    error,
    diskPct: readDiskUsagePct(),
    system: health.system || null,
    queue: health.queue || null,
    openCircuits: health.circuits?.openCount ?? null,
    chromeConnected: health.realChrome?.connected ?? null
  };

  fs.appendFileSync(logPath, JSON.stringify(record) + '\n', 'utf8');
  console.log(
    `[soak #${record.cycle}] ${provider} ${ok ? 'OK' : 'FAIL'} ${record.ms}ms | rss=${record.system?.rssMb ?? '-'}MB | load=${record.system?.cpuLoad1m ?? '-'} | disk=${record.diskPct ?? '-'}%`
  );
  return record;
}

async function main() {
  const totalCycles = Math.max(1, Math.round((cfg.hours * 60) / cfg.intervalMin));
  console.log(`Starting DRVO ${cfg.hours}h Soak Test (${totalCycles} cycles, every ${cfg.intervalMin}m) -> ${logPath}`);

  const records = [];
  for (let i = 0; i < totalCycles; i += 1) {
    records.push(await runCycle(i));

    // Update running summary after every cycle so partial progress is always preserved
    const okCount = records.filter((r) => r.ok).length;
    const rssSeries = records.map((r) => r.system?.rssMb).filter((v) => typeof v === 'number');
    const summary = {
      startedAt: records[0]?.ts,
      updatedAt: new Date().toISOString(),
      targetHours: cfg.hours,
      completedCycles: records.length,
      plannedCycles: totalCycles,
      successRatePct: Number(((okCount / records.length) * 100).toFixed(1)),
      failedCount: records.length - okCount,
      rssStartMb: rssSeries[0] ?? null,
      rssLatestMb: rssSeries[rssSeries.length - 1] ?? null,
      rssPeakMb: rssSeries.length ? Math.max(...rssSeries) : null,
      diskStartPct: records[0]?.diskPct ?? null,
      diskLatestPct: records[records.length - 1]?.diskPct ?? null
    };
    fs.writeFileSync(reportPath, JSON.stringify(summary, null, 2), 'utf8');

    if (i < totalCycles - 1) {
      await new Promise((r) => setTimeout(r, cfg.intervalMin * 60 * 1000));
    }
  }

  console.log(`Soak test complete -> ${reportPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
