import path from 'node:path';
import cors from 'cors';
import express from 'express';
import morgan from 'morgan';
import { env } from './config/env.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import authConsoleRoutes from './routes/authConsole.routes.js';
import braveRoutes from './routes/brave.routes.js';
import chatgptRoutes from './routes/chatgpt.routes.js';
import deepaiRoutes from './routes/deepai.routes.js';
import deepseekRoutes from './routes/deepseek.routes.js';
import duckaiRoutes from './routes/duckai.routes.js';
import easemateRoutes from './routes/easemate.routes.js';
import grepkitRoutes from './routes/grepkit.routes.js';
import healthRoutes from './routes/health.routes.js';
import iaskRoutes from './routes/iask.routes.js';
import lumoRoutes from './routes/lumo.routes.js';
import openaiRoutes from './routes/openai.routes.js';
import pipelineRoutes from './routes/pipeline.routes.js';
import plaiRoutes from './routes/plai.routes.js';
import qwenRoutes from './routes/qwen.routes.js';
import talkaiRoutes from './routes/talkai.routes.js';
import unifiedRoutes from './routes/unified.routes.js';
import zaiRoutes from './routes/zai.routes.js';

export function createApp() {
  const app = express();

  app.set('trust proxy', 1);
  app.use(cors());
  app.use(morgan(env.nodeEnv === 'production' ? 'combined' : 'dev'));
  app.use(express.json({ limit: env.jsonBodyLimit }));
  app.use(express.urlencoded({ extended: true, limit: env.jsonBodyLimit }));

  // Interactive Playground UI
  app.use('/playground', express.static(path.resolve(process.cwd(), 'public')));

  // Core & health endpoints
  app.use('/', healthRoutes);

  // Standard OpenAI-Compatible Inference Gateway (mounted at both /v1 and /api/v1 for Instinct ProviderHub compatibility)
  app.use('/v1', openaiRoutes);
  app.use('/api/v1', openaiRoutes);

  // Admin Auth Console API (Real Chrome Warm-Tab Pool & Human Takeover)
  app.use('/api/v1/auth-console', authConsoleRoutes);

  // Unified multi-provider router & collaborative pipelines
  app.use('/api/v1', unifiedRoutes);
  app.use('/api/v1', pipelineRoutes);

  // Provider-specific endpoints
  app.use('/api/v1/chatgpt', chatgptRoutes);
  app.use('/api/v1/zai', zaiRoutes);
  app.use('/api/v1/lumo', lumoRoutes);
  app.use('/api/v1/deepseek', deepseekRoutes);
  app.use('/api/v1/grepkit', grepkitRoutes);
  app.use('/api/v1/plai', plaiRoutes);
  app.use('/api/v1/iask', iaskRoutes);
  app.use('/api/v1/brave', braveRoutes);
  app.use('/api/v1/talkai', talkaiRoutes);
  app.use('/api/v1/easemate', easemateRoutes);
  app.use('/api/v1/deepai', deepaiRoutes);
  app.use('/api/v1/duckai', duckaiRoutes);
  app.use('/api/v1/qwen', qwenRoutes);

  // Short alias for backwards compatibility (ChatGPT default)
  app.use('/api', chatgptRoutes);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
