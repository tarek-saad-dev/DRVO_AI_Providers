import { Router } from 'express';
import { env } from '../config/env.js';
import { resolveImageInput, uploadSingleImage } from '../middleware/upload.js';
import { buildApiProviders } from '../providers/api/apiProviders.js';
import { runBravePrompt } from '../providers/brave/brave.service.js';
import { runChatGptPrompt } from '../providers/chatgpt/chatgpt.service.js';
import { runDeepAiPrompt } from '../providers/deepai/deepai.service.js';
import {
  isDeepSeekSessionConfigured,
  runDeepSeekPrompt
} from '../providers/deepseek/deepseek.service.js';
import { runDuckAiPrompt } from '../providers/duckai/duckai.service.js';
import { runGrepKitPrompt } from '../providers/grepkit/grepkit.service.js';
import { runIaskPrompt } from '../providers/iask/iask.service.js';
import { runLumoPrompt } from '../providers/lumo/lumo.service.js';
import { runPlaiPrompt } from '../providers/plai/plai.service.js';
import { runZaiPrompt } from '../providers/zai/zai.service.js';

const router = Router();

const PROVIDERS = {
  ...buildApiProviders(),
  chatgpt: {
    name: 'chatgpt',
    transport: 'dom',
    supportsImages: true,
    isAvailable: () => true,
    run: runChatGptPrompt
  },
  zai: {
    name: 'zai',
    transport: 'dom',
    supportsImages: false,
    isAvailable: () => true,
    run: runZaiPrompt
  },
  lumo: {
    name: 'lumo',
    transport: 'dom',
    supportsImages: false,
    isAvailable: () => true,
    run: runLumoPrompt
  },
  deepseek: {
    name: 'deepseek',
    transport: 'dom',
    supportsImages: true,
    isAvailable: () => isDeepSeekSessionConfigured(),
    run: runDeepSeekPrompt
  },
  grepkit: {
    name: 'grepkit',
    transport: 'dom',
    supportsImages: true,
    isAvailable: () => true,
    run: runGrepKitPrompt
  },
  iask: {
    name: 'iask',
    transport: 'dom',
    supportsImages: false,
    isAvailable: () => true,
    run: runIaskPrompt
  },
  brave: {
    name: 'brave',
    transport: 'dom',
    supportsImages: false,
    isAvailable: () => true,
    run: runBravePrompt
  },
  deepai: {
    name: 'deepai',
    transport: 'dom',
    supportsImages: false,
    isAvailable: () => true,
    run: runDeepAiPrompt
  },
  plai: {
    name: 'plai',
    transport: 'dom',
    supportsImages: false,
    isAvailable: () => true,
    run: runPlaiPrompt
  },
  duckai: {
    name: 'duckai',
    transport: 'dom',
    supportsImages: true,
    isAvailable: () => true,
    run: runDuckAiPrompt
  }
};

function parseBool(value, defaultValue) {
  if (value === undefined || value === null || value === '') return defaultValue;
  if (typeof value === 'boolean') return value;
  return String(value).toLowerCase() === 'true';
}

router.get('/providers', (_req, res) => {
  res.json({
    ok: true,
    fallbackOrder: env.fallbackOrder,
    providers: Object.values(PROVIDERS).map((p) => ({
      name: p.name,
      transport: p.transport || 'dom',
      available: p.isAvailable(),
      supportsImages: p.supportsImages
    }))
  });
});

/**
 * Unified chat endpoint supporting:
 * - provider: "auto" (tries providers in fallback order) OR specific provider ("chatgpt" | "zai" | "deepseek")
 */
router.post('/chat', uploadSingleImage, async (req, res, next) => {
  try {
    const body = req.body ?? {};
    const requestedProvider = String(body.provider || 'auto').trim().toLowerCase();
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    const model = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : undefined;
    const submit = parseBool(body.submit, true);
    const headless = parseBool(body.headless, env.playwrightHeadless);
    const timeoutMs = Number(body.timeoutMs) || env.defaultTimeoutMs;
    const image = resolveImageInput(req);

    if (!message && !image) {
      return res.status(400).json({
        ok: false,
        error:
          'Provide at least "message" or an image ("image" multipart file, "imagePath", or "imageBase64").'
      });
    }

    const payload = { message, model, image, submit, headless, timeoutMs };

    // Direct provider call
    if (requestedProvider !== 'auto') {
      const provider = PROVIDERS[requestedProvider];
      if (!provider) {
        return res.status(400).json({
          ok: false,
          error: `Unknown provider "${requestedProvider}". Supported: auto, ${Object.keys(PROVIDERS).join(', ')}.`
        });
      }
      const result = await provider.run(payload);
      return res.json(result);
    }

    // Auto-fallback mode across available providers (filtering to image-capable ones if image is attached)
    const candidates = env.fallbackOrder
      .map((name) => PROVIDERS[name])
      .filter((p) => p && p.isAvailable() && (!image || p.supportsImages));

    if (candidates.length === 0) {
      return res.status(503).json({
        ok: false,
        error: 'No AI providers are currently available.'
      });
    }

    const attempts = [];
    for (const provider of candidates) {
      try {
        const result = await provider.run(payload);
        if (!submit || (result.reply && result.reply.trim().length > 0)) {
          return res.json({
            ...result,
            mode: 'auto',
            attempts: [...attempts, { provider: provider.name, ok: true }]
          });
        }
        attempts.push({
          provider: provider.name,
          ok: false,
          error: result.warning || 'Empty reply returned.'
        });
      } catch (err) {
        attempts.push({
          provider: provider.name,
          ok: false,
          statusCode: err.statusCode || 500,
          error: err.message
        });
      }
    }

    return res.status(503).json({
      ok: false,
      mode: 'auto',
      error: 'All providers failed to answer.',
      attempts
    });
  } catch (error) {
    return next(error);
  }
});

export default router;
