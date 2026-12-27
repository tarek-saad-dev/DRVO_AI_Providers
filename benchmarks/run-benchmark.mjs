#!/usr/bin/env node
/**
 * DRVO AI Providers — Reproducible Comprehensive Benchmark Runner
 *
 * Usage:
 *   node benchmarks/run-benchmark.mjs --tag baseline-v2 --runs 2
 *   node benchmarks/run-benchmark.mjs --tag candidate-v3 --providers deepseek,qwen,gemini-web,mistral,chatgpt --runs 3 --skip-concurrency
 */
import fs from 'node:fs';
import path from 'node:path';
import { BENCHMARK_CASES } from './suite-config.mjs';
import { aggregateRecords, estimateTokens, summarizeNumbers } from './stats.mjs';

function parseArgs(argv) {
  const args = {
    baseUrl: 'https://ai-providers.drvotech.com',
    tag: `bench-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}`,
    providers: null,
    tests: null,
    runs: 2,
    concurrencyLevels: [1, 2, 3, 5],
    skipConcurrency: false,
    includeCft: true,
    parallelProviders: 1
  };

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--base-url') args.baseUrl = argv[++i];
    else if (a === '--tag') args.tag = argv[++i];
    else if (a === '--providers') args.providers = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--tests') args.tests = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--runs') args.runs = Math.max(1, Number.parseInt(argv[++i], 10) || 1);
    else if (a === '--concurrency') {
      args.concurrencyLevels = argv[++i].split(',').map((s) => Number.parseInt(s, 10)).filter((n) => n > 0);
    } else if (a === '--skip-concurrency') args.skipConcurrency = true;
    else if (a === '--no-cft') args.includeCft = false;
    else if (a === '--parallel-providers') args.parallelProviders = Math.max(1, Number.parseInt(argv[++i], 10) || 1);
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const resultsDir = path.resolve(process.cwd(), 'benchmarks', 'results');
fs.mkdirSync(resultsDir, { recursive: true });
const rawPath = path.join(resultsDir, `${args.tag}-raw.jsonl`);
const summaryPath = path.join(resultsDir, `${args.tag}-summary.json`);

function appendRaw(record) {
  fs.appendFileSync(rawPath, JSON.stringify(record) + '\n', 'utf8');
}

async function fetchHealth() {
  try {
    return await fetch(`${args.baseUrl}/health`).then((r) => r.json());
  } catch (err) {
    return { error: err.message };
  }
}

async function executeOpenAiCall({ model, payload, headers = {}, timeoutMs = 55000 }) {
  const t0 = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs + 5000);

  try {
    const res = await fetch(`${args.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ model, timeout_ms: timeoutMs, ...payload }),
      signal: controller.signal
    });

    const transport = res.headers.get('x-drvo-transport') || null;
    const sessionMode = res.headers.get('x-drvo-session-mode') || null;
    const queueWaitHeader = res.headers.get('x-drvo-queue-wait-ms');
    const serverTtftHeader = res.headers.get('x-drvo-ttft-ms');
    const initHeader = res.headers.get('x-drvo-init-ms');

    if (payload.stream && res.ok && res.body) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      let content = '';
      let chunkCount = 0;
      let ttftMs = null;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() || '';
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith('data:')) continue;
          const dataStr = line.slice(5).trim();
          if (dataStr === '[DONE]') continue;
          try {
            const parsed = JSON.parse(dataStr);
            const delta = parsed?.choices?.[0]?.delta?.content || '';
            if (delta) {
              if (ttftMs === null) ttftMs = Date.now() - t0;
              content += delta;
              chunkCount += 1;
            }
          } catch {}
        }
      }

      const totalMs = Date.now() - t0;
      const estTokens = estimateTokens(content);
      const genSec = Math.max(0.1, (totalMs - (ttftMs || 0)) / 1000);
      return {
        http: res.status,
        ok: content.trim().length > 0,
        timedOut: false,
        totalMs,
        ttftMs: ttftMs ?? totalMs,
        queueWaitMs: queueWaitHeader ? Number(queueWaitHeader) : null,
        initMs: initHeader ? Number(initHeader) : null,
        tokens: estTokens,
        tokensPerSec: Number((estTokens / genSec).toFixed(1)),
        chunkCount,
        transport,
        sessionMode,
        content: content.trim(),
        toolCalls: null,
        error: content.trim().length > 0 ? null : 'Empty stream'
      };
    }

    const json = await res.json().catch(() => ({}));
    const totalMs = Date.now() - t0;
    const msg = json?.choices?.[0]?.message || {};
    const content = typeof msg.content === 'string' ? msg.content.trim() : '';
    const toolCalls = Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0 ? msg.tool_calls : null;
    const ok = res.ok && (content.length > 0 || Boolean(toolCalls));
    const errText =
      json?.error?.message ||
      json?.error?.attempts?.[0]?.error ||
      (!ok ? `HTTP ${res.status}` : null);
    const timedOut = /timeout|timed out|abort/i.test(String(errText || ''));
    const estTokens = estimateTokens(content || JSON.stringify(toolCalls || ''));

    return {
      http: res.status,
      ok,
      timedOut,
      totalMs,
      ttftMs: serverTtftHeader ? Number(serverTtftHeader) : null,
      queueWaitMs: queueWaitHeader ? Number(queueWaitHeader) : null,
      initMs: initHeader ? Number(initHeader) : null,
      tokens: estTokens,
      tokensPerSec: ok ? Number((estTokens / Math.max(0.2, totalMs / 1000)).toFixed(1)) : null,
      chunkCount: 1,
      transport: transport || json?.drvo?.transport || null,
      sessionMode: sessionMode || json?.drvo?.sessionMode || null,
      repaired: Boolean(json?.drvo?.repaired),
      content,
      toolCalls,
      error: ok ? null : errText
    };
  } catch (err) {
    const totalMs = Date.now() - t0;
    return {
      http: 0,
      ok: false,
      timedOut: err.name === 'AbortError' || /timeout/i.test(err.message),
      totalMs,
      ttftMs: null,
      queueWaitMs: null,
      initMs: null,
      tokens: 0,
      tokensPerSec: null,
      chunkCount: 0,
      transport: null,
      sessionMode: null,
      content: '',
      toolCalls: null,
      error: err.message
    };
  } finally {
    clearTimeout(timer);
  }
}

async function executeDirectCftCall(providerName, message, timeoutMs = 45000) {
  const t0 = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs + 10000);
  try {
    const res = await fetch(`${args.baseUrl}/api/v1/${providerName}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, timeoutMs }),
      signal: controller.signal
    });
    const json = await res.json().catch(() => ({}));
    const totalMs = Date.now() - t0;
    const content = typeof json.reply === 'string' ? json.reply.trim() : '';
    const ok = res.ok && content.length > 0;
    const errText = json.error || json.warning || (!ok ? `HTTP ${res.status}` : null);
    return {
      http: res.status,
      ok,
      timedOut: /timed out|timeout/i.test(String(errText || '')),
      totalMs,
      ttftMs: null,
      tokens: estimateTokens(content),
      tokensPerSec: ok ? Number((estimateTokens(content) / Math.max(0.2, totalMs / 1000)).toFixed(1)) : null,
      transport: 'playwright-cft',
      sessionMode: 'ephemeral',
      content,
      toolCalls: null,
      error: ok ? null : errText
    };
  } catch (err) {
    return {
      http: 0,
      ok: false,
      timedOut: true,
      totalMs: Date.now() - t0,
      transport: 'playwright-cft',
      content: '',
      error: err.message
    };
  } finally {
    clearTimeout(timer);
  }
}

async function run() {
  console.log(`\n=== DRVO AI Providers Benchmark [tag=${args.tag}] ===`);
  console.log(`Target: ${args.baseUrl} | Runs/case: ${args.runs}`);

  const healthBefore = await fetchHealth();
  const provResp = await fetch(`${args.baseUrl}/api/v1/providers`).then((r) => r.json());
  const allProviders = provResp.providers || [];

  // Select target providers (default: all active non-excluded providers)
  const excludedDefault = new Set(['plai', 'duckai', 'claude', 'grok']); // claude/grok excluded until logged in unless explicitly requested
  const targetProviders = args.providers
    ? allProviders.filter((p) => args.providers.includes(p.name))
    : allProviders.filter((p) => p.available && !excludedDefault.has(p.name));

  const cases = args.tests
    ? BENCHMARK_CASES.filter((c) => args.tests.includes(c.id))
    : BENCHMARK_CASES;

  console.log(`Providers (${targetProviders.length}): ${targetProviders.map((p) => `${p.name}[${p.transport}]`).join(', ')}`);
  console.log(`Test Cases (${cases.length}): ${cases.map((c) => c.id).join(', ')}\n`);

  const allRecords = [];

  async function benchmarkSingleProvider(prov) {
    // Tier 3 guest providers get 1 run of core tests to respect rate limits & avoid overloading VPS
    const isGuestDom = prov.transport === 'dom';
    const providerRuns = isGuestDom ? 1 : args.runs;
    const providerCases = isGuestDom
      ? cases.filter((c) => ['short_qa', 'coding', 'structured_json', 'bilingual_ar_en', 'vision'].includes(c.id))
      : cases;

    console.log(`--- Benchmarking ${prov.name} (${prov.transport}, img=${prov.supportsImages}, runs=${providerRuns}) ---`);

    for (const tc of providerCases) {
      if (tc.requiresImage && !prov.supportsImages) continue;

      for (let runIdx = 1; runIdx <= providerRuns; runIdx += 1) {
        if (tc.isMultiTurn) {
          const sid = `${args.tag}-${prov.name}-mt-${runIdx}-${Date.now()}`;
          const r1 = await executeOpenAiCall({
            model: prov.name,
            payload: tc.turn1(),
            headers: { 'X-Session-Id': sid },
            timeoutMs: tc.timeoutMs
          });
          const rec1 = {
            ts: new Date().toISOString(),
            tag: args.tag,
            provider: prov.name,
            testId: 'multi_turn_t1',
            runIdx,
            ...r1,
            passed: r1.ok,
            qualityScore: r1.ok ? 100 : 0,
            note: 'turn1_seed',
            contentPreview: r1.content.slice(0, 120)
          };
          delete rec1.content;
          allRecords.push(rec1);
          appendRaw(rec1);

          const r2 = await executeOpenAiCall({
            model: prov.name,
            payload: tc.turn2(r1.content),
            headers: { 'X-Session-Id': sid },
            timeoutMs: tc.timeoutMs
          });
          const s2 = r2.ok ? tc.score(r2) : { score: 0, passed: false, note: r2.error };
          const rec2 = {
            ts: new Date().toISOString(),
            tag: args.tag,
            provider: prov.name,
            testId: 'multi_turn_t2',
            runIdx,
            ...r2,
            passed: s2.passed,
            qualityScore: s2.score,
            note: s2.note,
            contentPreview: r2.content.slice(0, 120)
          };
          delete rec2.content;
          allRecords.push(rec2);
          appendRaw(rec2);
          console.log(
            `  [${prov.name} multi_turn #${runIdx}] T1=${r1.totalMs}ms (${r1.ok ? 'OK' : 'ERR'}) | T2=${r2.totalMs}ms (${r2.sessionMode || '-'}) passed=${s2.passed}`
          );
          continue;
        }

        const res = await executeOpenAiCall({
          model: prov.name,
          payload: tc.buildRequest(),
          timeoutMs: tc.timeoutMs
        });
        const scored = res.ok ? tc.score(res) : { score: 0, passed: false, note: res.error };
        const rec = {
          ts: new Date().toISOString(),
          tag: args.tag,
          provider: prov.name,
          testId: tc.id,
          runIdx,
          ...res,
          passed: scored.passed,
          qualityScore: scored.score,
          jsonValid: scored.jsonValid ?? null,
          note: scored.note,
          contentPreview: (res.content || '').slice(0, 140)
        };
        delete rec.content;
        allRecords.push(rec);
        appendRaw(rec);
        console.log(
          `  [${prov.name} ${tc.id} #${runIdx}] ${res.ok ? 'OK' : res.timedOut ? 'TIMEOUT' : 'ERR'} ${res.totalMs}ms` +
            (res.ttftMs != null ? ` ttft=${res.ttftMs}ms` : '') +
            ` q=${scored.score} (${scored.note})`
        );
      }
    }
  }

  // Bounded worker pool across providers (safe for VPS!)
  const queue = [...targetProviders];
  const workers = Array.from({ length: Math.min(args.parallelProviders, queue.length) }, async () => {
    while (queue.length > 0) {
      const nextProv = queue.shift();
      if (nextProv) await benchmarkSingleProvider(nextProv);
    }
  });
  await Promise.all(workers);

  // Optional direct Playwright Chrome-for-Testing comparison on ChatGPT & DeepSeek
  if (args.includeCft) {
    console.log('\n--- Direct Playwright Chrome-for-Testing (CFT) Engine Baseline ---');
    const shortPrompt = 'What is the capital of Egypt? Answer in 2 words only.';
    for (const cftProv of ['chatgpt', 'deepseek']) {
      for (let i = 1; i <= 2; i += 1) {
        const res = await executeDirectCftCall(cftProv, shortPrompt, 45000);
        const rec = {
          ts: new Date().toISOString(),
          tag: args.tag,
          provider: `${cftProv}-cft`,
          testId: 'short_qa',
          runIdx: i,
          ...res,
          passed: res.ok && /cairo|القاهرة/i.test(res.content || ''),
          qualityScore: res.ok && /cairo|القاهرة/i.test(res.content || '') ? 100 : 0,
          note: res.ok ? 'cft_ok' : res.error,
          contentPreview: (res.content || '').slice(0, 120)
        };
        delete rec.content;
        allRecords.push(rec);
        appendRaw(rec);
        console.log(`  [${cftProv}-cft #${i}] ${res.ok ? 'OK' : 'FAIL'} ${res.totalMs}ms (${rec.note})`);
      }
    }
  }

  // Safe Graduated Concurrency Benchmark (1, 2, 3, 5 concurrent requests)
  const concurrencyResults = [];
  if (!args.skipConcurrency) {
    console.log('\n--- Graduated Concurrency & Stress Testing ---');
    // Test Tier 1 API concurrency (groq) + Mixed Tier 2 Warm-Tab parallel concurrency (deepseek, gemini-web, qwen, mistral, groq)
    const warmPoolTargets = ['deepseek', 'gemini-web', 'qwen', 'mistral', 'groq'];

    for (const level of args.concurrencyLevels) {
      const healthPre = await fetchHealth();
      const tStart = Date.now();
      const jobs = Array.from({ length: level }, (_, idx) => {
        const target = warmPoolTargets[idx % warmPoolTargets.length];
        return executeOpenAiCall({
          model: target,
          payload: {
            messages: [{ role: 'user', content: `Reply with ONLY the number ${idx + 1}.` }]
          },
          timeoutMs: 45000
        }).then((r) => ({ target, ...r }));
      });
      const settled = await Promise.all(jobs);
      const wallMs = Date.now() - tStart;
      const healthPost = await fetchHealth();
      const okCount = settled.filter((s) => s.ok).length;
      const stats = summarizeNumbers(settled.filter((s) => s.ok).map((s) => s.totalMs));
      const entry = {
        level,
        wallMs,
        okCount,
        total: level,
        successRatePct: Number(((okCount / level) * 100).toFixed(1)),
        latencyMs: stats,
        perRequest: settled.map((s) => ({
          target: s.target,
          ok: s.ok,
          ms: s.totalMs,
          transport: s.transport,
          error: s.error
        })),
        healthPre: { queue: healthPre.queue, system: healthPre.system || null },
        healthPost: { queue: healthPost.queue, system: healthPost.system || null }
      };
      concurrencyResults.push(entry);
      console.log(
        `  [concurrency=${level}] wall=${wallMs}ms ok=${okCount}/${level} median=${stats.median}ms max=${stats.max}ms`
      );
    }
  }

  const healthAfter = await fetchHealth();
  const summary = {
    tag: args.tag,
    timestamp: new Date().toISOString(),
    baseUrl: args.baseUrl,
    runsPerCase: args.runs,
    totalRecords: allRecords.length,
    healthBefore,
    healthAfter,
    providers: aggregateRecords(allRecords),
    concurrency: concurrencyResults
  };

  fs.writeFileSync(summaryPath, JSON.stringify(summary, null, 2), 'utf8');
  console.log(`\nSaved raw DB -> ${rawPath}`);
  console.log(`Saved summary -> ${summaryPath}\n`);
}

run().catch((err) => {
  console.error('Benchmark failed:', err);
  process.exit(1);
});
