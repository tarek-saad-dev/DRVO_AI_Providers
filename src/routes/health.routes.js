import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { Router } from 'express';
import { getCapabilitySnapshot } from '../config/capabilities.js';
import { env } from '../config/env.js';
import { isDeepSeekSessionConfigured } from '../providers/deepseek/deepseek.service.js';
import { isQwenSessionConfigured } from '../providers/qwen/qwen.service.js';
import { globalBrowserQueue } from '../utils/browserQueue.js';
import { getAllCircuitStates, getAllQuotaStates } from '../utils/circuitBreaker.js';
import {
  isRealChromeConfigured,
  isRealChromeConnected,
  isTakeoverActive
} from '../utils/realChromePool.js';
import { getAllWarmTabStatuses } from '../utils/warmTabPool.js';

const router = Router();

const RUNNING_SHA = (() => {
  if (process.env.GIT_SHA) return process.env.GIT_SHA.trim();
  try {
    return execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString('utf8')
      .trim();
  } catch {
    return 'unknown';
  }
})();

function readLinuxPsiFile(filePath) {
  try {
    if (process.platform !== 'linux' || !fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    const someMatch = raw.match(/^some\s+avg10=([\d.]+)\s+avg60=([\d.]+)/m);
    const fullMatch = raw.match(/^full\s+avg10=([\d.]+)\s+avg60=([\d.]+)/m);
    return {
      someAvg10: someMatch ? Number(someMatch[1]) : 0,
      someAvg60: someMatch ? Number(someMatch[2]) : 0,
      fullAvg10: fullMatch ? Number(fullMatch[1]) : 0
    };
  } catch {
    return null;
  }
}

function getSystemTelemetry() {
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = totalMem - freeMem;
  const mem = process.memoryUsage();
  const loads = os.loadavg();
  const psiCpu = readLinuxPsiFile('/proc/pressure/cpu');
  const psiIo = readLinuxPsiFile('/proc/pressure/io');
  const psiMem = readLinuxPsiFile('/proc/pressure/memory');

  return {
    cpuCores: os.cpus().length,
    cpuLoad1m: Number((loads[0] || 0).toFixed(2)),
    cpuLoad5m: Number((loads[1] || 0).toFixed(2)),
    ramTotalMb: Math.round(totalMem / (1024 * 1024)),
    ramUsedMb: Math.round(usedMem / (1024 * 1024)),
    ramFreeMb: Math.round(freeMem / (1024 * 1024)),
    ramUsagePct: Number(((usedMem / totalMem) * 100).toFixed(1)),
    rssMb: Math.round(mem.rss / (1024 * 1024)),
    heapUsedMb: Math.round(mem.heapUsed / (1024 * 1024)),
    psi: psiCpu || psiIo || psiMem ? { cpu: psiCpu, io: psiIo, memory: psiMem } : null
  };
}

router.get('/', (_req, res) => {
  res.json({
    service: 'DRVO_AI_Providers',
    engineVersion: 'v3',
    status: 'running',
    fallbackOrder: env.fallbackOrder,
    endpoints: {
      playground: 'GET /playground',
      authConsole: 'GET /playground/auth-console.html',
      openaiChatCompletions: 'POST /v1/chat/completions',
      openaiModels: 'GET /v1/models',
      health: 'GET /health',
      providers: 'GET /api/v1/providers',
      roles: 'GET /api/v1/roles',
      metrics: 'GET /api/v1/metrics',
      pipelines: 'POST /api/v1/pipeline',
      unifiedChat: 'POST /api/v1/chat'
    }
  });
});

router.get('/health', (_req, res) => {
  const circuits = getAllCircuitStates();
  const circuitList = Object.values(circuits);
  const openCircuits = circuitList.filter((c) => c.status === 'OPEN').length;
  const rateLimitedCount = circuitList.filter((c) => c.status === 'RATE_LIMITED').length;
  const needsAuthCount = circuitList.filter((c) => c.status === 'NEEDS_AUTH').length;
  const challengeCount = circuitList.filter((c) => c.status === 'CHALLENGE').length;

  res.json({
    status: 'ok',
    service: 'DRVO_AI_Providers',
    engineVersion: 'v3.5',
    runningSha: RUNNING_SHA,
    uptimeSeconds: Math.round(process.uptime()),
    system: getSystemTelemetry(),
    sessions: {
      deepseekConfigured: isDeepSeekSessionConfigured(),
      qwenConfigured: isQwenSessionConfigured()
    },
    realChrome: {
      configured: isRealChromeConfigured(),
      connected: isRealChromeConnected(),
      takeoverActive: isTakeoverActive(),
      warmTabs: getAllWarmTabStatuses().map((t) => ({
        name: t.name,
        status: t.status,
        turns: t.turns,
        isFreshReady: t.isFreshReady
      }))
    },
    circuits: {
      openCount: openCircuits,
      rateLimitedCount,
      needsAuthCount,
      challengeCount
    },
    quotas: getAllQuotaStates(),
    capabilitiesSummary: {
      lastDiscoveryAt: getCapabilitySnapshot().lastDiscoveryAt,
      deprecatedModelsCount: Object.keys(getCapabilitySnapshot().deprecatedModels).length,
      discoveredModelsCount: getCapabilitySnapshot().discoveredModelsCount
    },
    queue: globalBrowserQueue.stats()
  });
});

router.get('/api/v1/capabilities', (_req, res) => {
  res.json({
    ok: true,
    runningSha: RUNNING_SHA,
    ...getCapabilitySnapshot(),
    quotas: getAllQuotaStates(),
    circuits: getAllCircuitStates()
  });
});

export default router;
