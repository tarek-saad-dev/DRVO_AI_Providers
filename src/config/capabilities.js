/**
 * Dynamic Capability Registry & Capability-Based Pre-Filtering for DRVO_AI_Providers (Phase 2B.5).
 *
 * Tracks live-verified capabilities independently and in combination:
 * - model availability & deprecation status (auto-marked on upstream 404/decommission)
 * - text, imageInput, nativeToolCalling, visionWithTools, multiTurnTools, imageToolResults
 * - structuredJson, streaming, contextWindowTokens, maxContextChars, maxTools
 * - lastVerifiedAt, pricing & authorized usage tier (free_api | warm_dom | paid_api)
 *
 * Never treats a static config model ID as proof of availability; supports dynamic
 * catalog discovery from live provider `/models` endpoints with TTL caching.
 */
import { env } from './env.js';

const VERIFIED_DATE = '2026-12-28';
const DISCOVERY_TTL_MS = 30 * 60 * 1000;

/**
 * Known deprecated/removed model IDs verified against live upstream APIs on 2026-12-28.
 * Map of `modelId -> replacementModelId | null`.
 */
export const DEPRECATED_MODELS = new Map([
  // Gemini deprecated models (live 404 verified 2026-12-28)
  ['gemini-2.0-flash', 'gemini-3.8-flash'],
  ['gemini-2.0-flash-lite', 'gemini-3.5-flash-lite'],
  ['gemini-2.5-flash-lite', 'gemini-3.5-flash-lite'],
  ['gemini-2.5-pro', 'gemini-3.8-flash'],
  ['gemini-1.5-flash', 'gemini-2.5-flash'],
  ['gemini-1.5-pro', 'gemini-2.5-flash'],
  // Groq deprecated / 404 models (live 404 verified 2026-12-28)
  ['meta-llama/llama-4-scout-17b-16e-instruct', 'qwen/qwen3.8-27b'],
  ['meta-llama/llama-4-maverick-17b-128e-instruct', 'openai/gpt-oss-120b'],
  ['llama-3.3-70b-versatile', 'openai/gpt-oss-120b'],
  // OpenRouter removed :free IDs (live catalog verified 2026-12-28)
  ['google/gemini-2.0-flash-exp:free', 'openrouter/free'],
  ['meta-llama/llama-4-scout:free', 'nvidia/nemotron-3.5-super-vl:free'],
  ['qwen/qwen2.5-vl-72b-instruct:free', 'nvidia/nemotron-3.5-super-vl:free'],
  ['meta-llama/llama-3.3-70b-instruct:free', 'openrouter/free'],
  ['qwen/qwen3-32b:free', 'openrouter/free']
]);

/** Dynamic per-model runtime status learned from live discovery & probes. */
const dynamicModelRegistry = new Map();
let lastDiscoveryAt = 0;

export function isModelDeprecated(modelId) {
  if (!modelId) return false;
  const clean = String(modelId).replace(/^models\//i, '').trim();
  if (DEPRECATED_MODELS.has(clean)) return true;
  const rec = dynamicModelRegistry.get(clean);
  return Boolean(rec?.deprecated);
}

export function getDeprecationReplacement(modelId) {
  if (!modelId) return null;
  const clean = String(modelId).replace(/^models\//i, '').trim();
  return DEPRECATED_MODELS.get(clean) ?? dynamicModelRegistry.get(clean)?.replacement ?? null;
}

export function markModelDeprecated(providerName, modelId, replacement = null, reason = 'upstream_404') {
  if (!modelId) return;
  const clean = String(modelId).replace(/^models\//i, '').trim();
  DEPRECATED_MODELS.set(clean, replacement || null);
  const prev = dynamicModelRegistry.get(clean) || {};
  dynamicModelRegistry.set(clean, {
    ...prev,
    id: clean,
    provider: providerName,
    available: false,
    deprecated: true,
    replacement: replacement || null,
    reason,
    updatedAt: new Date().toISOString()
  });
}

export function recordModelVerification(providerName, modelId, capabilitiesPatch = {}) {
  if (!modelId) return;
  const clean = String(modelId).replace(/^models\//i, '').trim();
  const prev = dynamicModelRegistry.get(clean) || {};
  dynamicModelRegistry.set(clean, {
    ...prev,
    id: clean,
    provider: providerName,
    available: true,
    deprecated: false,
    ...capabilitiesPatch,
    lastVerifiedAt: new Date().toISOString()
  });
  const prov = PROVIDER_CAPABILITIES[providerName];
  if (prov) {
    prov.lastVerifiedAt = new Date().toISOString();
    prov.verifiedAt = VERIFIED_DATE;
    if (capabilitiesPatch.visionWithTools === true) {
      prov.imageInput = true;
      prov.visionWithTools = true;
    }
  }
}

export const PROVIDER_CAPABILITIES = {
  gemini: {
    model: 'gemini-2.5-flash',
    fallbackModels: ['gemini-3.5-flash-lite', 'gemini-3.8-flash'],
    transport: 'api',
    text: true,
    nativeToolCalling: true,
    multiTurnTools: true,
    imageInput: true,
    visionWithTools: true,
    imageToolResults: true, // via requestNormalizer tool->user image split
    structuredJson: true,
    streaming: true,
    maxTools: 128,
    contextWindowTokens: 1_000_000,
    maxContextChars: 400_000,
    baseLatencyMs: 1200,
    costTier: 'free_api',
    pricing: { inputPer1M: 0, outputPer1M: 0, tier: 'free_api', authorized: true },
    tier: 'fast',
    deprecated: false,
    verifiedAt: VERIFIED_DATE,
    lastVerifiedAt: `${VERIFIED_DATE}T00:00:00.000Z`
  },
  groq: {
    model: 'qwen/qwen3.8-27b',
    fallbackModels: ['openai/gpt-oss-120b', 'openai/gpt-oss-20b'],
    transport: 'api',
    text: true,
    nativeToolCalling: true,
    multiTurnTools: true,
    imageInput: false, // Verified live 2026-12-28: llama-4-scout/maverick are 404 on Groq; no live vision model
    visionWithTools: false,
    imageToolResults: false,
    structuredJson: true,
    streaming: true,
    maxTools: 28,
    contextWindowTokens: 131_072,
    maxContextChars: 44_000,
    baseLatencyMs: 350,
    costTier: 'free_api',
    pricing: { inputPer1M: 0, outputPer1M: 0, tier: 'free_api', authorized: true },
    tier: 'fast',
    deprecated: false,
    verifiedAt: VERIFIED_DATE,
    lastVerifiedAt: `${VERIFIED_DATE}T00:00:00.000Z`
  },
  cerebras: {
    model: 'llama-3.3-70b',
    fallbackModels: [],
    transport: 'api',
    text: true,
    nativeToolCalling: true,
    multiTurnTools: true,
    imageInput: false,
    visionWithTools: false,
    imageToolResults: false,
    structuredJson: true,
    streaming: true,
    maxTools: 24,
    contextWindowTokens: 65_536,
    maxContextChars: 32_000,
    baseLatencyMs: 550,
    costTier: 'free_api',
    pricing: { inputPer1M: 0, outputPer1M: 0, tier: 'free_api', authorized: true },
    tier: 'fast',
    deprecated: false,
    verifiedAt: VERIFIED_DATE,
    lastVerifiedAt: null
  },
  openrouter: {
    model: 'openrouter/free',
    visionModel: 'nvidia/nemotron-3.5-super-vl:free',
    fallbackModels: ['openrouter/free', 'nvidia/nemotron-3.5-lightning:free', 'z-ai/glm-5.3:free'],
    visionFallbackModels: [
      'nvidia/nemotron-3.5-super-vl:free',
      'openrouter/free',
      'google/gemma-4-31b-it:free',
      'google/gemma-4-26b-a4b-it:free',
      'particle-ai/particle-1:free'
    ],
    transport: 'api',
    text: true,
    nativeToolCalling: true,
    multiTurnTools: true,
    imageInput: true, // Live catalog verified 2026-12-28 (:free vision models)
    visionWithTools: true,
    imageToolResults: true,
    structuredJson: true,
    streaming: true,
    maxTools: 64,
    contextWindowTokens: 200_000,
    maxContextChars: 120_000,
    baseLatencyMs: 2600,
    costTier: 'free_api',
    pricing: { inputPer1M: 0, outputPer1M: 0, tier: 'free_api', authorized: true },
    tier: 'fast',
    deprecated: false,
    verifiedAt: VERIFIED_DATE,
    lastVerifiedAt: `${VERIFIED_DATE}T00:00:00.000Z`
  },
  cloudflare: {
    model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    fallbackModels: [],
    transport: 'api',
    text: true,
    nativeToolCalling: false,
    multiTurnTools: false,
    imageInput: false,
    visionWithTools: false,
    imageToolResults: false,
    structuredJson: true,
    streaming: false,
    maxTools: 0,
    contextWindowTokens: 32_768,
    maxContextChars: 24_000,
    costTier: 'free_api',
    pricing: { inputPer1M: 0, outputPer1M: 0, tier: 'free_api', authorized: true },
    tier: 'fast',
    deprecated: false,
    verifiedAt: VERIFIED_DATE,
    lastVerifiedAt: null
  },
  deepseek: {
    model: 'deepseek-web-v3',
    transport: 'warm-dom',
    text: true,
    nativeToolCalling: false,
    domToolShim: true,
    multiTurnTools: true,
    imageInput: true,
    visionWithTools: true,
    imageToolResults: true,
    structuredJson: true,
    streaming: true,
    maxTools: 28,
    contextWindowTokens: 64_000,
    maxContextChars: 48_000,
    costTier: 'warm_dom',
    pricing: { inputPer1M: 0, outputPer1M: 0, tier: 'warm_dom', authorized: true },
    tier: 'deep',
    deprecated: false,
    verifiedAt: VERIFIED_DATE,
    lastVerifiedAt: null
  },
  'gemini-web': {
    model: 'gemini-web-v3',
    transport: 'warm-dom',
    text: true,
    nativeToolCalling: false,
    domToolShim: true,
    multiTurnTools: true,
    imageInput: true,
    visionWithTools: true,
    imageToolResults: true,
    structuredJson: true,
    streaming: true,
    maxTools: 28,
    contextWindowTokens: 64_000,
    maxContextChars: 48_000,
    baseLatencyMs: 11500,
    costTier: 'warm_dom',
    pricing: { inputPer1M: 0, outputPer1M: 0, tier: 'warm_dom', authorized: true },
    tier: 'deep',
    deprecated: false,
    verifiedAt: VERIFIED_DATE,
    lastVerifiedAt: null
  },
  chatgpt: {
    model: 'chatgpt-web-v3',
    transport: 'warm-dom',
    text: true,
    nativeToolCalling: false,
    domToolShim: true,
    multiTurnTools: false,
    imageInput: true,
    visionWithTools: true,
    imageToolResults: true,
    structuredJson: true,
    streaming: true,
    maxTools: 16,
    contextWindowTokens: 64_000,
    maxContextChars: 40_000,
    costTier: 'warm_dom',
    pricing: { inputPer1M: 0, outputPer1M: 0, tier: 'warm_dom', authorized: true },
    tier: 'deep',
    deprecated: false,
    verifiedAt: VERIFIED_DATE,
    lastVerifiedAt: null
  },
  qwen: {
    model: 'qwen-web-v3',
    transport: 'warm-dom',
    text: true,
    nativeToolCalling: false,
    domToolShim: true,
    multiTurnTools: true,
    imageInput: true,
    visionWithTools: true,
    imageToolResults: true,
    structuredJson: true,
    streaming: true,
    maxTools: 28,
    contextWindowTokens: 64_000,
    maxContextChars: 48_000,
    costTier: 'warm_dom',
    pricing: { inputPer1M: 0, outputPer1M: 0, tier: 'warm_dom', authorized: true },
    tier: 'deep',
    deprecated: false,
    verifiedAt: VERIFIED_DATE,
    lastVerifiedAt: null
  },
  claude: {
    model: 'claude-web-v3',
    transport: 'warm-dom',
    text: true,
    nativeToolCalling: false,
    domToolShim: true,
    multiTurnTools: true,
    imageInput: true,
    visionWithTools: true,
    imageToolResults: true,
    structuredJson: true,
    streaming: true,
    maxTools: 28,
    contextWindowTokens: 100_000,
    maxContextChars: 60_000,
    costTier: 'warm_dom',
    pricing: { inputPer1M: 0, outputPer1M: 0, tier: 'warm_dom', authorized: true },
    tier: 'deep',
    deprecated: false,
    verifiedAt: VERIFIED_DATE,
    lastVerifiedAt: null
  }
};

/**
 * Dynamically refreshes available free models from live provider `/models` endpoints (TTL-cached).
 * Never burns inference quota — uses read-only `/models` catalog endpoints only.
 */
export async function refreshDynamicCapabilities({ fetchImpl = fetch, force = false } = {}) {
  const now = Date.now();
  if (!force && lastDiscoveryAt > 0 && now - lastDiscoveryAt < DISCOVERY_TTL_MS) {
    return getCapabilitySnapshot();
  }
  lastDiscoveryAt = now;

  // 1. OpenRouter public `/api/v1/models` catalog (zero auth required, live `:free` discovery)
  try {
    const res = await fetchImpl('https://openrouter.ai/api/v1/models', {
      signal: AbortSignal.timeout(8000)
    });
    if (res.ok) {
      const json = await res.json().catch(() => ({}));
      const list = Array.isArray(json?.data) ? json.data : [];
      const freeModels = list.filter((m) => typeof m?.id === 'string' && (m.id.endsWith(':free') || m.id === 'openrouter/free'));
      const visionTools = freeModels
        .filter(
          (m) =>
            (m.architecture?.input_modalities || []).includes('image') &&
            (m.supported_parameters || []).includes('tools')
        )
        .map((m) => m.id);
      const textTools = freeModels
        .filter((m) => (m.supported_parameters || []).includes('tools'))
        .map((m) => m.id);

      if (visionTools.length > 0) {
        PROVIDER_CAPABILITIES.openrouter.visionModel = visionTools[0];
        PROVIDER_CAPABILITIES.openrouter.visionFallbackModels = visionTools.slice(0, 6);
        PROVIDER_CAPABILITIES.openrouter.imageInput = true;
        PROVIDER_CAPABILITIES.openrouter.visionWithTools = true;
      }
      if (textTools.length > 0) {
        PROVIDER_CAPABILITIES.openrouter.fallbackModels = ['openrouter/free', ...textTools.filter((id) => id !== 'openrouter/free')].slice(0, 6);
      }
      for (const m of freeModels.slice(0, 20)) {
        dynamicModelRegistry.set(m.id, {
          id: m.id,
          provider: 'openrouter',
          available: true,
          deprecated: false,
          text: true,
          imageInput: (m.architecture?.input_modalities || []).includes('image'),
          nativeToolCalling: (m.supported_parameters || []).includes('tools'),
          visionWithTools:
            (m.architecture?.input_modalities || []).includes('image') &&
            (m.supported_parameters || []).includes('tools'),
          contextWindowTokens: Number(m.context_length) || 32_768,
          pricing: { inputPer1M: 0, outputPer1M: 0, tier: 'free_api', authorized: true },
          lastVerifiedAt: new Date().toISOString()
        });
      }
      PROVIDER_CAPABILITIES.openrouter.lastVerifiedAt = new Date().toISOString();
    }
  } catch {
    /* keep existing verified fallback catalog */
  }

  // 2. Groq `/openai/v1/models` live discovery (when GROQ_API_KEY is configured)
  if (env.groqApiKey) {
    try {
      const res = await fetchImpl('https://api.groq.com/openai/v1/models', {
        headers: { Authorization: `Bearer ${env.groqApiKey}` },
        signal: AbortSignal.timeout(8000)
      });
      if (res.ok) {
        const json = await res.json().catch(() => ({}));
        const list = Array.isArray(json?.data) ? json.data : [];
        const activeChat = list
          .filter((m) => typeof m?.id === 'string' && !/whisper|tts|guard|embed|audio|safeguard/i.test(m.id))
          .map((m) => m.id);
        if (activeChat.length > 0) {
          const preferred = activeChat.filter((id) => /qwen|gpt-oss|llama-3/i.test(id));
          const ordered = preferred.length > 0 ? preferred : activeChat;
          PROVIDER_CAPABILITIES.groq.fallbackModels = ordered.slice(0, 5);
          if (!activeChat.includes(PROVIDER_CAPABILITIES.groq.model)) {
            PROVIDER_CAPABILITIES.groq.model = ordered[0];
          }
          for (const id of ordered.slice(0, 10)) {
            dynamicModelRegistry.set(id, {
              id,
              provider: 'groq',
              available: true,
              deprecated: false,
              text: true,
              imageInput: /vision|vl|scout|maverick/i.test(id),
              nativeToolCalling: true,
              visionWithTools: /vision|vl|scout|maverick/i.test(id),
              pricing: { inputPer1M: 0, outputPer1M: 0, tier: 'free_api', authorized: true },
              lastVerifiedAt: new Date().toISOString()
            });
          }
          const hasLiveVision = ordered.some((id) => /vision|vl|scout|maverick/i.test(id));
          PROVIDER_CAPABILITIES.groq.imageInput = hasLiveVision;
          PROVIDER_CAPABILITIES.groq.visionWithTools = hasLiveVision;
          PROVIDER_CAPABILITIES.groq.imageToolResults = hasLiveVision;
          PROVIDER_CAPABILITIES.groq.lastVerifiedAt = new Date().toISOString();
        }
      }
    } catch {
      /* keep verified baseline */
    }
  }

  return getCapabilitySnapshot();
}

export function getCapabilitySnapshot() {
  return {
    lastDiscoveryAt: lastDiscoveryAt ? new Date(lastDiscoveryAt).toISOString() : null,
    providers: Object.fromEntries(
      Object.entries(PROVIDER_CAPABILITIES).map(([k, v]) => [k, { ...v }])
    ),
    deprecatedModels: Object.fromEntries(DEPRECATED_MODELS.entries()),
    discoveredModelsCount: dynamicModelRegistry.size
  };
}

export function getProviderCapabilities(provider) {
  const name = typeof provider === 'string' ? provider : provider?.name;
  const known = PROVIDER_CAPABILITIES[name];
  if (known) return known;

  const isApi = provider?.transport === 'api';
  return {
    model: name || 'unknown',
    transport: provider?.transport || 'dom',
    text: true,
    nativeToolCalling: isApi,
    domToolShim: !isApi,
    multiTurnTools: isApi,
    imageInput: Boolean(provider?.supportsImages),
    visionWithTools: Boolean(provider?.supportsImages),
    imageToolResults: Boolean(provider?.supportsImages),
    structuredJson: true,
    streaming: isApi,
    maxTools: isApi ? 64 : 12,
    contextWindowTokens: isApi ? 64_000 : 28_000,
    maxContextChars: isApi ? 64_000 : 28_000,
    costTier: isApi ? 'free_api' : 'warm_dom',
    pricing: { inputPer1M: 0, outputPer1M: 0, tier: isApi ? 'free_api' : 'warm_dom', authorized: true },
    tier: isApi ? 'fast' : 'dom',
    deprecated: false,
    verifiedAt: VERIFIED_DATE,
    lastVerifiedAt: null
  };
}

/**
 * Inspects an OpenAI Chat Completions request to derive exact capability requirements.
 */
export function inspectRequestRequirements({
  messages = [],
  tools = null,
  toolChoice = null,
  responseFormat = null,
  stream = false,
  hasImage = false,
  visionPolicy = null,
  allowPaid = false
}) {
  const toolCount = Array.isArray(tools) ? tools.length : 0;
  const needsTools = toolCount > 0 && toolChoice !== 'none';
  const needsJson =
    responseFormat?.type === 'json_object' || responseFormat?.type === 'json_schema';

  let hasToolHistory = false;
  let needsImageToolResults = false;
  let payloadChars = 0;

  for (const m of messages) {
    if (!m) continue;
    if (m.role === 'tool' || (Array.isArray(m.tool_calls) && m.tool_calls.length > 0)) {
      hasToolHistory = true;
    }
    if (typeof m.content === 'string') {
      payloadChars += m.content.length;
    } else if (Array.isArray(m.content)) {
      for (const part of m.content) {
        if (part?.type === 'text' && typeof part.text === 'string') {
          payloadChars += part.text.length;
        } else if (part?.type === 'image_url') {
          if (m.role === 'tool') needsImageToolResults = true;
        }
      }
    }
  }

  if (needsTools) {
    try {
      payloadChars += JSON.stringify(tools).length;
    } catch {
      payloadChars += toolCount * 500;
    }
  }

  const normalizedVisionPolicy = ['none', 'optional', 'required'].includes(String(visionPolicy || '').toLowerCase())
    ? String(visionPolicy).toLowerCase()
    : hasImage || needsImageToolResults
      ? 'optional'
      : 'none';

  const needsImages = normalizedVisionPolicy !== 'none' && Boolean(hasImage || needsImageToolResults);
  const estimatedTokens = Math.max(16, Math.ceil(payloadChars / 4) + (needsImages ? 600 : 0));

  return {
    needsTools,
    needsMultiTurnTools: needsTools && hasToolHistory,
    needsImages,
    needsVisionWithTools: needsImages && needsTools,
    needsImageToolResults: needsImages && needsImageToolResults,
    needsJson,
    needsStreaming: Boolean(stream),
    visionPolicy: normalizedVisionPolicy,
    allowPaid: Boolean(allowPaid),
    toolCount,
    payloadChars,
    estimatedTokens
  };
}

/**
 * Filters candidate providers against request requirements BEFORE dispatching.
 * Independently checks text, imageInput, tools, combined visionWithTools, multiTurnTools,
 * deprecation status, payload limits, and authorized cost tier.
 */
export function filterCompatibleProviders(
  candidates,
  requirements,
  { isDirect = false, modelOverride = null } = {}
) {
  const compatible = [];
  const skipped = [];

  for (const provider of candidates) {
    if (!provider || !provider.isAvailable()) {
      if (provider) skipped.push({ provider: provider.name, reason: 'unavailable' });
      continue;
    }

    const cap = getProviderCapabilities(provider);

    if (cap.deprecated) {
      skipped.push({ provider: provider.name, reason: 'deprecated_provider' });
      continue;
    }

    if (isDirect && modelOverride && isModelDeprecated(modelOverride)) {
      skipped.push({
        provider: provider.name,
        reason: `deprecated_model:${modelOverride}`,
        replacement: getDeprecationReplacement(modelOverride)
      });
      continue;
    }

    // Cost budget guard: never route to paid providers outside approved budget
    if (!requirements.allowPaid && cap.pricing?.tier === 'paid_api') {
      skipped.push({ provider: provider.name, reason: 'cost_budget_excluded:paid_api' });
      continue;
    }
    if (cap.pricing && cap.pricing.authorized === false) {
      skipped.push({ provider: provider.name, reason: 'unauthorized_pricing_tier' });
      continue;
    }

    // Image capability check
    if (requirements.needsImages && !cap.imageInput) {
      skipped.push({ provider: provider.name, reason: 'unsupported_capability:image_input' });
      continue;
    }

    if (!isDirect) {
      if (requirements.needsTools && !cap.nativeToolCalling && !cap.domToolShim) {
        skipped.push({ provider: provider.name, reason: 'unsupported_capability:tools' });
        continue;
      }

      if (requirements.needsVisionWithTools && !cap.visionWithTools) {
        skipped.push({ provider: provider.name, reason: 'unsupported_capability:vision_with_tools' });
        continue;
      }

      if (requirements.needsImageToolResults && !cap.imageToolResults) {
        skipped.push({ provider: provider.name, reason: 'unsupported_capability:image_tool_results' });
        continue;
      }

      if (requirements.needsMultiTurnTools && !cap.multiTurnTools) {
        skipped.push({ provider: provider.name, reason: 'unsupported_capability:multi_turn_tools' });
        continue;
      }

      if (requirements.needsJson && !cap.structuredJson) {
        skipped.push({ provider: provider.name, reason: 'unsupported_capability:structured_json' });
        continue;
      }

      if (requirements.toolCount > 0 && cap.maxTools > 0 && requirements.toolCount > cap.maxTools) {
        skipped.push({
          provider: provider.name,
          reason: `payload_limit:tool_count_${requirements.toolCount}_gt_${cap.maxTools}`
        });
        continue;
      }

      if (cap.maxContextChars > 0 && requirements.payloadChars > cap.maxContextChars) {
        skipped.push({
          provider: provider.name,
          reason: `payload_limit:chars_${requirements.payloadChars}_gt_${cap.maxContextChars}`
        });
        continue;
      }
    }

    compatible.push(provider);
  }

  // Prioritize native tool-calling API providers ahead of DOM shim fallbacks
  if (!isDirect && requirements.needsTools && compatible.length > 1) {
    const native = compatible.filter((p) => getProviderCapabilities(p).nativeToolCalling);
    const nonNative = compatible.filter((p) => !getProviderCapabilities(p).nativeToolCalling);
    if (native.length > 0) {
      return { compatible: [...native, ...nonNative], skipped };
    }
  }

  return { compatible, skipped };
}
