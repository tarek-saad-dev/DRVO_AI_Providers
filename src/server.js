import { createApp } from './app.js';
import { env } from './config/env.js';

const app = createApp();

const server = app.listen(env.port, env.host, () => {
  console.log(
    `[DRVO_AI_Providers] Listening on http://${env.host}:${env.port} (env=${env.nodeEnv}, headless=${env.playwrightHeadless}, maxConcurrent=${env.maxConcurrentJobs})`
  );
});

function shutdown(signal) {
  console.log(`[DRVO_AI_Providers] Received ${signal}, shutting down gracefully...`);
  server.close(() => {
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
