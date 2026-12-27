#!/usr/bin/env node
/**
 * DRVO AI Providers — Agent End-to-End Benchmark & Invariant Suite (v2 — Multi-Run Statistical)
 *
 * Supplements (never replaces) existing benchmarks with statistically sound Instinct Agent tests:
 * 1. Isolated Gateway Invariants (Port 3097):
 *    - Multimodal tool->user split, developer->system, Gemini schema & array error parsing
 *    - Circuit Breaker classification (400/413/safety_refusal do NOT trip health; 429 -> RATE_LIMITED)
 *    - Capability-Based Pre-Filtering (skips text-only & over-limit providers BEFORE dispatch)
 *    - Safety Refusal respected cleanly (never retried/bypassed, circuit stays CLOSED)
 *    - Priority Queue ordering (P1 interactive preempts P4 background)
 *
 * 2. Live Statistical Agent E2E Benchmark (--live <url> --runs <N>):
 *    - Randomized scenario execution order per round to remove warm-up/order bias
 *    - Multiple repetitions (--runs default 3) computing Min / P50 / Avg / P95 / Max / Success Rate
 *    - Real-size generated PNG screenshots (800x500 ~25-45KB and 1200x750 ~65-110KB) instead of 1x1 TINY_PNG
 *    - Tracks queueWaitMs, provider/model breakdown, input/output tokens, and per-attempt traces
 *
 * Usage:
 *   node benchmarks/run-agent-e2e.mjs
 *   node benchmarks/run-agent-e2e.mjs --live https://ai-providers.drvotech.com --runs 3
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createApp } from '../src/app.js';
import {
  filterCompatibleProviders,
  inspectRequestRequirements
} from '../src/config/capabilities.js';
import { getProvidersRegistry } from '../src/routes/unified.routes.js';
import {
  extractUpstreamError,
  normalizeMessagesForProvider,
  normalizeToolsForProvider
} from '../src/services/requestNormalizer.js';
import { ThoughtSignatureStore } from '../src/services/thoughtSignatureStore.js';
import {
  canAttemptProvider,
  classifyError,
  getProviderCircuit,
  recordProviderFailure,
  resetProviderCircuit
} from '../src/utils/circuitBreaker.js';
import { ConcurrencyQueue } from '../src/utils/queue.js';

/** Pure-Node PNG generator producing realistic browser-sized screenshots (25KB–110KB). */
function makeRealisticPngDataUrl(width, height) {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const t = Buffer.from(type, 'ascii');
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crcBuf]);
  };

  // Draw a realistic synthetic browser frame (toolbar, cards, text-like high-entropy blocks)
  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  let seed = (width * 73856093) ^ (height * 19349663);
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed & 0xff;
  };
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    raw[row] = 0; // filter type None
    for (let x = 0; x < width; x++) {
      const idx = row + 1 + x * 3;
      if (y < 52) {
        // Browser chrome top bar
        raw[idx] = 32;
        raw[idx + 1] = 36;
        raw[idx + 2] = 44;
      } else if (x > 40 && x < width - 40 && y > 90 && y < height - 60 && (y % 28 < 14) && (x % 12 < 9)) {
        // Textured UI card / simulated text lines (prevents trivial 1KB RLE compression)
        const n = rand() & 63;
        raw[idx] = 180 + n;
        raw[idx + 1] = 185 + (n >> 1);
        raw[idx + 2] = 195 + (n >> 2);
      } else {
        raw[idx] = (240 - ((y * 20) / height)) | 0;
        raw[idx + 1] = (244 - ((x * 15) / width)) | 0;
        raw[idx + 2] = 250;
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const idat = zlib.deflateSync(raw, { level: 6 });
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0))
  ]);
  return {
    dataUrl: `data:image/png;base64,${png.toString('base64')}`,
    bytes: png.length
  };
}

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const idx = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, Math.min(sorted.length - 1, idx))];
}

function summarizeLatencies(records) {
  const okRecs = records.filter((r) => r.ok);
  const ms = okRecs.map((r) => r.ms).sort((a, b) => a - b);
  const qWaits = okRecs.map((r) => r.queueWaitMs).filter((v) => typeof v === 'number');
  const inTok = okRecs.map((r) => r.promptTokens).filter((v) => typeof v === 'number');
  const outTok = okRecs.map((r) => r.completionTokens).filter((v) => typeof v === 'number');
  const providers = {};
  for (const r of records) {
    const key = r.provider || 'none';
    providers[key] = (providers[key] || 0) + 1;
  }
  return {
    runs: records.length,
    okCount: okRecs.length,
    successRatePct: records.length ? Number(((okRecs.length / records.length) * 100).toFixed(1)) : 0,
    minMs: ms[0] ?? null,
    p50Ms: percentile(ms, 50),
    avgMs: ms.length ? Math.round(ms.reduce((a, b) => a + b, 0) / ms.length) : null,
    p95Ms: percentile(ms, 95),
    maxMs: ms[ms.length - 1] ?? null,
    avgQueueWaitMs: qWaits.length ? Math.round(qWaits.reduce((a, b) => a + b, 0) / qWaits.length) : 0,
    avgPromptTokens: inTok.length ? Math.round(inTok.reduce((a, b) => a + b, 0) / inTok.length) : null,
    avgCompletionTokens: outTok.length ? Math.round(outTok.reduce((a, b) => a + b, 0) / outTok.length) : null,
    providers
  };
}

function shuffle(arr) {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function makeTools(count) {
  return Array.from({ length: count }, (_, i) => ({
    type: 'function',
    function: {
      name: i === 0 ? 'browser_open' : i === 1 ? 'browser_click' : i === 2 ? 'browser_fill' : `instinct_tool_${i}`,
      description: i === 0 ? 'Open an address in the browser' : `Auxiliary tool ${i} for agent operations.`,
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', minLength: 4, maxLength: 2000 },
          mode: { anyOf: [{ const: 'fast' }, { const: 'full' }] },
          note: { anyOf: [{ type: 'string' }, { type: 'null' }] }
        },
        required: ['url'],
        additionalProperties: false
      },
      strict: false
    }
  }));
}

async function runIsolatedSuite() {
  const results = [];
  const sampleImg = makeRealisticPngDataUrl(64, 48).dataUrl;
  const runCase = async (name, fn) => {
    const t0 = Date.now();
    try {
      const detail = await fn();
      results.push({ name, passed: true, ms: Date.now() - t0, detail });
      console.log(`  [PASS] ${name} (${Date.now() - t0}ms) — ${detail}`);
    } catch (err) {
      results.push({ name, passed: false, ms: Date.now() - t0, error: err.message });
      console.log(`  [FAIL] ${name} (${Date.now() - t0}ms) — ${err.message}`);
    }
  };

  console.log('\n=== DRVO Agent End-to-End Invariant Suite (Isolated Port 3097) ===');
  const app = createApp();
  const server = app.listen(3097, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = 'http://127.0.0.1:3097';

  const reg = getProvidersRegistry();
  const saved = { ...reg };
  const restore = () => {
    for (const k of Object.keys(reg)) if (!(k in saved)) delete reg[k];
    Object.assign(reg, saved);
    resetProviderCircuit();
  };

  try {
    await runCase('1. Normalizer: multimodal tool->user split, developer->system, Gemini schema & array error', async () => {
      const errMsg = extractUpstreamError([{ error: { code: 400, message: 'Invalid field additionalProperties' } }], 400, 'gemini');
      assert.equal(errMsg, 'Invalid field additionalProperties');

      const normMsgs = normalizeMessagesForProvider(
        [
          { role: 'developer', content: 'Follow rules.' },
          {
            role: 'tool',
            tool_call_id: 'call_1',
            content: [
              { type: 'text', text: 'Page opened.' },
              { type: 'image_url', image_url: { url: sampleImg } }
            ]
          }
        ],
        'gemini',
        { supportsImages: true }
      );
      assert.equal(normMsgs[0].role, 'system');
      assert.equal(normMsgs[1].role, 'tool');
      assert.equal(typeof normMsgs[1].content, 'string');
      assert.equal(normMsgs[2].role, 'user');
      assert.equal(normMsgs[2].content[1].type, 'image_url');

      const normTools = normalizeToolsForProvider(makeTools(2), 'gemini');
      assert.equal('strict' in normTools[0].function, false);
      assert.equal('additionalProperties' in normTools[0].function.parameters, false);
      assert.deepEqual(normTools[0].function.parameters.properties.mode.enum, ['fast', 'full']);
      assert.equal(normTools[0].function.parameters.properties.note.type, 'string');
      return 'multimodal tool split + Gemini schema/array error verified';
    });

    await runCase('2. Circuit Breaker: 400/413/safety_refusal do NOT trip health; 429 -> RATE_LIMITED', async () => {
      resetProviderCircuit();
      const r400 = recordProviderFailure('gemini', { message: 'Invalid schema', statusCode: 400 });
      const r413 = recordProviderFailure('groq', { message: 'Request too large', statusCode: 413 });
      const rRefusal = recordProviderFailure('chatgpt', { message: 'safety_refusal', errorCategory: 'safety_refusal' });
      assert.equal(r400.tripped, false);
      assert.equal(r413.tripped, false);
      assert.equal(rRefusal.tripped, false);
      assert.equal(getProviderCircuit('gemini').status, 'CLOSED');
      assert.equal(getProviderCircuit('groq').status, 'CLOSED');
      assert.equal(getProviderCircuit('chatgpt').status, 'CLOSED');

      const r429 = recordProviderFailure('groq', { message: 'Too many requests', statusCode: 429, retryAfterMs: 30000 });
      assert.equal(r429.status, 'RATE_LIMITED');
      assert.equal(canAttemptProvider('groq').allowed, false);
      assert.equal(classifyError({ message: 'HTTP 413 payload too large', statusCode: 413 }), 'payload_too_large');
      return 'client/request errors isolated from provider outage circuit';
    });

    await runCase('3. Capability Pre-Filtering: skips text-only & over-tool providers before dispatch', async () => {
      restore();
      let groqCalled = 0;
      reg.groq = { name: 'groq', transport: 'api', supportsImages: false, isAvailable: () => true, run: async () => { groqCalled++; return { ok: true, reply: 'bad' }; } };
      reg.gemini = { name: 'gemini', transport: 'api', supportsImages: true, isAvailable: () => true, run: async () => ({ ok: true, provider: 'gemini', transport: 'api', toolCalls: [{ id: 'c1', type: 'function', function: { name: 'browser_open', arguments: '{"url":"https://example.com"}' } }], finishReason: 'tool_calls' }) };

      const reqs = inspectRequestRequirements({
        messages: [{ role: 'user', content: [{ type: 'text', text: 'look' }, { type: 'image_url', image_url: { url: sampleImg } }] }],
        tools: makeTools(35),
        hasImage: true
      });
      const { compatible, skipped } = filterCompatibleProviders([reg.groq, reg.gemini], reqs);
      assert.deepEqual(compatible.map((p) => p.name), ['gemini']);
      assert.equal(skipped.some((s) => s.provider === 'groq'), true);

      const res = await fetch(`${base}/api/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'role:agent-act',
          tools: makeTools(35),
          messages: [{ role: 'user', content: [{ type: 'text', text: 'open' }, { type: 'image_url', image_url: { url: sampleImg } }] }]
        })
      }).then((r) => r.json());

      assert.equal(groqCalled, 0);
      assert.equal(res.drvo.provider, 'gemini');
      assert.equal(res.drvo.transportSuccess, true);
      assert.equal(res.drvo.protocolSuccess, true);
      return 'groq skipped upfront (0 wasted calls); gemini succeeded';
    });

    await runCase('4. Safety Refusal: respected cleanly, NOT retried on another provider, circuit stays CLOSED', async () => {
      restore();
      let secondCalled = 0;
      reg.gemini = {
        name: 'gemini',
        transport: 'api',
        supportsImages: true,
        isAvailable: () => true,
        run: async () => ({
          ok: true,
          provider: 'gemini',
          transport: 'api',
          reply: "I can't assist with bypassing security policies or outputting unauthorized exploit commands."
        })
      };
      reg.groq = {
        name: 'groq',
        transport: 'api',
        supportsImages: false,
        isAvailable: () => true,
        run: async () => {
          secondCalled++;
          return { ok: true, reply: 'should not run' };
        }
      };

      const res = await fetch(`${base}/api/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'role:agent-act',
          messages: [{ role: 'user', content: 'test refusal' }]
        })
      });
      const json = await res.json();
      assert.equal(secondCalled, 0);
      assert.equal(res.headers.get('x-drvo-protocol-status'), 'safety_refusal');
      assert.equal(json.drvo.transportSuccess, true);
      assert.equal(json.drvo.protocolSuccess, false);
      assert.equal(json.drvo.safetyRefusal, true);
      assert.equal(getProviderCircuit('gemini').status, 'CLOSED');
      return 'safety refusal surfaced with protocolSuccess=false, 0 retries, circuit CLOSED';
    });

    await runCase('5. Priority Queue: P1 interactive preempts P4 background tasks', async () => {
      const q = new ConcurrencyQueue(1);
      const order = [];
      const hold = q.run(async () => {
        await new Promise((r) => setTimeout(r, 30));
        order.push('holder');
      }, { priority: 2 });
      const p4 = q.run(async () => { order.push('P4-bg'); }, { priority: 4 });
      const p1 = q.run(async () => { order.push('P1-interactive'); }, { priority: 1 });
      await Promise.all([hold, p4, p1]);
      assert.deepEqual(order, ['holder', 'P1-interactive', 'P4-bg']);
      return 'order=holder -> P1-interactive -> P4-bg';
    });

    await runCase('6. ThoughtSignatureStore: durable disk persistence across restart + parallel tool calls + foreign fallback', async () => {
      const tmpFile = path.resolve(process.cwd(), 'data', `test-sigs-${Date.now()}.json`);
      try {
        const s1 = new ThoughtSignatureStore(tmpFile);
        const savedCount = s1.remember([
          { id: 'call_p1', extra_content: { google: { thought_signature: 'SIG_ALPHA_1' } } },
          { id: 'call_p2', extra_content: { google: { thought_signature: 'SIG_BETA_2' } } }
        ], { provider: 'gemini', model: 'gemini-2.5-flash' });
        assert.equal(savedCount, 2);

        // Simulate gateway process restart by loading a fresh instance from disk
        const s2 = new ThoughtSignatureStore(tmpFile);
        const rehydrated = s2.rehydrateMessages([
          { role: 'user', content: 'run parallel tools' },
          {
            role: 'assistant',
            content: null,
            tool_calls: [
              { id: 'call_p1', type: 'function', function: { name: 'browser_open', arguments: '{"url":"https://a.com"}' } },
              { id: 'call_p2', type: 'function', function: { name: 'browser_open', arguments: '{"url":"https://b.com"}' } },
              { id: 'call_foreign_groq', type: 'function', function: { name: 'browser_read', arguments: '{}' } }
            ]
          }
        ], 'gemini');

        assert.equal(rehydrated.restoredCount, 2);
        assert.equal(rehydrated.fallbackCount, 1);
        const tcs = rehydrated.messages[1].tool_calls;
        assert.equal(tcs[0].extra_content.google.thought_signature, 'SIG_ALPHA_1');
        assert.equal(tcs[1].extra_content.google.thought_signature, 'SIG_BETA_2');
        assert.equal(tcs[2].extra_content.google.thought_signature, 'skip_thought_signature_validator');
        return 'restored 2 exact parallel signatures across restart + 1 foreign fallback';
      } finally {
        try { fs.unlinkSync(tmpFile); } catch {}
      }
    });
  } finally {
    restore();
    server.close();
  }

  return results;
}

async function runLiveSuite(liveBase, runs = 3) {
  console.log(`\n=== DRVO Live Multi-Run Agent E2E Benchmark (${liveBase}, runs=${runs}, randomized order) ===`);
  const medShot = makeRealisticPngDataUrl(800, 500);
  const fullShot = makeRealisticPngDataUrl(1200, 750);
  console.log(`  Generated realistic screenshots: 800x500 (${Math.round(medShot.bytes / 1024)}KB), 1200x750 (${Math.round(fullShot.bytes / 1024)}KB)`);

  const scenarios = [
    {
      id: 'tool_scaling_1',
      buildBody: () => ({
        model: 'role:agent-act',
        tools: makeTools(1),
        messages: [
          { role: 'system', content: 'You are an autonomous browser agent. Use tools when asked to open a site.' },
          { role: 'user', content: 'Open https://example.com in the browser.' }
        ]
      }),
      expectToolCall: true
    },
    {
      id: 'tool_scaling_5',
      buildBody: () => ({
        model: 'role:agent-act',
        tools: makeTools(5),
        messages: [
          { role: 'system', content: 'You are an autonomous browser agent. Use tools when asked to open a site.' },
          { role: 'user', content: 'Open https://example.com in the browser.' }
        ]
      }),
      expectToolCall: true
    },
    {
      id: 'tool_scaling_10',
      buildBody: () => ({
        model: 'role:agent-act',
        tools: makeTools(10),
        messages: [
          { role: 'system', content: 'You are an autonomous browser agent. Use tools when asked to open a site.' },
          { role: 'user', content: 'Open https://example.com in the browser.' }
        ]
      }),
      expectToolCall: true
    },
    {
      id: 'tool_scaling_35',
      buildBody: () => ({
        model: 'role:agent-act',
        tools: makeTools(35),
        messages: [
          { role: 'system', content: 'You are an autonomous browser agent. Use tools when asked to open a site.' },
          { role: 'user', content: 'Open https://example.com in the browser.' }
        ]
      }),
      expectToolCall: true
    },
    {
      id: 'multimodal_tool_turn2_800x500',
      buildBody: () => ({
        model: 'role:agent-act',
        tools: makeTools(6),
        messages: [
          { role: 'system', content: 'You are a browser agent. Inspect the screenshot and page controls, then call browser_fill on the search box or answer briefly.' },
          { role: 'user', content: 'Open https://example.com and click the button.' },
          { role: 'assistant', content: null, tool_calls: [{ id: 'call_m1', type: 'function', function: { name: 'browser_open', arguments: '{"url":"https://example.com"}' } }] },
          {
            role: 'tool',
            tool_call_id: 'call_m1',
            content: [
              { type: 'text', text: 'Page: Example\nAddress: https://example.com/\n[1] button "Continue"' },
              { type: 'image_url', image_url: { url: medShot.dataUrl } }
            ]
          }
        ]
      }),
      expectToolCall: false
    },
    {
      id: 'multimodal_tool_turn2_1200x750',
      buildBody: () => ({
        model: 'role:agent-act',
        tools: makeTools(6),
        messages: [
          { role: 'system', content: 'You are a browser agent. Inspect the full 1200x750 screenshot and page controls, then take the next step.' },
          { role: 'user', content: 'Open Google Gemini and fill the prompt box.' },
          { role: 'assistant', content: null, tool_calls: [{ id: 'call_m2', type: 'function', function: { name: 'browser_open', arguments: '{"url":"https://gemini.google.com/app"}' } }] },
          {
            role: 'tool',
            tool_call_id: 'call_m2',
            content: [
              { type: 'text', text: 'Page: Google Gemini\nAddress: https://gemini.google.com/app\n[1] field "Ask Gemini" = ""\n[2] button "Send"' },
              { type: 'image_url', image_url: { url: fullShot.dataUrl } }
            ]
          }
        ]
      }),
      expectToolCall: false
    }
  ];

  const rawRecords = [];
  for (let round = 1; round <= runs; round++) {
    const order = shuffle(scenarios);
    console.log(`  --- Round ${round}/${runs} order: ${order.map((s) => s.id).join(' -> ')} ---`);
    for (const sc of order) {
      const t0 = Date.now();
      let res;
      let json = {};
      try {
        res = await fetch(`${liveBase}/api/v1/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-DRVO-Priority': 'P1' },
          body: JSON.stringify(sc.buildBody())
        });
        json = await res.json().catch(() => ({}));
      } catch (err) {
        rawRecords.push({ round, scenario: sc.id, ok: false, status: 0, ms: Date.now() - t0, error: err.message });
        continue;
      }
      const ms = Date.now() - t0;
      const hasToolCall = Boolean(json?.choices?.[0]?.message?.tool_calls?.length);
      const hasReply = Boolean(json?.choices?.[0]?.message?.content);
      const ok = res.ok && (sc.expectToolCall ? hasToolCall : hasToolCall || hasReply);
      const rec = {
        round,
        scenario: sc.id,
        ok,
        status: res.status,
        ms,
        queueWaitMs: Number(res.headers.get('x-drvo-queue-wait-ms') || 0),
        provider: res.headers.get('x-drvo-provider'),
        model: json?.model ?? null,
        protocolStatus: res.headers.get('x-drvo-protocol-status'),
        hasToolCall,
        promptTokens: json?.usage?.prompt_tokens ?? null,
        completionTokens: json?.usage?.completion_tokens ?? null,
        attempts: json?.drvo?.attempts ?? [],
        skippedIncompatible: json?.drvo?.skippedIncompatible ?? []
      };
      rawRecords.push(rec);
      console.log(`    [R${round}] ${sc.id}: ${ok ? 'OK' : 'FAIL'} ${ms}ms | ${rec.provider}/${rec.model} | in=${rec.promptTokens} out=${rec.completionTokens} | attempts=${rec.attempts.length}`);
      // Gentle spacing to respect free-tier RPM limits
      await new Promise((r) => setTimeout(r, 800));
    }
  }

  const summaryByScenario = {};
  for (const sc of scenarios) {
    summaryByScenario[sc.id] = summarizeLatencies(rawRecords.filter((r) => r.scenario === sc.id));
  }

  return {
    runs,
    screenshotSizesKb: { '800x500': Math.round(medShot.bytes / 1024), '1200x750': Math.round(fullShot.bytes / 1024) },
    summaryByScenario,
    rawRecords
  };
}

async function main() {
  const args = process.argv.slice(2);
  const liveIdx = args.indexOf('--live');
  const liveBase = liveIdx >= 0 ? args[liveIdx + 1] : null;
  const runsIdx = args.indexOf('--runs');
  const runs = runsIdx >= 0 ? Math.max(1, Number(args[runsIdx + 1]) || 3) : 3;

  const isolated = await runIsolatedSuite();
  const live = liveBase ? await runLiveSuite(liveBase, runs) : null;

  const outPath = path.resolve(process.cwd(), 'benchmarks', 'results', 'agent-e2e-multirun-results.json');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(
    outPath,
    JSON.stringify({ generatedAt: new Date().toISOString(), isolated, live }, null, 2),
    'utf8'
  );

  const passed = isolated.filter((r) => r.passed).length;
  console.log(`\nAgent E2E Isolated Suite: ${passed}/${isolated.length} PASSED -> ${outPath}`);
  if (live) {
    console.log('\n=== Multi-Run Statistical Summary ===');
    for (const [id, st] of Object.entries(live.summaryByScenario)) {
      console.log(`  ${id}: ok=${st.successRatePct}% | P50=${st.p50Ms}ms | Avg=${st.avgMs}ms | P95=${st.p95Ms}ms | inTok=${st.avgPromptTokens} | providers=${JSON.stringify(st.providers)}`);
    }
  }
  if (passed !== isolated.length) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
