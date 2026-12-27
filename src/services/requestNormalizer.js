/**
 * Provider-Specific Message & JSON Schema Normalizer + Upstream Error Extractor.
 *
 * Ensures OpenAI-compatible requests from Instinct (pi-ai / TypeBox schemas,
 * multimodal tool results, developer role, etc.) conform cleanly to each upstream
 * provider's strict wire format without silent HTTP 400 rejections.
 */

/**
 * Extracts exact error text from upstream API responses — including Google Gemini's
 * OpenAI-compat array error format `[{ error: { code, message } }]`.
 */
export function extractUpstreamError(data, status, providerName) {
  const root = Array.isArray(data) ? data[0] : data;
  const msg =
    root?.error?.message ||
    (typeof root?.error === 'string' ? root.error : null) ||
    root?.message ||
    `HTTP ${status} from ${providerName}`;
  return String(msg).slice(0, 500);
}

/**
 * Recursively sanitizes a JSON Schema object for strict upstream tool validators
 * (especially Google Gemini OpenAI-compat & Groq).
 */
export function sanitizeToolSchema(schema, providerName = 'generic') {
  if (!schema || typeof schema !== 'object') {
    return { type: 'object', properties: {} };
  }
  if (Array.isArray(schema)) {
    return schema.map((item) => sanitizeToolSchema(item, providerName));
  }

  const isGemini = providerName === 'gemini';
  const out = {};

  // Flatten nullable anyOf/oneOf: [{ type: "string", ... }, { type: "null" }] -> { type: "string", ... }
  const union = Array.isArray(schema.anyOf)
    ? schema.anyOf
    : Array.isArray(schema.oneOf)
      ? schema.oneOf
      : null;
  if (union && isGemini) {
    const nonNull = union.filter((branch) => branch && branch.type !== 'null');
    if (nonNull.length === 1) {
      const flattened = sanitizeToolSchema(nonNull[0], providerName);
      if (schema.description && !flattened.description) {
        flattened.description = schema.description;
      }
      return flattened;
    }
    // Enum union of const literals: [{ const: "a" }, { const: "b" }] -> { type: "string", enum: ["a", "b"] }
    if (nonNull.length > 0 && nonNull.every((b) => typeof b?.const === 'string')) {
      return {
        type: 'string',
        enum: nonNull.map((b) => b.const),
        ...(schema.description ? { description: schema.description } : {})
      };
    }
  }

  for (const [k, v] of Object.entries(schema)) {
    if (v === undefined) continue;
    // Strip meta / unsupported keywords
    if (k === '$schema' || k === '$id' || k === 'strict' || k === 'examples' || k === 'default') {
      continue;
    }
    if (isGemini && (k === 'additionalProperties' || k === 'patternProperties' || k === 'minLength' || k === 'maxLength')) {
      continue;
    }
    if (k === 'const') {
      if (typeof v === 'string') out.type = out.type || 'string';
      else if (typeof v === 'number') out.type = out.type || 'number';
      else if (typeof v === 'boolean') out.type = out.type || 'boolean';
      out.enum = [v];
      continue;
    }
    if (k === 'properties' && v && typeof v === 'object' && !Array.isArray(v)) {
      const props = {};
      for (const [pk, pv] of Object.entries(v)) {
        props[pk] = sanitizeToolSchema(pv, providerName);
      }
      out.properties = props;
      continue;
    }
    if (k === 'items' && v && typeof v === 'object') {
      out.items = sanitizeToolSchema(v, providerName);
      continue;
    }
    if ((k === 'anyOf' || k === 'oneOf' || k === 'allOf') && Array.isArray(v)) {
      out[k] = v.map((branch) => sanitizeToolSchema(branch, providerName));
      continue;
    }
    out[k] = v;
  }

  if (out.type === 'object' && !out.properties) {
    out.properties = {};
  }
  return out;
}

/**
 * Normalizes OpenAI `tools` array for a target API provider.
 */
export function normalizeToolsForProvider(tools, providerName = 'generic') {
  if (!Array.isArray(tools) || tools.length === 0) return null;

  return tools
    .filter((t) => t && (t.function?.name || t.name))
    .map((t) => {
      const fn = t.function || t;
      const sanitizedParams = sanitizeToolSchema(
        fn.parameters || { type: 'object', properties: {} },
        providerName
      );
      return {
        type: 'function',
        function: {
          name: fn.name,
          description: String(fn.description || '').slice(0, 1024),
          parameters: sanitizedParams
        }
      };
    });
}

/**
 * Normalizes OpenAI `messages` array for a target API provider:
 * - Maps `role: "developer"` -> `"system"` for providers that do not support `developer`.
 * - Splits multimodal `role: "tool"` messages containing `image_url` into a text `tool`
 *   message followed by a `user` image message (required by Gemini & OpenAI-compat APIs).
 * - Strips images safely if a text-only provider is explicitly targeted without vision.
 */
export function normalizeMessagesForProvider(messages, providerName = 'generic', { supportsImages = true } = {}) {
  if (!Array.isArray(messages)) return [];

  const normalized = [];

  for (const raw of messages) {
    if (!raw || typeof raw !== 'object') continue;
    const msg = { ...raw };

    // Map developer -> system for Gemini/Groq/Cerebras/OpenRouter
    if (msg.role === 'developer') {
      msg.role = 'system';
    }

    // Handle multimodal tool results (e.g., screenshot returned from computer/browser tool)
    if (msg.role === 'tool' && Array.isArray(msg.content)) {
      const textParts = [];
      const imageParts = [];
      for (const part of msg.content) {
        if (!part) continue;
        if (part.type === 'text' && typeof part.text === 'string') {
          textParts.push(part.text);
        } else if (part.type === 'image_url' && part.image_url?.url) {
          imageParts.push(part);
        }
      }

      normalized.push({
        role: 'tool',
        tool_call_id: msg.tool_call_id,
        ...(msg.name ? { name: msg.name } : {}),
        content: textParts.join('\n').trim() || (imageParts.length > 0 ? '(see attached image)' : '(ok)')
      });

      if (imageParts.length > 0 && supportsImages) {
        normalized.push({
          role: 'user',
          content: [
            { type: 'text', text: 'Attached image(s) from tool result:' },
            ...imageParts
          ]
        });
      }
      continue;
    }

    // Ensure system message content is plain string
    if (msg.role === 'system' && Array.isArray(msg.content)) {
      msg.content = msg.content
        .map((p) => (p?.type === 'text' ? p.text : ''))
        .filter(Boolean)
        .join('\n');
    }

    // Ensure assistant content is never undefined when no tool_calls
    if (msg.role === 'assistant' && msg.content === undefined && !msg.tool_calls) {
      msg.content = '';
    }

    normalized.push(msg);
  }

  return normalized;
}
