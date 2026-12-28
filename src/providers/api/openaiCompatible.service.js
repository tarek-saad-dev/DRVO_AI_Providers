import fs from 'node:fs';
import {
  isModelDeprecated,
  markModelDeprecated,
  recordModelVerification
} from '../../config/capabilities.js';
import {
  extractUpstreamError,
  normalizeMessagesForProvider,
  normalizeToolsForProvider
} from '../../services/requestNormalizer.js';
import { thoughtSignatureStore } from '../../services/thoughtSignatureStore.js';
import {
  classifyError,
  parseDurationHeaderMs,
  recordQuotaHeaders
} from '../../utils/circuitBreaker.js';

async function discoverFirstChatModel(baseUrl, apiKey, extraHeaders = {}) {
  try {
    const modelsUrl = baseUrl.replace(/\/chat\/completions\/?$/, '/models');
    const res = await fetch(modelsUrl, {
      headers: { Authorization: `Bearer ${apiKey}`, ...extraHeaders }
    });
    if (!res.ok) return null;
    const json = await res.json().catch(() => ({}));
    const list = Array.isArray(json?.data) ? json.data : [];
    const preferred = list.find(
      (m) =>
        typeof m?.id === 'string' &&
        !/whisper|guard|tts|embed|audio|vision-preview/i.test(m.id) &&
        /llama|qwen|gpt-oss|gemma|mixtral|deepseek/i.test(m.id)
    );
    return preferred?.id || list[0]?.id || null;
  } catch {
    return null;
  }
}

function buildMessagesPayload({ messages, message, image, supportsImages }) {
  if (Array.isArray(messages) && messages.length > 0) {
    return messages;
  }

  let content = message;
  if (image && supportsImages) {
    let buffer;
    let mimeType = 'image/png';
    if (typeof image === 'string') {
      buffer = fs.readFileSync(image);
      if (/\.jpe?g$/i.test(image)) mimeType = 'image/jpeg';
      else if (/\.webp$/i.test(image)) mimeType = 'image/webp';
      else if (/\.gif$/i.test(image)) mimeType = 'image/gif';
    } else {
      buffer = image.buffer;
      mimeType = image.mimeType || 'image/png';
    }

    const dataUrl = `data:${mimeType};base64,${buffer.toString('base64')}`;
    content = [
      { type: 'text', text: message || 'Describe this image.' },
      { type: 'image_url', image_url: { url: dataUrl } }
    ];
  }

  return [{ role: 'user', content }];
}

/**
 * Parses an upstream OpenAI SSE stream and invokes `onChunk(textDelta)` live.
 * Also reassembles content and streamed tool_calls for the final return value.
 */
async function consumeSseResponse(response, onChunk) {
  const reader = response.body?.getReader();
  if (!reader) return { reply: '', toolCalls: null, finishReason: 'stop', model: null };

  const decoder = new TextDecoder();
  let buffer = '';
  let fullContent = '';
  let finishReason = 'stop';
  let actualModel = null;
  const toolCallsByIndex = new Map();

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || !line.startsWith('data:')) continue;
      const dataStr = line.slice(5).trim();
      if (dataStr === '[DONE]') continue;

      let parsed;
      try {
        parsed = JSON.parse(dataStr);
      } catch {
        continue;
      }

      if (parsed.model) actualModel = parsed.model;
      const choice = parsed.choices?.[0];
      if (!choice) continue;
      if (choice.finish_reason) finishReason = choice.finish_reason;

      const delta = choice.delta || {};
      if (typeof delta.content === 'string' && delta.content.length > 0) {
        fullContent += delta.content;
        if (typeof onChunk === 'function') {
          onChunk(delta.content);
        }
      }

      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const idx = tc.index ?? 0;
          const existing = toolCallsByIndex.get(idx) || {
            id: tc.id || `call_${idx}`,
            type: 'function',
            function: { name: '', arguments: '' }
          };
          if (tc.id) existing.id = tc.id;
          if (tc.extra_content) existing.extra_content = tc.extra_content;
          if (tc.function?.name) existing.function.name += tc.function.name;
          if (tc.function?.arguments) existing.function.arguments += tc.function.arguments;
          toolCallsByIndex.set(idx, existing);
        }
      }
    }
  }

  const toolCalls = toolCallsByIndex.size > 0 ? [...toolCallsByIndex.values()] : null;
  return {
    reply: fullContent.trim() || null,
    toolCalls,
    finishReason: toolCalls ? 'tool_calls' : finishReason,
    model: actualModel
  };
}

/**
 * Generic OpenAI-compatible Chat Completions client powering fast, zero-browser
 * Free-Tier API providers (GroqCloud, Cerebras Cloud, OpenRouter, Google Gemini, Cloudflare Workers AI).
 */
export async function runOpenAiCompatiblePrompt({
  providerName,
  baseUrl,
  apiKey,
  model,
  message = '',
  messages = null,
  image = null,
  tools = null,
  toolChoice = null,
  responseFormat = null,
  temperature = undefined,
  maxTokens = 4096,
  stream = false,
  onChunk = null,
  supportsImages = false,
  visionModel = null,
  timeoutMs = 45000,
  extraHeaders = {},
  autoDiscoverModelOn404 = false,
  fallbackModelsOn429 = [],
  visionFallbackModelsOn429 = [],
  deadlineAt = null,
  maxModelRetries = 2
}) {
  if (!apiKey) {
    const err = new Error(`Provider "${providerName}" is not configured (missing API key in .env).`);
    err.statusCode = 401;
    throw err;
  }

  if (image && !supportsImages) {
    const err = new Error(
      `API provider "${providerName}" is configured for text-only. Use "gemini", "chatgpt", "qwen", "deepseek", "grepkit", or "auto" for images.`
    );
    err.statusCode = 400;
    throw err;
  }

  const rawMessages = buildMessagesPayload({ messages, message, image, supportsImages });
  const normalizedMessages = normalizeMessagesForProvider(rawMessages, providerName, { supportsImages });
  const {
    messages: finalMessages,
    restoredCount: sigRestored,
    fallbackCount: sigFallback
  } = thoughtSignatureStore.rehydrateMessages(normalizedMessages, providerName);
  const signatureTrace =
    sigRestored > 0 || sigFallback > 0
      ? { restoredCount: sigRestored, fallbackCount: sigFallback }
      : null;
  const normalizedTools = normalizeToolsForProvider(tools, providerName);
  const shouldStream = Boolean(stream && typeof onChunk === 'function');

  const controller = new AbortController();
  const effectiveTimeoutMs = deadlineAt
    ? Math.max(2500, Math.min(timeoutMs, deadlineAt - Date.now()))
    : timeoutMs;
  const timer = setTimeout(() => controller.abort(), effectiveTimeoutMs);
  const startedAt = Date.now();

  try {
    const sendRequest = async (targetModel) => {
      const reqBody = {
        model: targetModel,
        max_tokens: maxTokens || 4096,
        messages: finalMessages
      };
      if (typeof temperature === 'number') reqBody.temperature = temperature;
      if (Array.isArray(normalizedTools) && normalizedTools.length > 0) {
        reqBody.tools = normalizedTools;
        if (toolChoice !== undefined && toolChoice !== null) reqBody.tool_choice = toolChoice;
      }
      if (responseFormat && typeof responseFormat === 'object') {
        reqBody.response_format = responseFormat;
      }
      if (shouldStream) {
        reqBody.stream = true;
      }

      const response = await fetch(baseUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
          ...extraHeaders
        },
        body: JSON.stringify(reqBody),
        signal: controller.signal
      });

      if (shouldStream && response.ok) {
        return { response, data: null, targetModel, streamed: true };
      }

      const data = await response.json().catch(() => ({}));
      return { response, data, targetModel, streamed: false };
    };

    const requestHasImages =
      Boolean(image) ||
      finalMessages.some(
        (m) => Array.isArray(m?.content) && m.content.some((p) => p?.type === 'image_url')
      );
    const rawPrimary = requestHasImages && visionModel ? visionModel : model;
    const rawFallbacks =
      requestHasImages && visionFallbackModelsOn429.length > 0
        ? visionFallbackModelsOn429
        : fallbackModelsOn429;
    // Skip any models already known to be deprecated unless explicitly forced with no alternative
    const activeFallbacks = (rawFallbacks || []).filter((id) => id && !isModelDeprecated(id));
    const primaryModel =
      isModelDeprecated(rawPrimary) && activeFallbacks.length > 0 ? activeFallbacks[0] : rawPrimary;

    const handleDeprecationIf404 = (respStatus, errData, triedModel) => {
      if (respStatus !== 404) return;
      const errText = extractUpstreamError(errData, respStatus, providerName);
      if (/no longer available|decommissioned|not found|deprecated/i.test(errText)) {
        const repMatch = /models\/([a-z0-9._:-]+)/i.exec(errText);
        markModelDeprecated(providerName, triedModel, repMatch?.[1] || null, errText.slice(0, 120));
      }
    };

    let { response, data, targetModel, streamed } = await sendRequest(primaryModel);
    recordQuotaHeaders(providerName, response.headers, { tokensUsed: data?.usage?.total_tokens || 0 });
    handleDeprecationIf404(response.status, data, targetModel);

    if (response.status === 404 && autoDiscoverModelOn404 && !requestHasImages) {
      const discovered = await discoverFirstChatModel(baseUrl, apiKey, extraHeaders);
      if (discovered && discovered !== primaryModel && !isModelDeprecated(discovered)) {
        ({ response, data, targetModel, streamed } = await sendRequest(discovered));
        recordQuotaHeaders(providerName, response.headers, { tokensUsed: data?.usage?.total_tokens || 0 });
      }
    }

    // Bounded model rotation within the same provider (honors maxModelRetries & total deadline)
    if (
      (response.status === 429 || response.status === 404 || response.status === 503) &&
      activeFallbacks.length > 0
    ) {
      let rotations = 0;
      for (const altModel of activeFallbacks) {
        if (!altModel || altModel === targetModel || isModelDeprecated(altModel)) continue;
        if (rotations >= maxModelRetries) break;
        if (deadlineAt && Date.now() >= deadlineAt - 2000) break;
        rotations += 1;
        const retry = await sendRequest(altModel);
        recordQuotaHeaders(providerName, retry.response.headers, {
          tokensUsed: retry.data?.usage?.total_tokens || 0
        });
        handleDeprecationIf404(retry.response.status, retry.data, altModel);
        if (retry.response.ok) {
          ({ response, data, targetModel, streamed } = retry);
          break;
        }
      }
    }

    if (!response.ok) {
      const msg = extractUpstreamError(data, response.status, providerName);
      const err = new Error(msg);
      err.statusCode = response.status >= 400 && response.status < 600 ? response.status : 502;
      err.errorCategory = classifyError(msg, err.statusCode);
      const retryMs = parseDurationHeaderMs(response.headers.get('retry-after'));
      if (retryMs && retryMs > 0) {
        err.retryAfterMs = retryMs;
      }
      throw err;
    }

    recordModelVerification(providerName, targetModel, {
      text: true,
      ...(requestHasImages ? { imageInput: true } : {}),
      ...(Array.isArray(normalizedTools) && normalizedTools.length > 0 ? { nativeToolCalling: true } : {}),
      ...(requestHasImages && Array.isArray(normalizedTools) && normalizedTools.length > 0
        ? { visionWithTools: true }
        : {})
    });

    if (streamed) {
      let ttftMs = null;
      const wrappedChunk = (delta) => {
        if (ttftMs === null && delta) ttftMs = Date.now() - startedAt;
        onChunk?.(delta);
      };
      const streamRes = await consumeSseResponse(response, wrappedChunk);
      if (streamRes.toolCalls?.length) {
        thoughtSignatureStore.remember(streamRes.toolCalls, {
          provider: providerName,
          model: streamRes.model || targetModel
        });
      }
      return {
        ok: true,
        provider: providerName,
        transport: 'api',
        model: streamRes.model || targetModel,
        submitted: true,
        timing: { queueWaitMs: 0, initMs: 0, ttftMs: ttftMs ?? Date.now() - startedAt },
        steps: [{ action: 'api_stream', target: baseUrl, model: targetModel }],
        reply: streamRes.reply,
        toolCalls: streamRes.toolCalls,
        finishReason: streamRes.finishReason,
        signatureTrace
      };
    }

    const choice = data?.choices?.[0] || {};
    const msgObj = choice.message || {};
    const reply = typeof msgObj.content === 'string' ? msgObj.content.trim() : null;
    const toolCalls = Array.isArray(msgObj.tool_calls) && msgObj.tool_calls.length > 0 ? msgObj.tool_calls : null;
    if (toolCalls?.length) {
      thoughtSignatureStore.remember(toolCalls, {
        provider: providerName,
        model: data?.model || targetModel
      });
    }

    return {
      ok: true,
      provider: providerName,
      transport: 'api',
      model: data?.model || targetModel,
      submitted: true,
      timing: { queueWaitMs: 0, initMs: 0, ttftMs: Date.now() - startedAt },
      steps: [{ action: 'api_request', target: baseUrl, model: targetModel }],
      reply,
      toolCalls,
      finishReason: choice.finish_reason || (toolCalls ? 'tool_calls' : 'stop'),
      usage: data?.usage || null,
      signatureTrace
    };
  } finally {
    clearTimeout(timer);
  }
}
