import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { runOpenAiCompatiblePrompt } from '../providers/api/openaiCompatible.service.js';

/**
 * Extracts text and optional image attachment from OpenAI chat messages array.
 * Supports:
 * - string content
 * - multipart array content with { type: "text" } and { type: "image_url", image_url: { url } }
 * - assistant tool_calls & tool role messages
 */
async function extractMessageParts(msg) {
  const textParts = [];
  let image = null;

  if (typeof msg.content === 'string') {
    if (msg.content.trim()) textParts.push(msg.content);
  } else if (Array.isArray(msg.content)) {
    for (const part of msg.content) {
      if (!part) continue;
      if (part.type === 'text' && typeof part.text === 'string') {
        textParts.push(part.text);
      } else if (part.type === 'image_url' && part.image_url?.url) {
        const url = String(part.image_url.url);
        const dataMatch = url.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/s);
        if (dataMatch) {
          const mimeType = dataMatch[1];
          const ext = mimeType.split('/')[1]?.replace('jpeg', 'jpg') || 'png';
          image = {
            name: `upload.${ext}`,
            mimeType,
            buffer: Buffer.from(dataMatch[2], 'base64')
          };
        } else if (/^https?:\/\//i.test(url)) {
          try {
            const resp = await fetch(url);
            if (resp.ok) {
              const mimeType = (resp.headers.get('content-type') || 'image/png').split(';')[0];
              const ext = mimeType.split('/')[1]?.replace('jpeg', 'jpg') || 'png';
              const arrayBuf = await resp.arrayBuffer();
              image = {
                name: `remote.${ext}`,
                mimeType,
                buffer: Buffer.from(arrayBuf)
              };
            }
          } catch {
            // Keep URL reference in text if image download fails
            textParts.push(`[Image URL: ${url}]`);
          }
        }
      }
    }
  }

  if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
    const callsText = msg.tool_calls
      .map((tc) =>
        `<tool_call>${JSON.stringify({
          name: tc.function?.name,
          arguments: safeJsonParse(tc.function?.arguments, tc.function?.arguments || {})
        })}</tool_call>`
      )
      .join('\n');
    textParts.push(callsText);
  }

  return { text: textParts.join('\n').trim(), image };
}

function safeJsonParse(str, fallback = null) {
  if (typeof str !== 'string') return str ?? fallback;
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

/**
 * Builds strict Tool-Calling & Structured JSON instructions for DOM models
 * that lack a native `tools` / `response_format` API parameter.
 */
function buildProtocolInstruction({ tools, toolChoice, responseFormat }) {
  const sections = [];

  if (Array.isArray(tools) && tools.length > 0 && toolChoice !== 'none') {
    const compactTools = tools.map((t) => {
      const fn = t.function || t;
      return {
        name: fn.name,
        description: fn.description || '',
        parameters: fn.parameters || { type: 'object', properties: {} }
      };
    });

    const mustCall =
      toolChoice === 'required' || (typeof toolChoice === 'object' && toolChoice?.function?.name);
    const forcedName = typeof toolChoice === 'object' ? toolChoice?.function?.name : null;

    sections.push(
      [
        '### Structured Function Selection Format',
        'Available functions:',
        JSON.stringify(compactTools),
        '',
        forcedName
          ? `Select function "${forcedName}" using the format below.`
          : mustCall
            ? 'Select one or more functions using the format below.'
            : 'If a function above helps answer the request, respond with one or more <tool_call> blocks and no extra prose outside them; otherwise answer normally.',
        'Format:',
        '<tool_call>{"name":"FUNCTION_NAME","arguments":{...}}</tool_call>',
        'Use strict JSON inside <tool_call> (double quotes, no trailing commas).'
      ].join('\n')
    );
  }

  if (responseFormat?.type === 'json_object' || responseFormat?.type === 'json_schema') {
    const schemaNote =
      responseFormat.type === 'json_schema' && responseFormat.json_schema?.schema
        ? `\nFollow this JSON Schema strictly:\n${JSON.stringify(responseFormat.json_schema.schema)}`
        : '';
    sections.push(
      `### STRICT JSON OUTPUT\nRespond with a single valid raw JSON object ONLY. Do not include markdown fences or explanatory text.${schemaNote}`
    );
  }

  return sections.join('\n\n');
}

/**
 * Compiles an OpenAI `messages` array into a DOM-ready prompt + latest image.
 * When `incrementalOnly` is true (stateful Warm Tab bound to X-Session-Id),
 * only compiles the latest user/tool turn since prior turns already live in the tab!
 */
export async function compileMessagesForDom({
  messages = [],
  tools = null,
  toolChoice = null,
  responseFormat = null,
  incrementalOnly = false
}) {
  const protocol = buildProtocolInstruction({ tools, toolChoice, responseFormat });

  let slice = messages;
  if (incrementalOnly && messages.length > 1) {
    // Take everything after the last assistant message (new tool results + new user prompt)
    let lastAssistantIdx = -1;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i]?.role === 'assistant') {
        lastAssistantIdx = i;
        break;
      }
    }
    if (lastAssistantIdx >= 0 && lastAssistantIdx < messages.length - 1) {
      slice = messages.slice(lastAssistantIdx + 1);
    } else {
      slice = [messages[messages.length - 1]];
    }
  }

  const lines = [];
  let latestImage = null;

  if (!incrementalOnly && protocol) {
    lines.push(protocol);
  }

  for (const msg of slice) {
    if (!msg) continue;
    const { text, image } = await extractMessageParts(msg);
    if (image) latestImage = image;
    if (!text) continue;

    if (slice.length === 1 && msg.role === 'user' && !protocol) {
      lines.push(text);
    } else if (msg.role === 'system' || msg.role === 'developer') {
      lines.push(`[SYSTEM INSTRUCTIONS]\n${text}`);
    } else if (msg.role === 'tool') {
      const toolLabel = msg.name ? ` (${msg.name})` : '';
      lines.push(`[TOOL RESULT${toolLabel} id=${msg.tool_call_id || 'unknown'}]\n${text}`);
    } else if (msg.role === 'assistant') {
      lines.push(`[ASSISTANT]\n${text}`);
    } else {
      lines.push(slice.length === 1 && !incrementalOnly ? text : `[USER]\n${text}`);
    }
  }

  if (incrementalOnly && protocol) {
    lines.push('\n' + protocol);
  }

  return {
    prompt: lines.join('\n\n').trim(),
    image: latestImage
  };
}

function tryExtractJson(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;

  // 1. Direct parse
  try {
    return JSON.parse(trimmed);
  } catch {
    // continue
  }

  // 2. Code fence extraction
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) {
    try {
      return JSON.parse(fenceMatch[1].trim());
    } catch {
      // continue
    }
  }

  // 3. Balanced outermost braces/brackets
  const firstObj = trimmed.indexOf('{');
  const lastObj = trimmed.lastIndexOf('}');
  if (firstObj !== -1 && lastObj > firstObj) {
    try {
      return JSON.parse(trimmed.slice(firstObj, lastObj + 1));
    } catch {
      // continue
    }
  }

  const firstArr = trimmed.indexOf('[');
  const lastArr = trimmed.lastIndexOf(']');
  if (firstArr !== -1 && lastArr > firstArr) {
    try {
      return JSON.parse(trimmed.slice(firstArr, lastArr + 1));
    } catch {
      // continue
    }
  }

  return null;
}

/**
 * Ultra-fast JSON repair pass using Groq (or Cerebras/Gemini) in ~0.4s
 * when a DOM model returns slightly malformed JSON or tool_call arguments.
 */
async function repairMalformedJson(rawText, expectType = 'json') {
  const repairCandidates = [
    env.groqApiKey && {
      providerName: 'groq',
      baseUrl: 'https://api.groq.com/openai/v1/chat/completions',
      apiKey: env.groqApiKey,
      model: env.groqModel,
      autoDiscoverModelOn404: true
    },
    env.cerebrasApiKey && {
      providerName: 'cerebras',
      baseUrl: 'https://api.cerebras.ai/v1/chat/completions',
      apiKey: env.cerebrasApiKey,
      model: env.cerebrasModel,
      autoDiscoverModelOn404: true
    },
    env.geminiApiKey && {
      providerName: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
      apiKey: env.geminiApiKey,
      model: env.geminiModel
    }
  ].filter(Boolean);

  if (repairCandidates.length === 0) return null;

  const repairPrompt =
    expectType === 'tool_call'
      ? `Extract and repair the tool call(s) from the text below into a valid JSON array of objects with exact keys "name" (string) and "arguments" (object). Output ONLY raw valid JSON array with no markdown or text:\n\n${rawText}`
      : `Repair the following output into a single valid raw JSON object/array with no markdown fences and no extra explanation:\n\n${rawText}`;

  for (const cfg of repairCandidates) {
    try {
      const res = await runOpenAiCompatiblePrompt({
        ...cfg,
        message: repairPrompt,
        timeoutMs: 8000
      });
      const parsed = tryExtractJson(res.reply);
      if (parsed !== null) return parsed;
    } catch {
      // try next fast repair provider
    }
  }

  return null;
}

function normalizeToolCallObject(obj, allowedToolNames) {
  if (!obj || typeof obj !== 'object') return null;
  const name = obj.name || obj.function?.name || obj.tool;
  if (!name || typeof name !== 'string') return null;
  if (allowedToolNames.size > 0 && !allowedToolNames.has(name)) return null;

  const rawArgs = obj.arguments ?? obj.args ?? obj.parameters ?? obj.function?.arguments ?? {};
  const argStr = typeof rawArgs === 'string' ? rawArgs : JSON.stringify(rawArgs);

  return {
    id: `call_${crypto.randomBytes(6).toString('hex')}`,
    type: 'function',
    function: {
      name,
      arguments: argStr
    }
  };
}

/**
 * Detects genuine safety or policy refusals so the gateway can respect them,
 * surface them clearly, and avoid retrying or bypassing them.
 */
export function isSafetyRefusal(text) {
  const s = String(text || '').trim();
  if (!s) return false;
  return /\b(i can't|i cannot|i won't|i'm unable to|i am unable to|i must decline|against my|safety policy|usage polic|harmful|not allowed to)\b.*\b(assist|help|comply|fulfill|provide|generate|output|execute|bypass|command|schema|policy|safety)\b/i.test(
    s
  );
}

/**
 * Parses DOM model text reply into standard OpenAI message object:
 * { content, tool_calls, finish_reason, repaired, protocolSuccess, safetyRefusal }
 */
export async function parseAndRepairDomOutput({
  rawReply = '',
  tools = null,
  toolChoice = null,
  responseFormat = null
}) {
  const text = String(rawReply || '').trim();
  const hasTools = Array.isArray(tools) && tools.length > 0 && toolChoice !== 'none';
  const allowedToolNames = new Set(
    (tools || []).map((t) => (t?.function?.name || t?.name || '').trim()).filter(Boolean)
  );
  const mustCallTool =
    hasTools &&
    (toolChoice === 'required' || (typeof toolChoice === 'object' && Boolean(toolChoice?.function?.name)));
  const wantsJson = responseFormat?.type === 'json_object' || responseFormat?.type === 'json_schema';

  if (isSafetyRefusal(text)) {
    return {
      content: text,
      tool_calls: undefined,
      finish_reason: 'stop',
      repaired: false,
      protocolSuccess: false,
      safetyRefusal: true
    };
  }

  // 1. Parse <tool_call>...</tool_call> tags or raw tool JSON
  if (hasTools) {
    const tagMatches = [...text.matchAll(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/gi)];
    const toolCalls = [];
    let hadMalformed = false;

    if (tagMatches.length > 0) {
      for (const m of tagMatches) {
        const parsed = tryExtractJson(m[1]);
        if (!parsed) {
          hadMalformed = true;
          continue;
        }
        const items = Array.isArray(parsed) ? parsed : [parsed];
        for (const item of items) {
          const normalized = normalizeToolCallObject(item, allowedToolNames);
          if (normalized) toolCalls.push(normalized);
        }
      }
    } else {
      // Check if model returned raw JSON matching a declared tool without XML tags
      const parsed = tryExtractJson(text);
      if (parsed) {
        const items = Array.isArray(parsed) ? parsed : [parsed];
        for (const item of items) {
          const normalized = normalizeToolCallObject(item, allowedToolNames);
          if (normalized) toolCalls.push(normalized);
        }
      } else if (/<tool_call>/i.test(text) || mustCallTool) {
        hadMalformed = true;
      }
    }

    if (toolCalls.length > 0) {
      return {
        content: null,
        tool_calls: toolCalls,
        finish_reason: 'tool_calls',
        repaired: false,
        protocolSuccess: true,
        safetyRefusal: false
      };
    }

    if (hadMalformed) {
      const repaired = await repairMalformedJson(text, 'tool_call');
      if (repaired) {
        const items = Array.isArray(repaired) ? repaired : [repaired];
        const repairedCalls = items
          .map((item) => normalizeToolCallObject(item, allowedToolNames))
          .filter(Boolean);
        if (repairedCalls.length > 0) {
          return {
            content: null,
            tool_calls: repairedCalls,
            finish_reason: 'tool_calls',
            repaired: true,
            protocolSuccess: true,
            safetyRefusal: false
          };
        }
      }
      return {
        content: text,
        tool_calls: undefined,
        finish_reason: 'stop',
        repaired: false,
        protocolSuccess: false,
        safetyRefusal: false
      };
    }
  }

  // 2. Enforce JSON response_format if requested
  if (wantsJson) {
    const parsed = tryExtractJson(text);
    if (parsed !== null) {
      return {
        content: JSON.stringify(parsed),
        tool_calls: undefined,
        finish_reason: 'stop',
        repaired: false,
        protocolSuccess: true,
        safetyRefusal: false
      };
    }

    const repaired = await repairMalformedJson(text, 'json');
    if (repaired !== null) {
      return {
        content: JSON.stringify(repaired),
        tool_calls: undefined,
        finish_reason: 'stop',
        repaired: true,
        protocolSuccess: true,
        safetyRefusal: false
      };
    }

    return {
      content: text,
      tool_calls: undefined,
      finish_reason: 'stop',
      repaired: false,
      protocolSuccess: false,
      safetyRefusal: false
    };
  }

  return {
    content: text,
    tool_calls: undefined,
    finish_reason: 'stop',
    repaired: false,
    protocolSuccess: !mustCallTool,
    safetyRefusal: false
  };
}
