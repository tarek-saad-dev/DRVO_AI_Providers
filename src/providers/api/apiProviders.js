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
      supportsImages: false,
      isAvailable: () => Boolean(env.groqApiKey),
      run: (payload) =>
        runOpenAiCompatiblePrompt({
          providerName: 'groq',
          baseUrl: 'https://api.groq.com/openai/v1/chat/completions',
          apiKey: env.groqApiKey,
          model: env.groqModel,
          ...payload,
          supportsImages: false,
          autoDiscoverModelOn404: true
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
          model: env.cerebrasModel,
          ...payload,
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
          model: env.geminiModel,
          ...payload,
          supportsImages: true
        })
    },
    openrouter: {
      name: 'openrouter',
      transport: 'api',
      supportsImages: false,
      isAvailable: () => Boolean(env.openrouterApiKey),
      run: (payload) =>
        runOpenAiCompatiblePrompt({
          providerName: 'openrouter',
          baseUrl: 'https://openrouter.ai/api/v1/chat/completions',
          apiKey: env.openrouterApiKey,
          model: env.openrouterModel,
          ...payload,
          supportsImages: false,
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
          model: env.cloudflareModel,
          ...payload,
          supportsImages: false
        })
    }
  };
}
