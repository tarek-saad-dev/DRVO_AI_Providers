import { env } from '../../config/env.js';
import { PROVIDER_CAPABILITIES } from '../../config/capabilities.js';
import { runOpenAiCompatiblePrompt } from './openaiCompatible.service.js';

/**
 * Registry of zero-browser, ultra-fast Free-Tier OpenAI-compatible API providers.
 * Reads live-verified model IDs & fallback lists dynamically from PROVIDER_CAPABILITIES
 * so runtime discovery & deprecation checks immediately take effect without restart.
 */
export function buildApiProviders() {
  return {
    groq: {
      name: 'groq',
      transport: 'api',
      get supportsImages() {
        return Boolean(PROVIDER_CAPABILITIES.groq.imageInput);
      },
      isAvailable: () => Boolean(env.groqApiKey),
      run: (payload) =>
        runOpenAiCompatiblePrompt({
          providerName: 'groq',
          baseUrl: 'https://api.groq.com/openai/v1/chat/completions',
          apiKey: env.groqApiKey,
          ...payload,
          model: payload.model || PROVIDER_CAPABILITIES.groq.model || env.groqModel,
          supportsImages: Boolean(PROVIDER_CAPABILITIES.groq.imageInput),
          autoDiscoverModelOn404: false, // Never silently swap a requested/deprecated model behind routing's back
          fallbackModelsOn429: PROVIDER_CAPABILITIES.groq.fallbackModels || ['openai/gpt-oss-120b', 'openai/gpt-oss-20b']
        })
    },
    cerebras: {
      name: 'cerebras',
      transport: 'api',
      supportsImages: false,
      isAvailable: () => Boolean(env.cerebrasApiKey),
      run: (payload) =>
        runOpenAiCompatiblePrompt({
          providerName: 'cerebras',
          baseUrl: 'https://api.cerebras.ai/v1/chat/completions',
          apiKey: env.cerebrasApiKey,
          ...payload,
          model: payload.model || PROVIDER_CAPABILITIES.cerebras.model || env.cerebrasModel,
          supportsImages: false,
          autoDiscoverModelOn404: false
        })
    },
    gemini: {
      name: 'gemini',
      transport: 'api',
      supportsImages: true,
      isAvailable: () => Boolean(env.geminiApiKey),
      run: (payload) =>
        runOpenAiCompatiblePrompt({
          providerName: 'gemini',
          baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
          apiKey: env.geminiApiKey,
          ...payload,
          model: payload.model || env.geminiModel || PROVIDER_CAPABILITIES.gemini.model,
          supportsImages: true,
          fallbackModelsOn429: PROVIDER_CAPABILITIES.gemini.fallbackModels || ['gemini-3.5-flash-lite', 'gemini-3.8-flash'],
          visionFallbackModelsOn429: PROVIDER_CAPABILITIES.gemini.fallbackModels || ['gemini-3.5-flash-lite', 'gemini-3.8-flash']
        })
    },
    openrouter: {
      name: 'openrouter',
      transport: 'api',
      get supportsImages() {
        return Boolean(PROVIDER_CAPABILITIES.openrouter.imageInput);
      },
      isAvailable: () => Boolean(env.openrouterApiKey),
      run: (payload) =>
        runOpenAiCompatiblePrompt({
          providerName: 'openrouter',
          baseUrl: 'https://openrouter.ai/api/v1/chat/completions',
          apiKey: env.openrouterApiKey,
          ...payload,
          model: payload.model || env.openrouterModel || PROVIDER_CAPABILITIES.openrouter.model,
          visionModel: PROVIDER_CAPABILITIES.openrouter.visionModel || 'nvidia/nemotron-3.5-super-vl:free',
          supportsImages: Boolean(PROVIDER_CAPABILITIES.openrouter.imageInput),
          fallbackModelsOn429: PROVIDER_CAPABILITIES.openrouter.fallbackModels || ['openrouter/free'],
          visionFallbackModelsOn429: PROVIDER_CAPABILITIES.openrouter.visionFallbackModels || [
            'nvidia/nemotron-3.5-super-vl:free',
            'openrouter/free',
            'google/gemma-4-31b-it:free',
            'google/gemma-4-26b-a4b-it:free'
          ],
          extraHeaders: {
            'HTTP-Referer': 'https://ai-providers.drvotech.com',
            'X-Title': 'DRVO_AI_Providers'
          }
        })
    },
    cloudflare: {
      name: 'cloudflare',
      transport: 'api',
      supportsImages: false,
      isAvailable: () => Boolean(env.cloudflareApiKey && env.cloudflareAccountId),
      run: (payload) =>
        runOpenAiCompatiblePrompt({
          providerName: 'cloudflare',
          baseUrl: `https://api.cloudflare.com/client/v4/accounts/${env.cloudflareAccountId}/ai/v1/chat/completions`,
          apiKey: env.cloudflareApiKey,
          ...payload,
          model: payload.model || env.cloudflareModel,
          supportsImages: false
        })
    }
  };
}
