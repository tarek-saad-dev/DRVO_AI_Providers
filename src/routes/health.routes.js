import os from 'node:os';
import { Router } from 'express';
import { env } from '../config/env.js';
import { isDeepSeekSessionConfigured } from '../providers/deepseek/deepseek.service.js';
import { isQwenSessionConfigured } from '../providers/qwen/qwen.service.js';
import { globalBrowserQueue } from '../utils/browserQueue.js';
import { getAllCircuitStates } from '../utils/circuitBreaker.js';
import {
  isRealChromeConfigured,
  isRealChromeConnected,
  isTakeoverActive
} from '../utils/realChromePool.js';
import { getAllWarmTabStatuses } from '../utils/warmTabPool.js';

const router = Router();

function getSystemTelemetry() {
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = totalMem - freeMem;
  const mem = process.memoryUsage();
  const loads = os.loadavg();

  return {
    cpuCores: os.cpus().length,
    cpuLoad1m: Number((loads[0] || 0).toFixed(2)),
    cpuLoad5m: Number((loads[1] || 0).toFixed(2)),
    ramTotalMb: Math.round(totalMem / (1024 * 1024)),
    ramUsedMb: Math.round(usedMem / (1024 * 1024)),
    ramFreeMb: Math.round(freeMem / (1024 * 1024)),
    ramUsagePct: Number(((usedMem / totalMem) * 100).toFixed(1)),
    rssMb: Math.round(mem.rss / (1024 * 1024)),
    heapUsedMb: Math.round(mem.heapUsed / (1024 * 1024))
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
  const openCircuits = Object.values(circuits).filter((c) => c.status === 'OPEN').length;

  res.json({
    status: 'ok',
    service: 'DRVO_AI_Providers',
    engineVersion: 'v3',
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
      openCount: openCircuits
    },
    queue: globalBrowserQueue.stats()
  });
});

export default router;
