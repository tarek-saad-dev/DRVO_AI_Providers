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

router.get('/', (_req, res) => {
  res.json({
    service: 'DRVO_AI_Providers',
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
    uptimeSeconds: Math.round(process.uptime()),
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
        turns: t.turns
      }))
    },
    circuits: {
      openCount: openCircuits
    },
    queue: globalBrowserQueue.stats()
  });
});

export default router;
