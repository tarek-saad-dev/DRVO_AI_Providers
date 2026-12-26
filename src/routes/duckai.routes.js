import { Router } from 'express';
import { env } from '../config/env.js';
import { resolveImageInput, uploadSingleImage } from '../middleware/upload.js';
import { runDuckAiPrompt } from '../providers/duckai/duckai.service.js';
import { DUCKAI_URL, SELECTORS } from '../providers/duckai/selectors.js';

const router = Router();

function parseBool(value, defaultValue) {
  if (value === undefined || value === null || value === '') return defaultValue;
  if (typeof value === 'boolean') return value;
  return String(value).toLowerCase() === 'true';
}

router.get('/selectors', (_req, res) => {
  res.json({
    provider: 'duckai',
    url: DUCKAI_URL,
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
        error:
          'Provide at least "message" or an image ("image" multipart file, "imagePath", or "imageBase64").'
      });
    }

    const result = await runDuckAiPrompt({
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
