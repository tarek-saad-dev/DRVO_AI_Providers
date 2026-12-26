import { Router } from 'express';
import { chatgptQueue } from '../providers/chatgpt/chatgpt.service.js';
import {
  deepseekQueue,
  isDeepSeekSessionConfigured
} from '../providers/deepseek/deepseek.service.js';

const router = Router();

router.get('/', (_req, res) => {
  res.json({
    service: 'DRVO_AI_Providers',
    status: 'running',
    providers: ['chatgpt', 'deepseek'],
    endpoints: {
      health: 'GET /health',
      chatgptSelectors: 'GET /api/v1/chatgpt/selectors',
      chatgptChat: 'POST /api/v1/chatgpt/chat',
      deepseekSelectors: 'GET /api/v1/deepseek/selectors',
      deepseekChat: 'POST /api/v1/deepseek/chat'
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
    queue: {
      chatgpt: chatgptQueue.stats(),
      deepseek: deepseekQueue.stats()
    }
  });
});

export default router;
