import { Router } from 'express';
import { env } from '../config/env.js';
import { uploadSingleImage, resolveImageInput } from '../middleware/upload.js';
import { CHATGPT_URL, SELECTORS } from '../providers/chatgpt/selectors.js';
import { runChatGptPrompt } from '../providers/chatgpt/chatgpt.service.js';

const router = Router();

function parseBool(value, defaultValue) {
  if (value === undefined || value === null || value === '') return defaultValue;
  if (typeof value === 'boolean') return value;
  return String(value).toLowerCase() === 'true';
}

router.get('/selectors', (_req, res) => {
  res.json({
    provider: 'chatgpt',
    url: CHATGPT_URL,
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

    const result = await runChatGptPrompt({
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
