import { Router } from 'express';
import { env } from '../config/env.js';
import { detectSmartRole, ROLES } from '../config/roles.js';
import { resolveImageInput, uploadSingleImage } from '../middleware/upload.js';
import {
  getProviderMetricsSummary,
  recordProviderMetric,
  resetProviderMetrics
} from '../services/metrics.service.js';
import { buildApiProviders } from '../providers/api/apiProviders.js';
import {
  buildWarmOnlyProviders,
  runHybridDomProvider,
  WARM_PROVIDER_CONFIGS
} from '../providers/warm/warmProviders.js';
import { runBravePrompt } from '../providers/brave/brave.service.js';
import { runChatGptPrompt } from '../providers/chatgpt/chatgpt.service.js';
import { runDeepAiPrompt } from '../providers/deepai/deepai.service.js';
import {
  isDeepSeekSessionConfigured,
  runDeepSeekPrompt
} from '../providers/deepseek/deepseek.service.js';
import { runDuckAiPrompt } from '../providers/duckai/duckai.service.js';
import { runEaseMatePrompt } from '../providers/easemate/easemate.service.js';
import { runGrepKitPrompt } from '../providers/grepkit/grepkit.service.js';
import { runIaskPrompt } from '../providers/iask/iask.service.js';
import { runLumoPrompt } from '../providers/lumo/lumo.service.js';
import { runPlaiPrompt } from '../providers/plai/plai.service.js';
import { isQwenSessionConfigured, runQwenPrompt } from '../providers/qwen/qwen.service.js';
import { runTalkAiPrompt } from '../providers/talkai/talkai.service.js';
import { runZaiPrompt } from '../providers/zai/zai.service.js';
import {
  canAttemptProvider,
  getAllCircuitStates,
  recordProviderFailure,
  recordProviderSuccess
} from '../utils/circuitBreaker.js';
import { isWarmProviderEnabled } from '../utils/warmTabPool.js';

const router = Router();

const PROVIDERS = {
  ...buildApiProviders(),
  ...buildWarmOnlyProviders(),
  chatgpt: {
    name: 'chatgpt',
    transport: 'dom',
    supportsImages: true,
    isAvailable: () => true,
    run: (payload) => runHybridDomProvider('chatgpt', payload, runChatGptPrompt)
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
    isAvailable: () => isWarmProviderEnabled('deepseek') || isDeepSeekSessionConfigured(),
    run: (payload) => runHybridDomProvider('deepseek', payload, runDeepSeekPrompt)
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
  talkai: {
    name: 'talkai',
    transport: 'dom',
    supportsImages: true,
    isAvailable: () => true,
    run: runTalkAiPrompt
  },
  easemate: {
    name: 'easemate',
    transport: 'dom',
    supportsImages: true,
    isAvailable: () => true,
    run: runEaseMatePrompt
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
  },
  qwen: {
    name: 'qwen',
    transport: 'dom',
    supportsImages: true,
    isAvailable: () => isWarmProviderEnabled('qwen') || isQwenSessionConfigured(),
    run: (payload) => runHybridDomProvider('qwen', payload, runQwenPrompt)
  }
};

function parseBool(value, defaultValue) {
  if (value === undefined || value === null || value === '') return defaultValue;
  if (typeof value === 'boolean') return value;
  return String(value).toLowerCase() === 'true';
}

const PROVIDER_META = {
  groq: {
    label: 'Groq API',
    speedTier: 'ultra-fast',
    webSearch: false,
    strengths: 'سرعة فائقة (1-3s)، ممتاز للنصوص والكود السريع',
    notes: 'Free Tier بحدود يومية، يعمل عبر API مباشر بدون متصفح'
  },
  cerebras: {
    label: 'Cerebras API',
    speedTier: 'ultra-fast',
    webSearch: false,
    strengths: 'توليد فائق السرعة لـ Llama 70B',
    notes: 'يتطلب CEREBRAS_API_KEY في .env'
  },
  gemini: {
    label: 'Gemini API',
    speedTier: 'fast',
    webSearch: false,
    strengths: 'سريع (1-4s)، يدعم الصور والنصوص العربية والكود الكامل بامتياز',
    notes: 'Free Tier رسمي من Google AI Studio'
  },
  openrouter: {
    label: 'OpenRouter API',
    speedTier: 'medium',
    webSearch: false,
    strengths: 'راوتر مجاني (openrouter/free) يختار موديل مجاني متاح تلقائياً',
    notes: 'جيد للكود الطويل والمهام المتنوعة'
  },
  cloudflare: {
    label: 'Cloudflare AI',
    speedTier: 'fast',
    webSearch: false,
    strengths: '10,000 Neurons مجانية يومياً على شبكة Cloudflare',
    notes: 'يتطلب CLOUDFLARE_API_KEY + CLOUDFLARE_ACCOUNT_ID'
  },
  chatgpt: {
    label: 'ChatGPT',
    speedTier: 'medium',
    webSearch: true,
    strengths: 'جودة عالية جداً في العربي والكود + يدعم رفع الصور بدون تسجيل دخول',
    notes: 'DOM Automation بدون API Key'
  },
  zai: {
    label: 'Z.ai (GLM)',
    speedTier: 'medium',
    webSearch: false,
    strengths: 'ممتاز للنصوص والمحادثات العربية بدون تسجيل دخول',
    notes: 'النصوص فقط (الكود الطويل أحياناً يفتحه في Canvas منفصل)'
  },
  lumo: {
    label: 'Lumo (Proton)',
    speedTier: 'medium',
    webSearch: false,
    strengths: 'خصوصية عالية + كود HTML/JS كامل ونظيف جداً بالعربي',
    notes: 'DOM Automation بدون تسجيل دخول'
  },
  deepseek: {
    label: 'DeepSeek',
    speedTier: 'slow',
    webSearch: false,
    strengths: 'قوي جداً في البرمجة والتحليل + يدعم صور وملفات',
    notes: 'يعمل بجلسة محفوظة (قد يحتاج timeout أطول في الأكواد الطويلة)'
  },
  grepkit: {
    label: 'GrepKit AI',
    speedTier: 'medium',
    webSearch: false,
    strengths: 'يدعم الصور + إجابات مرتبة وواضحة بدون حساب (30 رسالة/يوم)',
    notes: 'DOM Automation بدون تسجيل دخول'
  },
  brave: {
    label: 'Brave AI',
    speedTier: 'medium',
    webSearch: true,
    strengths: 'بحث ويب لحظي + إجابات سريعة بدون تسجيل دخول',
    notes: 'ممتاز للأسئلة الحديثة والأخبار والمعلومات'
  },
  talkai: {
    label: 'TalkAI',
    speedTier: 'fast',
    webSearch: false,
    strengths: 'يدعم صور وملفات + موديل GPT سريع بدون تسجيل دخول',
    notes: 'حد 10 رسائل يومياً بدون حساب'
  },
  easemate: {
    label: 'EaseMate AI',
    speedTier: 'fast',
    webSearch: false,
    strengths: 'يدعم صور وملفات + موديل Gemini Lite سريع بدون تسجيل دخول',
    notes: 'DOM Automation بدون تسجيل دخول'
  },
  iask: {
    label: 'iAsk AI',
    speedTier: 'medium',
    webSearch: true,
    strengths: 'إجابات موثقة بمصادر + بحث ويب بدون تسجيل دخول',
    notes: 'مناسب للبحث والأسئلة المعرفية والأكواد البسيطة'
  },
  deepai: {
    label: 'DeepAI',
    speedTier: 'medium',
    webSearch: false,
    strengths: 'مستقر جداً كـ Fallback أخير بدون تسجيل دخول',
    notes: 'جودة أساسية جيدة للنصوص والأكواد القصيرة'
  },
  plai: {
    label: 'PLAI Chat',
    speedTier: 'slow',
    webSearch: false,
    strengths: 'موديلات متعددة',
    notes: 'موقوف من auto بسبب Cloudflare Turnstile على IP السيرفر'
  },
  duckai: {
    label: 'Duck.ai',
    speedTier: 'slow',
    webSearch: false,
    strengths: 'خصوصية عالية',
    notes: 'موقوف من auto بسبب حظر صامت لـ Datacenter IPs'
  },
  qwen: {
    label: 'Qwen Chat',
    speedTier: 'fast',
    webSearch: false,
    strengths: WARM_PROVIDER_CONFIGS.qwen.strengths,
    notes: WARM_PROVIDER_CONFIGS.qwen.notes
  },
  claude: {
    label: WARM_PROVIDER_CONFIGS.claude.label,
    speedTier: WARM_PROVIDER_CONFIGS.claude.speedTier,
    webSearch: WARM_PROVIDER_CONFIGS.claude.webSearch,
    strengths: WARM_PROVIDER_CONFIGS.claude.strengths,
    notes: WARM_PROVIDER_CONFIGS.claude.notes
  },
  mistral: {
    label: WARM_PROVIDER_CONFIGS.mistral.label,
    speedTier: WARM_PROVIDER_CONFIGS.mistral.speedTier,
    webSearch: WARM_PROVIDER_CONFIGS.mistral.webSearch,
    strengths: WARM_PROVIDER_CONFIGS.mistral.strengths,
    notes: WARM_PROVIDER_CONFIGS.mistral.notes
  },
  grok: {
    label: WARM_PROVIDER_CONFIGS.grok.label,
    speedTier: WARM_PROVIDER_CONFIGS.grok.speedTier,
    webSearch: WARM_PROVIDER_CONFIGS.grok.webSearch,
    strengths: WARM_PROVIDER_CONFIGS.grok.strengths,
    notes: WARM_PROVIDER_CONFIGS.grok.notes
  },
  'gemini-web': {
    label: WARM_PROVIDER_CONFIGS['gemini-web'].label,
    speedTier: WARM_PROVIDER_CONFIGS['gemini-web'].speedTier,
    webSearch: WARM_PROVIDER_CONFIGS['gemini-web'].webSearch,
    strengths: WARM_PROVIDER_CONFIGS['gemini-web'].strengths,
    notes: WARM_PROVIDER_CONFIGS['gemini-web'].notes
  }
};

const TOOL_CAPABLE_PROVIDERS = new Set([
  'groq',
  'gemini',
  'cerebras',
  'openrouter',
  'cloudflare',
  'deepseek',
  'gemini-web',
  'chatgpt',
  'claude',
  'qwen'
]);

router.get('/providers', (_req, res) => {
  const metrics = getProviderMetricsSummary();
  const circuits = getAllCircuitStates();

  const physicalProviders = Object.values(PROVIDERS).map((p) => {
    const meta = PROVIDER_META[p.name] || {};
    const warmEnabled = isWarmProviderEnabled(p.name);
    const label = meta.label || p.name;
    return {
      name: p.name,
      label,
      title: label,
      transport: warmEnabled ? 'warm-dom' : p.transport || 'dom',
      available: p.isAvailable(),
      inFallback: env.fallbackOrder.includes(p.name),
      supportsImages: p.supportsImages,
      supportsTools: TOOL_CAPABLE_PROVIDERS.has(p.name),
      webSearch: Boolean(meta.webSearch),
      speedTier: meta.speedTier || 'medium',
      strengths: meta.strengths || '',
      notes: meta.notes || '',
      circuit: circuits[p.name] || { status: 'CLOSED', consecutiveFailures: 0, retryAfterSec: 0 },
      metrics: metrics[p.name] || null
    };
  });

  // Expose virtual Agent Roles so Instinct's ProviderHub auto-discovers them with native OpenAI tool calling!
  const virtualAgentRoles = ['agent-act', 'agent-vision', 'agent-plan', 'agent-research', 'agent-extract']
    .map((id) => ROLES[id])
    .filter(Boolean)
    .map((r) => ({
      name: `role:${r.id}`,
      label: r.label,
      title: r.label,
      transport: r.id === 'agent-act' || r.id === 'agent-extract' || r.id === 'agent-vision' ? 'api' : 'warm-dom',
      available: r.order.some((name) => PROVIDERS[name]?.isAvailable()),
      inFallback: false,
      supportsImages: r.id === 'agent-act' || r.id === 'agent-vision' || r.id === 'agent-plan',
      supportsTools: true,
      webSearch: r.id === 'agent-research',
      speedTier: r.id === 'agent-act' || r.id === 'agent-extract' ? 'ultra-fast' : 'fast',
      strengths: r.description,
      notes: `Auto-routed role: ${r.order.slice(0, 4).join(' → ')}`,
      circuit: { status: 'CLOSED', consecutiveFailures: 0, retryAfterSec: 0 },
      metrics: null
    }));

  res.json({
    ok: true,
    openaiBaseUrl: '/api/v1',
    fallbackOrder: env.fallbackOrder,
    providers: [...virtualAgentRoles, ...physicalProviders]
  });
});

router.get('/metrics', (_req, res) => {
  res.json({
    ok: true,
    metrics: getProviderMetricsSummary()
  });
});

router.delete('/metrics', (_req, res) => {
  resetProviderMetrics();
  res.json({ ok: true, message: 'Metrics reset.' });
});

router.get('/roles', (_req, res) => {
  res.json({
    ok: true,
    roles: Object.values(ROLES).map((r) => ({
      ...r,
      availableOrder: r.order.filter((name) => PROVIDERS[name]?.isAvailable())
    }))
  });
});

/**
 * Unified chat endpoint supporting:
 * - provider: "auto" (uses role order if "role" is provided, else fallbackOrder) OR specific provider
 * - role: optional ("coding" | "research" | "vision" | "arabic" | "fast")
 */
router.post('/chat', uploadSingleImage, async (req, res, next) => {
  try {
    const body = req.body ?? {};
    let requestedProvider = String(body.provider || 'auto').trim().toLowerCase();
    let requestedRole = typeof body.role === 'string' && body.role.trim() ? body.role.trim().toLowerCase() : null;
    if (requestedProvider.startsWith('role:')) {
      requestedRole = requestedProvider.slice(5);
      requestedProvider = 'auto';
    }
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
      const started = Date.now();
      try {
        const result = await provider.run(payload);
        const ok = Boolean(result.ok && (!submit || (result.reply && result.reply.trim().length > 0)));
        recordProviderMetric({
          provider: provider.name,
          ok,
          durationMs: Date.now() - started,
          chars: result.reply ? result.reply.length : 0,
          error: ok ? null : result.warning || 'Empty reply'
        });
        return res.json(result);
      } catch (err) {
        recordProviderMetric({
          provider: provider.name,
          ok: false,
          durationMs: Date.now() - started,
          error: err.message
        });
        throw err;
      }
    }

    // Role-based (including "smart" auto-detection) or default fallback order
    const resolvedRoleId =
      requestedRole === 'smart'
        ? detectSmartRole({ message, hasImage: Boolean(image) })
        : requestedRole;

    const roleConfig = resolvedRoleId ? ROLES[resolvedRoleId] : null;
    if (resolvedRoleId && !roleConfig) {
      return res.status(400).json({
        ok: false,
        error: `Unknown role "${requestedRole}". Supported roles: smart, ${Object.keys(ROLES).join(', ')}.`
      });
    }

    const orderList = roleConfig ? roleConfig.order : env.fallbackOrder;

    const allCandidates = orderList
      .map((name) => PROVIDERS[name])
      .filter((p) => p && p.isAvailable() && (!image || p.supportsImages));

    // Skip providers whose circuit breaker is currently OPEN (fallback to all if every circuit is open)
    const healthyCandidates = allCandidates.filter((p) => canAttemptProvider(p.name).allowed);
    const candidates = healthyCandidates.length > 0 ? healthyCandidates : allCandidates;

    if (candidates.length === 0) {
      return res.status(503).json({
        ok: false,
        error: 'No AI providers are currently available for this request.'
      });
    }

    const attempts = [];
    for (const provider of candidates) {
      const started = Date.now();
      try {
        const result = await provider.run(payload);
        if (!submit || (result.reply && result.reply.trim().length > 0)) {
          recordProviderSuccess(provider.name);
          recordProviderMetric({
            provider: provider.name,
            ok: true,
            durationMs: Date.now() - started,
            chars: result.reply ? result.reply.length : 0
          });
          return res.json({
            ...result,
            mode: requestedRole === 'smart'
              ? `smart:${roleConfig.id}`
              : roleConfig
                ? `role:${roleConfig.id}`
                : 'auto',
            role: roleConfig ? roleConfig.id : null,
            attempts: [...attempts, { provider: provider.name, ok: true }]
          });
        }
        recordProviderFailure(provider.name, result.warning || 'Empty reply returned.');
        recordProviderMetric({
          provider: provider.name,
          ok: false,
          durationMs: Date.now() - started,
          error: result.warning || 'Empty reply returned.'
        });
        attempts.push({
          provider: provider.name,
          ok: false,
          error: result.warning || 'Empty reply returned.'
        });
      } catch (err) {
        recordProviderFailure(provider.name, err);
        recordProviderMetric({
          provider: provider.name,
          ok: false,
          durationMs: Date.now() - started,
          error: err.message
        });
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
      mode: roleConfig ? `role:${roleConfig.id}` : 'auto',
      role: roleConfig ? roleConfig.id : null,
      error: 'All providers failed to answer.',
      attempts
    });
  } catch (error) {
    return next(error);
  }
});

export function getProvidersRegistry() {
  return PROVIDERS;
}

export default router;
