#!/usr/bin/env node
/**
 * DRVO AI Providers — Agent End-to-End Benchmark & Invariant Suite
 *
 * Supplements (never replaces) existing benchmarks with realistic Instinct Agent tests:
 * 1. Capability-Based Pre-Filtering (skips text-only & over-limit providers BEFORE dispatch)
 * 2. Provider-Specific Message & Schema Normalization (Gemini array errors, multimodal tool->user split,
 *    developer->system mapping, TypeBox anyOf/const/additionalProperties/strict stripping)
 * 3. Circuit Breaker Error Classification (400 invalid_schema & 413 payload_too_large do NOT trip health;
 *    429 -> RATE_LIMITED; 401 -> NEEDS_AUTH; 503 CAPTCHA -> CHALLENGE; 5xx -> OPEN)
 * 4. Transport Success vs Protocol Success vs Safety Refusal separation (safety refusals respected, never retried)
 * 5. Tool Count Scaling (1, 5, 10, 35 tools) + Multi-Turn Tool Calling + Multimodal Tool Results
 * 6. Interactive P1 vs Background P4 Priority Ordering
 *
 * Usage:
 *   node benchmarks/run-agent-e2e.mjs                        # Isolated local verification
 *   node benchmarks/run-agent-e2e.mjs --live https://ai-providers.drvotech.com
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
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
import {
  canAttemptProvider,
  classifyError,
  getProviderCircuit,
  recordProviderFailure,
  resetProviderCircuit
} from '../src/utils/circuitBreaker.js';
import { ConcurrencyQueue } from '../src/utils/queue.js';

const TINY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function makeTools(count) {
  return Array.from({ length: count }, (_, i) => ({
    type: 'function',
    function: {
      name: i === 0 ? 'browser_open' : i === 1 ? 'browser_click' : `instinct_tool_${i}`,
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
    // 1. Message & Tool Schema Normalizer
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
              { type: 'image_url', image_url: { url: TINY_PNG } }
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

    // 2. Circuit Breaker Classification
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

    // 3. Capability Pre-Filtering (skips groq on image + 35-tool requests BEFORE calling it)
    await runCase('3. Capability Pre-Filtering: skips text-only & over-tool providers before dispatch', async () => {
      restore();
      let groqCalled = 0;
      reg.groq = { name: 'groq', transport: 'api', supportsImages: false, isAvailable: () => true, run: async () => { groqCalled++; return { ok: true, reply: 'bad' }; } };
      reg.gemini = { name: 'gemini', transport: 'api', supportsImages: true, isAvailable: () => true, run: async () => ({ ok: true, provider: 'gemini', transport: 'api', toolCalls: [{ id: 'c1', type: 'function', function: { name: 'browser_open', arguments: '{"url":"https://example.com"}' } }], finishReason: 'tool_calls' }) };

      const reqs = inspectRequestRequirements({
        messages: [{ role: 'user', content: [{ type: 'text', text: 'look' }, { type: 'image_url', image_url: { url: TINY_PNG } }] }],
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
          messages: [{ role: 'user', content: [{ type: 'text', text: 'open' }, { type: 'image_url', image_url: { url: TINY_PNG } }] }]
        })
      }).then((r) => r.json());

      assert.equal(groqCalled, 0);
      assert.equal(res.drvo.provider, 'gemini');
      assert.equal(res.drvo.transportSuccess, true);
      assert.equal(res.drvo.protocolSuccess, true);
      return 'groq skipped upfront (0 wasted calls); gemini succeeded';
    });

    // 4. Safety Refusal Respected & NOT Bypassed/Retried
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

    // 5. Priority Ordering P1 Interactive vs P4 Background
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
  } finally {
    restore();
    server.close();
  }

  return results;
}

async function runLiveSuite(liveBase) {
  console.log(`\n=== DRVO Live Agent End-to-End Benchmark (${liveBase}) ===`);
  const liveResults = [];

  // 1. Tool count scaling: 1, 5, 10, 35 tools on role:agent-act
  for (const count of [1, 5, 10, 35]) {
    const t0 = Date.now();
    const res = await fetch(`${liveBase}/api/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-DRVO-Priority': 'P1' },
      body: JSON.stringify({
        model: 'role:agent-act',
        tools: makeTools(count),
        messages: [
          { role: 'system', content: 'You are an autonomous browser agent. Use tools when asked to open a site.' },
          { role: 'user', content: 'Open https://example.com in the browser.' }
        ]
      })
    });
    const ms = Date.now() - t0;
    const json = await res.json().catch(() => ({}));
    const hasToolCall = Boolean(json?.choices?.[0]?.message?.tool_calls?.length);
    const rec = {
      test: `tool_scaling_${count}`,
      toolCount: count,
      status: res.status,
      ms,
      provider: res.headers.get('x-drvo-provider'),
      protocolStatus: res.headers.get('x-drvo-protocol-status'),
      hasToolCall,
      promptTokens: json?.usage?.prompt_tokens ?? null,
      skipped: json?.drvo?.skippedIncompatible?.length ?? 0
    };
    liveResults.push(rec);
    console.log(`  [LIVE] tools=${count} -> HTTP ${rec.status} | ${ms}ms | provider=${rec.provider} | toolCall=${hasToolCall} | tokens=${rec.promptTokens}`);
  }

  // 2. Multi-turn + Multimodal Tool Result (Turn 2 screenshot after browser_open)
  const t0 = Date.now();
  const res2 = await fetch(`${liveBase}/api/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-DRVO-Priority': 'P1' },
    body: JSON.stringify({
      model: 'role:agent-act',
      tools: makeTools(6),
      messages: [
        { role: 'system', content: 'You are a browser agent.' },
        { role: 'user', content: 'Open https://example.com and tell me what you see.' },
        {
          role: 'assistant',
          content: null,
          tool_calls: [{ id: 'call_e2e_1', type: 'function', function: { name: 'browser_open', arguments: '{"url":"https://example.com"}' } }]
        },
        {
          role: 'tool',
          tool_call_id: 'call_e2e_1',
          content: [
            { type: 'text', text: 'Page: Example Domain\nAddress: https://example.com/' },
            { type: 'image_url', image_url: { url: TINY_PNG } }
          ]
        }
      ]
    })
  });
  const ms2 = Date.now() - t0;
  const json2 = await res2.json().catch(() => ({}));
  const rec2 = {
    test: 'multimodal_tool_result_turn2',
    status: res2.status,
    ms: ms2,
    provider: res2.headers.get('x-drvo-provider'),
    protocolStatus: res2.headers.get('x-drvo-protocol-status'),
    ok: res2.ok && Boolean(json2?.choices?.[0]?.message?.content || json2?.choices?.[0]?.message?.tool_calls)
  };
  liveResults.push(rec2);
  console.log(`  [LIVE] multimodal_tool_result_turn2 -> HTTP ${rec2.status} | ${ms2}ms | provider=${rec2.provider} | ok=${rec2.ok}`);

  return liveResults;
}

async function main() {
  const args = process.argv.slice(2);
  const liveIdx = args.indexOf('--live');
  const liveBase = liveIdx >= 0 ? args[liveIdx + 1] : null;

  const isolated = await runIsolatedSuite();
  const live = liveBase ? await runLiveSuite(liveBase) : [];

  const outPath = path.resolve(process.cwd(), 'benchmarks', 'results', 'agent-e2e-results.json');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(
    outPath,
    JSON.stringify({ generatedAt: new Date().toISOString(), isolated, live }, null, 2),
    'utf8'
  );

  const passed = isolated.filter((r) => r.passed).length;
  console.log(`\nAgent E2E Isolated Suite: ${passed}/${isolated.length} PASSED -> ${outPath}`);
  if (passed !== isolated.length) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
