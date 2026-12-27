import { Router } from 'express';
import { env } from '../config/env.js';
import { WARM_PROVIDER_CONFIGS } from '../providers/warm/warmProviders.js';
import { getAllCircuitStates, resetProviderCircuit } from '../utils/circuitBreaker.js';
import {
  finishHumanTakeover,
  probeRealChromeHealth,
  startHumanTakeover
} from '../utils/realChromePool.js';
import {
  getAllWarmTabStatuses,
  probeAllWarmTabsAfterTakeover,
  recycleWarmTab,
  warmupProviderTab
} from '../utils/warmTabPool.js';

const router = Router();

/**
 * Protects Admin Auth Console endpoints when AUTH_CONSOLE_TOKEN is set in .env.
 * Always set AUTH_CONSOLE_TOKEN in production!
 */
function requireAuthConsoleToken(req, res, next) {
  const configuredToken = env.authConsoleToken;
  if (!configuredToken) {
    return res.status(503).json({
      ok: false,
      error:
        'Auth Console is locked because AUTH_CONSOLE_TOKEN is not set in .env. Add AUTH_CONSOLE_TOKEN=<strong-secret> to .env and restart.'
    });
  }

  const headerAuth = String(req.headers.authorization || '');
  const bearer = headerAuth.toLowerCase().startsWith('bearer ') ? headerAuth.slice(7).trim() : '';
  const token = bearer || String(req.headers['x-auth-token'] || req.query.token || '').trim();

  if (!token || token !== configuredToken) {
    return res.status(401).json({
      ok: false,
      error: 'Unauthorized. Provide valid AUTH_CONSOLE_TOKEN in Authorization or x-auth-token header.'
    });
  }

  return next();
}

router.use(requireAuthConsoleToken);

router.get('/status', async (_req, res, next) => {
  try {
    const chrome = await probeRealChromeHealth();
    res.json({
      ok: true,
      chrome,
      tabs: getAllWarmTabStatuses(),
      circuits: getAllCircuitStates(),
      providers: Object.values(WARM_PROVIDER_CONFIGS).map((c) => ({
        name: c.name,
        label: c.label,
        url: c.url,
        supportsImages: c.supportsImages,
        enabled: env.warmTabProviders.includes(c.name)
      }))
    });
  } catch (err) {
    next(err);
  }
});

router.post('/takeover/start', async (req, res, next) => {
  try {
    const providerName = String(req.body?.provider || '').trim().toLowerCase();
    const customUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    const targetUrl =
      customUrl || (providerName && WARM_PROVIDER_CONFIGS[providerName]?.url) || null;

    const state = await startHumanTakeover(targetUrl);
    res.json({
      ok: true,
      message: 'Human Takeover active ("المتصفح معاك"). Warm-tab automation paused safely.',
      ...state
    });
  } catch (err) {
    next(err);
  }
});

router.post('/takeover/finish', async (_req, res, next) => {
  try {
    const resumed = finishHumanTakeover();
    const tabs = await probeAllWarmTabsAfterTakeover();
    // Reset circuits for tabs that are now IDLE_WARM
    for (const tab of tabs) {
      if (tab.status === 'IDLE_WARM') {
        resetProviderCircuit(tab.name);
      }
    }
    res.json({
      ok: true,
      message: 'Automation resumed ("خلصت، كمل"). Warm tabs verified and healthy circuits reset.',
      ...resumed,
      tabs
    });
  } catch (err) {
    next(err);
  }
});

router.post('/tabs/:provider/warmup', async (req, res, next) => {
  try {
    const provider = String(req.params.provider || '').trim().toLowerCase();
    const summary = await warmupProviderTab(provider);
    if (summary.status === 'IDLE_WARM') {
      resetProviderCircuit(provider);
    }
    res.json({ ok: true, tab: summary });
  } catch (err) {
    next(err);
  }
});

router.post('/tabs/:provider/recycle', async (req, res, next) => {
  try {
    const provider = String(req.params.provider || '').trim().toLowerCase();
    const result = await recycleWarmTab(provider);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.post('/circuits/reset', (req, res) => {
  const provider = String(req.body?.provider || '').trim().toLowerCase() || null;
  resetProviderCircuit(provider);
  res.json({
    ok: true,
    reset: provider || 'all',
    circuits: getAllCircuitStates()
  });
});

export default router;
