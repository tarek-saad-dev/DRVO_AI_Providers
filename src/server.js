import { createApp } from './app.js';
import { env } from './config/env.js';
import { closeAllSharedBrowsers } from './utils/browserPool.js';

const app = createApp();

const server = app.listen(env.port, env.host, () => {
  console.log(
    `[DRVO_AI_Providers] Listening on http://${env.host}:${env.port} (env=${env.nodeEnv}, headless=${env.playwrightHeadless}, maxConcurrent=${env.maxConcurrentJobs})`
  );
});

async function shutdown(signal) {
  console.log(`[DRVO_AI_Providers] Received ${signal}, shutting down gracefully...`);
  await closeAllSharedBrowsers().catch(() => {});
  server.close(() => {
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
