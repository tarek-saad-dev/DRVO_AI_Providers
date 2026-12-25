import { Router } from 'express';
import { chatgptQueue } from '../providers/chatgpt/chatgpt.service.js';

const router = Router();

router.get('/', (_req, res) => {
  res.json({
    service: 'DRVO_AI_Providers',
    status: 'running',
    providers: ['chatgpt'],
    endpoints: {
      health: 'GET /health',
      chatgptSelectors: 'GET /api/v1/chatgpt/selectors',
      chatgptChat: 'POST /api/v1/chatgpt/chat'
    }
  });
});

router.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    service: 'DRVO_AI_Providers',
    uptimeSeconds: Math.round(process.uptime()),
    queue: {
      chatgpt: chatgptQueue.stats()
    }
  });
});

export default router;
