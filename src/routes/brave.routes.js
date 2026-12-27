import { Router } from 'express';
import { env } from '../config/env.js';
import { resolveImageInput, uploadSingleImage } from '../middleware/upload.js';
import { runBravePrompt } from '../providers/brave/brave.service.js';
import { BRAVE_URL, SELECTORS } from '../providers/brave/selectors.js';

const router = Router();

function parseBool(value, defaultValue) {
  if (value === undefined || value === null || value === '') return defaultValue;
  if (typeof value === 'boolean') return value;
  return String(value).toLowerCase() === 'true';
}

router.get('/selectors', (_req, res) => {
  res.json({
    provider: 'brave',
    url: BRAVE_URL,
    selectors: SELECTORS
  });
});

router.post('/chat', uploadSingleImage, async (req, res, next) => {
  try {
    const body = req.body ?? {};
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    const submit = parseBool(body.submit, true);
    const headless = parseBool(body.headless, env.playwrightHeadless);
    const timeoutMs = Number(body.timeoutMs) || env.defaultTimeoutMs;
    const image = resolveImageInput(req);

    if (!message && !image) {
      return res.status(400).json({
        ok: false,
        error: 'Field "message" is required.'
      });
    }

    const result = await runBravePrompt({
      message,
      image,
      submit,
      headless,
      timeoutMs
    });

    return res.json(result);
  } catch (error) {
    return next(error);
  }
});

export default router;
