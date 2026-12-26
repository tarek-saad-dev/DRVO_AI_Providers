import { Router } from 'express';
import { env } from '../config/env.js';
import { isDeepSeekSessionConfigured } from '../providers/deepseek/deepseek.service.js';
import { globalBrowserQueue } from '../utils/browserQueue.js';

const router = Router();

router.get('/', (_req, res) => {
  res.json({
    service: 'DRVO_AI_Providers',
    status: 'running',
    providers: ['chatgpt', 'zai', 'lumo', 'deepseek', 'grepkit', 'plai', 'iask', 'deepai', 'duckai'],
    fallbackOrder: env.fallbackOrder,
    endpoints: {
      playground: 'GET /playground',
      health: 'GET /health',
      providers: 'GET /api/v1/providers',
      unifiedChat: 'POST /api/v1/chat',
      chatgptChat: 'POST /api/v1/chatgpt/chat',
      zaiChat: 'POST /api/v1/zai/chat',
      lumoChat: 'POST /api/v1/lumo/chat',
      deepseekChat: 'POST /api/v1/deepseek/chat',
      grepkitChat: 'POST /api/v1/grepkit/chat',
      plaiChat: 'POST /api/v1/plai/chat',
      iaskChat: 'POST /api/v1/iask/chat',
      deepaiChat: 'POST /api/v1/deepai/chat',
      duckaiChat: 'POST /api/v1/duckai/chat'
    }
  });
});

router.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    service: 'DRVO_AI_Providers',
    uptimeSeconds: Math.round(process.uptime()),
    sessions: {
      deepseekConfigured: isDeepSeekSessionConfigured()
    },
    queue: globalBrowserQueue.stats()
  });
});

export default router;
