import fs from 'node:fs';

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
  extraHeaders = {}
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
    const response = await fetch(baseUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        ...extraHeaders
      },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content }]
      }),
      signal: controller.signal
    });

    const data = await response.json().catch(() => ({}));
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
      model: data?.model || model,
      submitted: true,
      steps: [{ action: 'api_request', target: baseUrl, model }],
      reply
    };
  } finally {
    clearTimeout(timer);
  }
}
