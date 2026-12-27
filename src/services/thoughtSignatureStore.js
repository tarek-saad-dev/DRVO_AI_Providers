import fs from 'node:fs';
import path from 'node:path';

/**
 * Durable, disk-backed Thought Signature Store for Gemini OpenAI-Compatible Multi-Turn Tool Calling.
 *
 * Why this exists:
 * Gemini 2.5 thinking models emit `extra_content.google.thought_signature` on `tool_calls`.
 * Standard OpenAI SDK clients (including pi-ai) strip unknown `extra_content` fields when storing
 * and replaying `assistant.tool_calls` on Turn 2..N, causing Google to reject Turn 2 with HTTP 400.
 *
 * This store:
 * - Captures original `extra_content` per `tool_call.id` from both streaming and non-streaming responses.
 * - Persists atomically to `data/thought-signatures.json` (TTL 24h, LRU max 2000) so multi-hour
 *   tasks survive gateway or agent restarts without losing original signatures.
 * - Re-attaches exact original signatures in order on replay.
 * - Only applies Google's documented cross-provider fallback (`skip_thought_signature_validator`)
 *   when a tool call genuinely has no stored signature (e.g., Turn 1 ran on Groq, Turn 2 on Gemini).
 */

const DEFAULT_STORE_PATH = path.resolve(process.cwd(), 'data', 'thought-signatures.json');
const MAX_ENTRIES = 2000;
const TTL_MS = 24 * 60 * 60 * 1000;

export class ThoughtSignatureStore {
  constructor(filePath = DEFAULT_STORE_PATH) {
    this.filePath = filePath;
    this.map = new Map();
    this._load();
  }

  _load() {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      const now = Date.now();
      if (Array.isArray(raw)) {
        for (const item of raw) {
          if (item?.id && item?.extraContent && now - (item.savedAt || 0) < TTL_MS) {
            this.map.set(item.id, {
              extraContent: item.extraContent,
              provider: item.provider || 'gemini',
              model: item.model || null,
              savedAt: item.savedAt || now
            });
          }
        }
      }
    } catch {
      // Non-fatal: start fresh if file is corrupt or unreadable
    }
  }

  _flush() {
    try {
      const now = Date.now();
      const entries = [];
      for (const [id, val] of this.map.entries()) {
        if (now - val.savedAt < TTL_MS) {
          entries.push({ id, ...val });
        }
      }
      const trimmed = entries.slice(-MAX_ENTRIES);
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(trimmed), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch {
      // Never break inference on disk write error
    }
  }

  remember(toolCalls, { provider = 'gemini', model = null } = {}) {
    if (!Array.isArray(toolCalls) || toolCalls.length === 0) return 0;
    let saved = 0;
    const now = Date.now();
    for (const tc of toolCalls) {
      if (!tc?.id || !tc?.extra_content) continue;
      this.map.delete(tc.id);
      this.map.set(tc.id, {
        extraContent: tc.extra_content,
        provider,
        model,
        savedAt: now
      });
      saved += 1;
    }
    while (this.map.size > MAX_ENTRIES) {
      const oldestKey = this.map.keys().next().value;
      this.map.delete(oldestKey);
    }
    if (saved > 0) this._flush();
    return saved;
  }

  get(toolCallId) {
    if (!toolCallId) return null;
    const rec = this.map.get(toolCallId);
    if (!rec) return null;
    if (Date.now() - rec.savedAt >= TTL_MS) {
      this.map.delete(toolCallId);
      return null;
    }
    return rec.extraContent;
  }

  /**
   * Re-attaches original `extra_content` to assistant `tool_calls` before sending to Gemini.
   * Returns `{ messages, restoredCount, fallbackCount }`.
   */
  rehydrateMessages(messages, providerName) {
    if (providerName !== 'gemini' || !Array.isArray(messages)) {
      return { messages, restoredCount: 0, fallbackCount: 0 };
    }

    let restoredCount = 0;
    let fallbackCount = 0;

    const out = messages.map((msg) => {
      if (!msg || msg.role !== 'assistant' || !Array.isArray(msg.tool_calls) || msg.tool_calls.length === 0) {
        return msg;
      }

      const nextCalls = msg.tool_calls.map((tc) => {
        if (!tc || typeof tc !== 'object') return tc;
        // Preserve caller-supplied extra_content if already present
        if (tc.extra_content?.google?.thought_signature) {
          return tc;
        }
        const stored = this.get(tc.id);
        if (stored) {
          restoredCount += 1;
          return { ...tc, extra_content: stored };
        }
        // Foreign tool call (e.g. Turn 1 ran on Groq, Turn 2 routed to Gemini) or expired state:
        // apply Google's documented dummy validator token per ai.google.dev/gemini-api/docs/thought-signatures
        fallbackCount += 1;
        return {
          ...tc,
          extra_content: {
            google: {
              thought_signature: 'skip_thought_signature_validator'
            }
          }
        };
      });

      return { ...msg, tool_calls: nextCalls };
    });

    return { messages: out, restoredCount, fallbackCount };
  }

  stats() {
    return { cachedCount: this.map.size, filePath: this.filePath };
  }
}

export const thoughtSignatureStore = new ThoughtSignatureStore();
