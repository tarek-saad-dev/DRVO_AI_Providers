import fs from 'node:fs';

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
  image = null,
  supportsImages = false,
  timeoutMs = 45000,
  extraHeaders = {},
  autoDiscoverModelOn404 = false
}) {
  if (!apiKey) {
    const err = new Error(`Provider "${providerName}" is not configured (missing API key in .env).`);
    err.statusCode = 401;
    throw err;
  }

  if (image && !supportsImages) {
    const err = new Error(
      `API provider "${providerName}" is configured for text-only. Use "gemini", "chatgpt", "deepseek", "grepkit", or "auto" for images.`
    );
    err.statusCode = 400;
    throw err;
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

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const sendRequest = async (targetModel) => {
      const response = await fetch(baseUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
          ...extraHeaders
        },
        body: JSON.stringify({
          model: targetModel,
          max_tokens: 4096,
          messages: [{ role: 'user', content }]
        }),
        signal: controller.signal
      });
      const data = await response.json().catch(() => ({}));
      return { response, data, targetModel };
    };

    let { response, data, targetModel } = await sendRequest(model);

    if (response.status === 404 && autoDiscoverModelOn404) {
      const discovered = await discoverFirstChatModel(baseUrl, apiKey, extraHeaders);
      if (discovered && discovered !== model) {
        ({ response, data, targetModel } = await sendRequest(discovered));
      }
    }

    if (!response.ok) {
      const msg = data?.error?.message || data?.message || `HTTP ${response.status} from ${providerName}`;
      const err = new Error(msg);
      err.statusCode = response.status >= 400 && response.status < 600 ? response.status : 502;
      throw err;
    }

    const reply = data?.choices?.[0]?.message?.content?.trim() || null;

    return {
      ok: true,
      provider: providerName,
      transport: 'api',
      model: data?.model || targetModel,
      submitted: true,
      steps: [{ action: 'api_request', target: baseUrl, model: targetModel }],
      reply
    };
  } finally {
    clearTimeout(timer);
  }
}
