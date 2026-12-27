import { Router } from 'express';
import { executePipeline, PIPELINE_PRESETS } from '../services/pipeline.service.js';

const router = Router();

router.get('/pipelines', (_req, res) => {
  res.json({
    ok: true,
    presets: Object.values(PIPELINE_PRESETS)
  });
});

router.post('/pipeline', async (req, res, next) => {
  try {
    const body = req.body ?? {};
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    const preset = typeof body.preset === 'string' && body.preset.trim()
      ? body.preset.trim().toLowerCase()
      : 'draft_and_refine';
    const stages = Array.isArray(body.stages) ? body.stages : [];
    const timeoutMs = Number(body.timeoutMs) || 90000;

    if (!message) {
      return res.status(400).json({
        ok: false,
        error: 'Field "message" is required.'
      });
    }

    const result = await executePipeline({ preset, message, stages, timeoutMs });
    return res.json(result);
  } catch (error) {
    return next(error);
  }
});

export default router;
