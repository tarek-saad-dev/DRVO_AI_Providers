/**
 * Provider Capability Registry & Capability-Based Pre-Filtering for DRVO_AI_Providers.
 *
 * Every provider/model declares its verified runtime capabilities so the gateway
 * filters out incompatible models BEFORE sending a request — eliminating wasted
 * retries, false 400/413 failures, and silent fallbacks into non-tool DOM chat UIs.
 */

const VERIFIED_DATE = '2026-12-27';

export const PROVIDER_CAPABILITIES = {
  gemini: {
    model: 'gemini-2.5-flash',
    transport: 'api',
    nativeToolCalling: true,
    multiTurnTools: true,
    imageInput: true,
    imageToolResults: true, // via requestNormalizer tool->user image split
    structuredJson: true,
    streaming: true,
    maxTools: 128,
    maxContextChars: 400_000,
    baseLatencyMs: 1100,
    costTier: 'free_api',
    tier: 'fast',
    verifiedAt: VERIFIED_DATE
  },
  groq: {
    model: 'openai/gpt-oss-120b',
    transport: 'api',
    nativeToolCalling: true,
    multiTurnTools: true,
    imageInput: false,
    imageToolResults: false,
    structuredJson: true,
    streaming: true,
    maxTools: 24, // Free-tier TPM/request-size ceiling; >24 Instinct tools risk 413/429
    maxContextChars: 36_000,
    baseLatencyMs: 650,
    costTier: 'free_api',
    tier: 'fast',
    verifiedAt: VERIFIED_DATE
  },
  cerebras: {
    model: 'llama-3.3-70b',
    transport: 'api',
    nativeToolCalling: true,
    multiTurnTools: true,
    imageInput: false,
    imageToolResults: false,
    structuredJson: true,
    streaming: true,
    maxTools: 24,
    maxContextChars: 32_000,
    baseLatencyMs: 550,
    costTier: 'free_api',
    tier: 'fast',
    verifiedAt: VERIFIED_DATE
  },
  openrouter: {
    model: 'openrouter-free',
    transport: 'api',
    nativeToolCalling: true,
    multiTurnTools: true,
    imageInput: false,
    imageToolResults: false,
    structuredJson: true,
    streaming: true,
    maxTools: 64,
    maxContextChars: 120_000,
    baseLatencyMs: 1800,
    costTier: 'free_api',
    tier: 'fast',
    verifiedAt: VERIFIED_DATE
  },
  cloudflare: {
    model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    transport: 'api',
    nativeToolCalling: false,
    multiTurnTools: false,
    imageInput: false,
    imageToolResults: false,
    structuredJson: true,
    streaming: false,
    maxTools: 0,
    maxContextChars: 24_000,
    tier: 'fast',
    verifiedAt: VERIFIED_DATE
  },
  deepseek: {
    model: 'deepseek-web-v3',
    transport: 'warm-dom',
    nativeToolCalling: false,
    domToolShim: true,
    multiTurnTools: true,
    imageInput: true,
    imageToolResults: true,
    structuredJson: true,
    streaming: true,
    maxTools: 16,
    maxContextChars: 48_000,
    tier: 'deep',
    verifiedAt: VERIFIED_DATE
  },
  'gemini-web': {
    model: 'gemini-web-v3',
    transport: 'warm-dom',
    nativeToolCalling: false,
    domToolShim: true,
    multiTurnTools: true,
    imageInput: true,
    imageToolResults: true,
    structuredJson: true,
    streaming: true,
    maxTools: 16,
    maxContextChars: 48_000,
    baseLatencyMs: 11500,
    costTier: 'warm_dom',
    tier: 'deep',
    verifiedAt: VERIFIED_DATE
  },
  chatgpt: {
    model: 'chatgpt-web-v3',
    transport: 'warm-dom',
    nativeToolCalling: false,
    domToolShim: true,
    multiTurnTools: false,
    imageInput: true,
    imageToolResults: true,
    structuredJson: true,
    streaming: true,
    maxTools: 12,
    maxContextChars: 40_000,
    tier: 'deep',
    verifiedAt: VERIFIED_DATE
  },
  qwen: {
    model: 'qwen-web-v3',
    transport: 'warm-dom',
    nativeToolCalling: false,
    domToolShim: true,
    multiTurnTools: true,
    imageInput: true,
    imageToolResults: true,
    structuredJson: true,
    streaming: true,
    maxTools: 16,
    maxContextChars: 48_000,
    tier: 'deep',
    verifiedAt: VERIFIED_DATE
  },
  claude: {
    model: 'claude-web-v3',
    transport: 'warm-dom',
    nativeToolCalling: false,
    domToolShim: true,
    multiTurnTools: true,
    imageInput: true,
    imageToolResults: true,
    structuredJson: true,
    streaming: true,
    maxTools: 16,
    maxContextChars: 60_000,
    tier: 'deep',
    verifiedAt: VERIFIED_DATE
  }
};

export function getProviderCapabilities(provider) {
  const name = typeof provider === 'string' ? provider : provider?.name;
  const known = PROVIDER_CAPABILITIES[name];
  if (known) return known;

  const isApi = provider?.transport === 'api';
  return {
    model: name || 'unknown',
    transport: provider?.transport || 'dom',
    nativeToolCalling: isApi,
    domToolShim: !isApi,
    multiTurnTools: isApi,
    imageInput: Boolean(provider?.supportsImages),
    imageToolResults: Boolean(provider?.supportsImages),
    structuredJson: true,
    streaming: isApi,
    maxTools: isApi ? 64 : 12,
    maxContextChars: isApi ? 64_000 : 28_000,
    tier: isApi ? 'fast' : 'dom',
    verifiedAt: VERIFIED_DATE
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
  hasImage = false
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

  return {
    needsTools,
    needsMultiTurnTools: needsTools && hasToolHistory,
    needsImages: Boolean(hasImage || needsImageToolResults),
    needsImageToolResults,
    needsJson,
    needsStreaming: Boolean(stream),
    toolCount,
    payloadChars
  };
}

/**
 * Filters candidate providers against request requirements BEFORE dispatching.
 * Returns `{ compatible, skipped }` so traces explicitly document why any provider was skipped.
 */
export function filterCompatibleProviders(candidates, requirements, { isDirect = false } = {}) {
  const compatible = [];
  const skipped = [];

  for (const provider of candidates) {
    if (!provider || !provider.isAvailable()) {
      if (provider) skipped.push({ provider: provider.name, reason: 'unavailable' });
      continue;
    }

    const cap = getProviderCapabilities(provider);

    // Direct mode still checks hard physical impossibilities (e.g. text-only API + image)
    if (requirements.needsImages && !cap.imageInput && !provider.supportsImages) {
      skipped.push({ provider: provider.name, reason: 'unsupported_capability:image_input' });
      continue;
    }

    if (!isDirect) {
      if (requirements.needsTools && !cap.nativeToolCalling && !cap.domToolShim) {
        skipped.push({ provider: provider.name, reason: 'unsupported_capability:tools' });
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

  // If tools are required and at least one Native Tool-Calling API provider is compatible,
  // prioritize native API providers ahead of DOM shim fallbacks so we never jump to DOM early.
  if (!isDirect && requirements.needsTools && compatible.length > 1) {
    const native = compatible.filter((p) => getProviderCapabilities(p).nativeToolCalling);
    const nonNative = compatible.filter((p) => !getProviderCapabilities(p).nativeToolCalling);
    if (native.length > 0) {
      return { compatible: [...native, ...nonNative], skipped };
    }
  }

  return { compatible, skipped };
}
