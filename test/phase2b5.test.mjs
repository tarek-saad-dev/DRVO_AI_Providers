import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEPRECATED_MODELS,
  filterCompatibleProviders,
  getDeprecationReplacement,
  inspectRequestRequirements,
  isModelDeprecated,
  markModelDeprecated,
  PROVIDER_CAPABILITIES,
  refreshDynamicCapabilities
} from '../src/config/capabilities.js';
import { rankProvidersLatencyAware } from '../src/services/router.service.js';
import {
  canAttemptProvider,
  classifyError,
  getProviderQuotaState,
  parseDurationHeaderMs,
  recordProviderFailure,
  recordQuotaHeaders,
  resetProviderCircuit
} from '../src/utils/circuitBreaker.js';

function mkProvider(name, transport = 'api', supportsImages = false, available = true) {
  return {
    name,
    transport,
    supportsImages,
    isAvailable: () => available
  };
}

test('Model deprecation registry flags verified deprecated IDs and supports runtime auto-deprecation', () => {
  assert.equal(isModelDeprecated('gemini-2.0-flash'), true);
  assert.equal(getDeprecationReplacement('gemini-2.0-flash'), 'gemini-3.8-flash');
  assert.equal(isModelDeprecated('gemini-2.5-flash-lite'), true);
  assert.equal(getDeprecationReplacement('gemini-2.5-flash-lite'), 'gemini-3.5-flash-lite');
  assert.equal(isModelDeprecated('meta-llama/llama-4-scout-17b-16e-instruct'), true);
  assert.equal(isModelDeprecated('google/gemini-2.0-flash-exp:free'), true);
  assert.equal(isModelDeprecated('gemini-2.5-flash'), false);
  assert.equal(isModelDeprecated('gemini-3.5-flash-lite'), false);

  markModelDeprecated('test-prov', 'old-model-v1', 'new-model-v2');
  assert.equal(isModelDeprecated('old-model-v1'), true);
  assert.equal(getDeprecationReplacement('old-model-v1'), 'new-model-v2');
  DEPRECATED_MODELS.delete('old-model-v1');
});

test('Capability pre-filtering checks Vision + 10 tools, Vision + 18 tools, Multi-turn image tool results, and paid budget guard', () => {
  const providers = [
    mkProvider('gemini', 'api', true, true),
    mkProvider('groq', 'api', false, true),
    mkProvider('openrouter', 'api', true, true),
    mkProvider('qwen', 'warm-dom', true, true),
    mkProvider('chatgpt', 'warm-dom', true, true)
  ];

  // Vision + 10 tools + multi-turn image tool results
  const tools10 = Array.from({ length: 10 }, (_, i) => ({
    type: 'function',
    function: { name: `tool_${i}`, parameters: { type: 'object', properties: {} } }
  }));
  const multiTurnImgMsgs = [
    { role: 'user', content: 'Inspect screenshot' },
    { role: 'assistant', tool_calls: [{ id: '1', type: 'function', function: { name: 'tool_0', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: '1', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } }] }
  ];
  const req10 = inspectRequestRequirements({
    messages: multiTurnImgMsgs,
    tools: tools10,
    hasImage: true,
    visionPolicy: 'required'
  });
  assert.equal(req10.needsVisionWithTools, true);
  assert.equal(req10.needsMultiTurnTools, true);
  assert.equal(req10.needsImageToolResults, true);
  assert.equal(req10.visionPolicy, 'required');

  const res10 = filterCompatibleProviders(providers, req10);
  const names10 = res10.compatible.map((p) => p.name);
  assert.ok(names10.includes('gemini'));
  assert.ok(names10.includes('openrouter'));
  assert.ok(names10.includes('qwen'));
  assert.ok(!names10.includes('groq'), 'Groq has no verified live vision model');
  assert.ok(!names10.includes('chatgpt'), 'ChatGPT warm-dom does not support multiTurnTools');

  // Vision + 18 tools -> gemini, openrouter, qwen (maxTools 28) compatible; chatgpt (16) excluded
  const tools18 = Array.from({ length: 18 }, (_, i) => ({
    type: 'function',
    function: { name: `tool_${i}`, parameters: { type: 'object', properties: {} } }
  }));
  const req18 = inspectRequestRequirements({
    messages: [{ role: 'user', content: 'Look at this' }],
    tools: tools18,
    hasImage: true,
    visionPolicy: 'required'
  });
  const res18 = filterCompatibleProviders(providers, req18);
  assert.deepEqual(res18.compatible.map((p) => p.name), ['gemini', 'openrouter', 'qwen']);

  // Direct request for a deprecated model is skipped with replacement hint
  const depCheck = filterCompatibleProviders([mkProvider('gemini', 'api', true, true)], req10, {
    isDirect: true,
    modelOverride: 'gemini-2.0-flash'
  });
  assert.equal(depCheck.compatible.length, 0);
  assert.equal(depCheck.skipped[0].reason, 'deprecated_model:gemini-2.0-flash');
  assert.equal(depCheck.skipped[0].replacement, 'gemini-3.8-flash');

  // Paid provider excluded unless allowPaid is true
  const paidBackup = { ...PROVIDER_CAPABILITIES.openrouter.pricing };
  PROVIDER_CAPABILITIES.openrouter.pricing = { inputPer1M: 3, outputPer1M: 15, tier: 'paid_api', authorized: true };
  try {
    const noPaid = filterCompatibleProviders([mkProvider('openrouter', 'api', true, true)], {
      ...req18,
      allowPaid: false
    });
    assert.equal(noPaid.compatible.length, 0);
    assert.equal(noPaid.skipped[0].reason, 'cost_budget_excluded:paid_api');

    const withPaid = filterCompatibleProviders([mkProvider('openrouter', 'api', true, true)], {
      ...req18,
      allowPaid: true
    });
    assert.equal(withPaid.compatible.length, 1);
  } finally {
    PROVIDER_CAPABILITIES.openrouter.pricing = paidBackup;
  }
});

test('Quota-aware router demotes providers with exhausted TPM/RPM or Retry-After in favor of healthy peers', () => {
  resetProviderCircuit();
  const now = Date.now();

  // Simulate Groq reporting exhausted remaining tokens with 45s reset
  recordQuotaHeaders(
    'groq',
    {
      'x-ratelimit-limit-requests': '30',
      'x-ratelimit-remaining-requests': '20',
      'x-ratelimit-limit-tokens': '6000',
      'x-ratelimit-remaining-tokens': '100',
      'x-ratelimit-reset-tokens': '45s'
    },
    { tokensUsed: 5900, now }
  );
  // Simulate Gemini reporting plenty of headroom
  recordQuotaHeaders(
    'gemini',
    {
      'x-ratelimit-limit-requests': '60',
      'x-ratelimit-remaining-requests': '55',
      'x-ratelimit-limit-tokens': '1000000',
      'x-ratelimit-remaining-tokens': '950000',
      'x-ratelimit-reset-tokens': '60s'
    },
    { tokensUsed: 500, now }
  );

  const candidates = [mkProvider('groq', 'api', false, true), mkProvider('gemini', 'api', true, true)];
  const routed = rankProvidersLatencyAware(candidates, {
    roleId: 'agent-act',
    priority: 1,
    requirements: { needsTools: true, estimatedTokens: 1500 },
    liveStatsFn: () => ({ samples: 0 })
  });

  assert.equal(routed.ranked[0].name, 'gemini', 'Gemini with healthy TPM must outrank TPM-exhausted Groq');
  const groqDec = routed.decisions.find((d) => d.provider === 'groq');
  assert.match(groqDec.quotaWarning, /tpm_insufficient/);
  resetProviderCircuit();
});

test('429 with Retry-After header puts provider in RATE_LIMITED cooldown and recovers cleanly after reset', () => {
  resetProviderCircuit();
  assert.equal(parseDurationHeaderMs('60'), 60_000);
  assert.equal(parseDurationHeaderMs('1m30s'), 90_000);
  assert.equal(parseDurationHeaderMs('500ms'), 500);

  const err = new Error('429 Too Many Requests');
  err.statusCode = 429;
  err.retryAfterMs = 20_000;
  assert.equal(classifyError(err, 429), 'rate_limit');

  recordProviderFailure('gemini', err, 429);
  const check = canAttemptProvider('gemini');
  assert.equal(check.allowed, false);
  assert.equal(check.state.status, 'RATE_LIMITED');
  assert.ok(check.retryAfterSec >= 18 && check.retryAfterSec <= 20);
  assert.ok(getProviderQuotaState('gemini').retryAfterSec >= 18);

  // Deprecated single model error must NOT trip outage circuit breaker
  resetProviderCircuit('gemini');
  const depErr = new Error('This model models/gemini-2.0-flash is no longer available');
  depErr.statusCode = 404;
  const depRes = recordProviderFailure('gemini', depErr, 404);
  assert.equal(depRes.category, 'deprecated_model');
  assert.equal(depRes.tripped, false);
  assert.equal(canAttemptProvider('gemini').allowed, true);
  resetProviderCircuit();
});

test('refreshDynamicCapabilities discovers live OpenRouter free vision+tools models from mocked catalog', async () => {
  const mockFetch = async () => ({
    ok: true,
    json: async () => ({
      data: [
        {
          id: 'mock/vision-free:free',
          context_length: 128000,
          architecture: { input_modalities: ['text', 'image'] },
          supported_parameters: ['tools', 'temperature']
        },
        {
          id: 'mock/text-free:free',
          context_length: 64000,
          architecture: { input_modalities: ['text'] },
          supported_parameters: ['tools']
        }
      ]
    })
  });

  const snap = await refreshDynamicCapabilities({ fetchImpl: mockFetch, force: true });
  assert.equal(snap.providers.openrouter.visionModel, 'mock/vision-free:free');
  assert.ok(snap.providers.openrouter.visionFallbackModels.includes('mock/vision-free:free'));
});
