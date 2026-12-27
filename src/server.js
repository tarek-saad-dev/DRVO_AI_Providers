import { createApp } from './app.js';
import { env } from './config/env.js';
import { closeAllSharedBrowsers } from './utils/browserPool.js';
import { disconnectRealChrome } from './utils/realChromePool.js';

const app = createApp();

const server = app.listen(env.port, env.host, () => {
  console.log(
    `[DRVO_AI_Providers] Listening on http://${env.host}:${env.port} (env=${env.nodeEnv}, headless=${env.playwrightHeadless}, maxConcurrent=${env.maxConcurrentJobs}, warmChrome=${env.realChromeCdpUrl ? 'enabled' : 'off'})`
  );
});

async function shutdown(signal) {
  console.log(`[DRVO_AI_Providers] Received ${signal}, shutting down gracefully...`);
  await Promise.all([
    closeAllSharedBrowsers().catch(() => {}),
    disconnectRealChrome().catch(() => {})
  ]);
  server.close(() => {
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
