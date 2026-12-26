import { Router } from 'express';
import { env } from '../config/env.js';
import { resolveImageInput, uploadSingleImage } from '../middleware/upload.js';
import { SELECTORS, ZAI_URL } from '../providers/zai/selectors.js';
import { runZaiPrompt } from '../providers/zai/zai.service.js';

const router = Router();

function parseBool(value, defaultValue) {
  if (value === undefined || value === null || value === '') return defaultValue;
  if (typeof value === 'boolean') return value;
  return String(value).toLowerCase() === 'true';
}

router.get('/selectors', (_req, res) => {
  res.json({
    provider: 'zai',
    url: ZAI_URL,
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

    const result = await runZaiPrompt({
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
