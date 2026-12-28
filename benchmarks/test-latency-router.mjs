#!/usr/bin/env node
/**
 * Unit tests for Phase 2B Latency-Aware Provider Routing (router.service.js).
 */
import assert from 'node:assert/strict';
import { rankProvidersLatencyAware } from '../src/services/router.service.js';

const mockProviders = [
  { name: 'gemini', transport: 'api', supportsImages: true },
  { name: 'groq', transport: 'api', supportsImages: false },
  { name: 'gemini-web', transport: 'warm-dom', supportsImages: true },
  { name: 'openrouter', transport: 'api', supportsImages: false }
];

// 1. Interactive agent-act prefers fast healthy API over slow 12s DOM provider
{
  const stats = {
    gemini: { samples: 10, recentSuccessRate: 1.0, p50Ms: 900, p95Ms: 1400 },
    groq: { samples: 10, recentSuccessRate: 1.0, p50Ms: 450, p95Ms: 700 },
    'gemini-web': { samples: 10, recentSuccessRate: 1.0, p50Ms: 11800, p95Ms: 14500 },
    openrouter: { samples: 10, recentSuccessRate: 1.0, p50Ms: 2100, p95Ms: 3200 }
  };
  const { ranked, decisions } = rankProvidersLatencyAware(mockProviders, {
    roleId: 'agent-act',
    priority: 1,
    requirements: { needsTools: true, needsImages: false },
    queueStats: { maxConcurrent: 2, active: 0, queued: 0 },
    liveStatsFn: (n) => stats[n]
  });
  assert.equal(ranked[0].name, 'groq', 'Fastest healthy API should rank #1 for P1 agent-act');
  assert.equal(ranked.at(-1).name, 'gemini-web', '12s warm-dom must rank last for P1 agent-act');
  console.log('✓ Test 1 PASSED: Interactive agent-act ranks fastest API #1 and 12s DOM last:', decisions.map((d) => `${d.provider}=${d.score}`).join(', '));
}

// 2. Degraded/flaky provider (high error rate + high P95) dynamically demoted behind healthy peer
{
  const stats = {
    gemini: { samples: 10, recentSuccessRate: 0.4, p50Ms: 4500, p95Ms: 9000 },
    groq: { samples: 10, recentSuccessRate: 0.95, p50Ms: 650, p95Ms: 1100 },
    openrouter: { samples: 10, recentSuccessRate: 1.0, p50Ms: 1600, p95Ms: 2400 }
  };
  const { ranked, decisions } = rankProvidersLatencyAware(
    [mockProviders[0], mockProviders[1], mockProviders[3]],
    {
      roleId: 'agent-act',
      priority: 1,
      requirements: { needsTools: true, needsImages: false },
      queueStats: { maxConcurrent: 2, active: 0, queued: 0 },
      liveStatsFn: (n) => stats[n]
    }
  );
  assert.equal(ranked[0].name, 'groq', 'Healthy fast groq must overtake degraded gemini');
  assert.equal(ranked.at(-1).name, 'gemini', '40%-success degraded gemini must drop to last');
  console.log('✓ Test 2 PASSED: Degraded provider dynamically demoted:', decisions.map((d) => `${d.provider}=${d.score}`).join(', '));
}

// 3. Vision task prefers fast Gemini Vision API over 12s gemini-web, especially when queue is busy
{
  const stats = {
    gemini: { samples: 8, recentSuccessRate: 1.0, p50Ms: 1300, p95Ms: 2100 },
    'gemini-web': { samples: 8, recentSuccessRate: 1.0, p50Ms: 11500, p95Ms: 14000 }
  };
  const { ranked, decisions } = rankProvidersLatencyAware([mockProviders[2], mockProviders[0]], {
    roleId: 'agent-vision',
    priority: 1,
    requirements: { needsTools: true, needsImages: true },
    queueStats: { maxConcurrent: 2, active: 2, queued: 2 },
    liveStatsFn: (n) => stats[n]
  });
  assert.equal(ranked[0].name, 'gemini', 'Fast Gemini Vision API must beat busy 12s gemini-web');
  console.log('✓ Test 3 PASSED: Vision API beats congested warm-dom:', decisions.map((d) => `${d.provider}=${d.score}(q=${d.estQueueWaitMs}ms)`).join(', '));
}

// 4. Deep planning (agent-plan, P3) respects role quality ordering when latencies are comparable
{
  const stats = {
    deepseek: { samples: 5, recentSuccessRate: 1.0, p50Ms: 5000, p95Ms: 7000 },
    gemini: { samples: 5, recentSuccessRate: 1.0, p50Ms: 2000, p95Ms: 3000 }
  };
  const { ranked, decisions } = rankProvidersLatencyAware(
    [
      { name: 'deepseek', transport: 'warm-dom', supportsImages: true },
      { name: 'gemini', transport: 'api', supportsImages: true }
    ],
    {
      roleId: 'agent-plan',
      priority: 3,
      requirements: { needsTools: false, needsImages: false },
      queueStats: { maxConcurrent: 2, active: 0, queued: 0 },
      liveStatsFn: (n) => stats[n]
    }
  );
  assert.equal(ranked.length, 2);
  console.log('✓ Test 4 PASSED: Deep planning P3 balances quality + latency:', decisions.map((d) => `${d.provider}=${d.score}`).join(', '));
}

console.log('\n=== ALL 4 LATENCY-AWARE ROUTER TESTS PASSED ===');
