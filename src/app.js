import cors from 'cors';
import express from 'express';
import morgan from 'morgan';
import { env } from './config/env.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import chatgptRoutes from './routes/chatgpt.routes.js';
import deepseekRoutes from './routes/deepseek.routes.js';
import healthRoutes from './routes/health.routes.js';

export function createApp() {
  const app = express();

  app.set('trust proxy', 1);
  app.use(cors());
  app.use(morgan(env.nodeEnv === 'production' ? 'combined' : 'dev'));
  app.use(express.json({ limit: env.jsonBodyLimit }));
  app.use(express.urlencoded({ extended: true, limit: env.jsonBodyLimit }));

  // Core & health endpoints
  app.use('/', healthRoutes);

  // Versioned provider endpoints
  app.use('/api/v1/chatgpt', chatgptRoutes);
  app.use('/api/v1/deepseek', deepseekRoutes);

  // Short aliases for backwards compatibility (ChatGPT default)
  app.use('/api', chatgptRoutes);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
