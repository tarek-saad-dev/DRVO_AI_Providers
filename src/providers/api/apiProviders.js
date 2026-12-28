import { env } from '../../config/env.js';
import { runOpenAiCompatiblePrompt } from './openaiCompatible.service.js';

/**
 * Registry of zero-browser, ultra-fast Free-Tier OpenAI-compatible API providers.
 * Each provider automatically becomes available as soon as its API key is set in .env.
 */
export function buildApiProviders() {
  return {
    groq: {
      name: 'groq',
      transport: 'api',
      supportsImages: true,
      isAvailable: () => Boolean(env.groqApiKey),
      run: (payload) =>
        runOpenAiCompatiblePrompt({
          providerName: 'groq',
          baseUrl: 'https://api.groq.com/openai/v1/chat/completions',
          apiKey: env.groqApiKey,
          ...payload,
          model: payload.model || env.groqModel,
          visionModel: 'meta-llama/llama-4-scout-17b-16e-instruct',
          supportsImages: true,
          autoDiscoverModelOn404: true,
          fallbackModelsOn429: ['llama-3.3-70b-versatile', 'openai/gpt-oss-120b', 'llama-3.1-8b-instant'],
          visionFallbackModelsOn429: ['meta-llama/llama-4-maverick-17b-128e-instruct']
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
          model: payload.model || env.cerebrasModel,
          supportsImages: false,
          autoDiscoverModelOn404: true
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
          model: payload.model || env.geminiModel,
          supportsImages: true,
          fallbackModelsOn429: ['gemini-2.5-flash-lite', 'gemini-2.0-flash', 'gemini-2.0-flash-lite']
        })
    },
    openrouter: {
      name: 'openrouter',
      transport: 'api',
      supportsImages: true,
      isAvailable: () => Boolean(env.openrouterApiKey),
      run: (payload) =>
        runOpenAiCompatiblePrompt({
          providerName: 'openrouter',
          baseUrl: 'https://openrouter.ai/api/v1/chat/completions',
          apiKey: env.openrouterApiKey,
          ...payload,
          model: payload.model || env.openrouterModel,
          visionModel: 'google/gemini-2.0-flash-exp:free',
          supportsImages: true,
          fallbackModelsOn429: ['meta-llama/llama-3.3-70b-instruct:free', 'qwen/qwen3-32b:free'],
          visionFallbackModelsOn429: ['meta-llama/llama-4-scout:free', 'qwen/qwen2.5-vl-72b-instruct:free'],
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
