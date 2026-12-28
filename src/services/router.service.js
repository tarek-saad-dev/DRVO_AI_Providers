/**
 * Latency-Aware Provider Routing Scorer for DRVO_AI_Providers.
 *
 * Dynamically ranks compatible, healthy providers instead of relying only on a static list:
 * - Required capabilities (already pre-filtered before ranking)
 * - Recent P50 & P95 latency (rolling window from metrics.service.js, with cold-start priors)
 * - Recent success rate (demotes degraded / rate-limit-prone providers)
 * - Live browser queue wait penalty (demotes DOM providers when queue is congested)
 * - Native tool-calling preference for interactive agent actions
 * - Task role & priority weighting (P0-P2 interactive -> speed first; P3-P4 background -> reliability/cost)
 */
import { getProviderCapabilities } from '../config/capabilities.js';
import { getProviderLiveStats } from './metrics.service.js';
import { globalBrowserQueue } from '../utils/browserQueue.js';

const SPEED_SENSITIVE_ROLES = new Set(['agent-act', 'fast', 'agent-extract', 'agent-vision']);
const QUALITY_SENSITIVE_ROLES = new Set(['agent-plan', 'coding', 'arabic', 'agent-research']);

/**
 * Computes transparent routing scores and returns candidates sorted highest-score first.
 */
export function rankProvidersLatencyAware(
  candidates,
  {
    roleId = null,
    priority = 2,
    requirements = {},
    queueStats = null,
    liveStatsFn = getProviderLiveStats
  } = {}
) {
  if (!Array.isArray(candidates) || candidates.length <= 1) {
    return {
      ranked: Array.isArray(candidates) ? [...candidates] : [],
      decisions: (candidates || []).map((p, idx) => ({
        provider: p.name,
        score: 100 - idx,
        reason: 'single_candidate'
      }))
    };
  }

  const qStats = queueStats || globalBrowserQueue.stats();
  const isInteractive = Number(priority) <= 2;
  const speedHeavy = SPEED_SENSITIVE_ROLES.has(roleId) || (isInteractive && Boolean(requirements.needsTools));
  const qualityHeavy = QUALITY_SENSITIVE_ROLES.has(roleId) && !requirements.needsTools;

  const scored = candidates.map((provider, origIdx) => {
    const cap = getProviderCapabilities(provider);
    const live = liveStatsFn(provider.name) || {};
    const isApi = provider.transport === 'api' || cap.transport === 'api';

    // 1. Estimated latency (live P50/P95 weighted, falling back to capability prior)
    const priorMs = cap.baseLatencyMs ?? (isApi ? 1400 : 11000);
    const estP50 = typeof live.p50Ms === 'number' && live.samples >= 2 ? live.p50Ms : priorMs;
    const estP95 = typeof live.p95Ms === 'number' && live.samples >= 2 ? live.p95Ms : Math.round(estP50 * 1.35);

    // Add estimated browser queue wait penalty for DOM providers when queue has active/queued items
    const estQueueWaitMs = isApi ? 0 : Math.max(0, (qStats.queued || 0) * 6000 + ((qStats.active || 0) >= (qStats.maxConcurrent || 2) ? 4000 : 0));
    const effectiveLatencyMs = Math.round(estP50 * 0.7 + estP95 * 0.3 + estQueueWaitMs);

    // Latency score: 0..100 (<=500ms -> ~100, 1500ms -> ~82, 5000ms -> ~40, 12000ms -> ~10)
    const latencyScore = Math.max(0, Math.min(100, Math.round(105 - Math.log2(Math.max(250, effectiveLatencyMs) / 250) * 18)));

    // 2. Reliability score: 0..100 (cold-start neutral 88; penalized sharply on recent errors)
    const reliabilityScore =
      typeof live.recentSuccessRate === 'number' && live.samples >= 2
        ? Math.round(live.recentSuccessRate * 100)
        : 88;

    // 3. Role preference prior (preserves curated role ordering when latency/health are equal)
    const rolePriorScore = Math.max(20, 100 - origIdx * 10);

    // 4. Capability & Transport bonus
    let capBonus = 0;
    if (requirements.needsTools && cap.nativeToolCalling) capBonus += 25;
    if (requirements.needsImages && isApi && cap.imageInput) capBonus += 20;
    if (!isApi && speedHeavy) capBonus -= 22; // strongly avoid 12s DOM tabs during interactive browser loops when fast API exists
    if (!isInteractive && isApi) capBonus += 8; // low-cost free APIs preferred for background tasks too

    // 5. Weighted composite score
    const wLatency = speedHeavy ? 0.50 : qualityHeavy ? 0.20 : 0.35;
    const wReliability = 0.30;
    const wRole = qualityHeavy ? 0.50 : speedHeavy ? 0.20 : 0.35;

    const totalScore = Number(
      (latencyScore * wLatency + reliabilityScore * wReliability + rolePriorScore * wRole + capBonus).toFixed(2)
    );

    return {
      provider,
      origIdx,
      score: totalScore,
      meta: {
        provider: provider.name,
        transport: isApi ? 'api' : 'warm-dom',
        score: totalScore,
        effectiveLatencyMs,
        estP50Ms: estP50,
        estP95Ms: estP95,
        estQueueWaitMs,
        reliabilityPct: reliabilityScore,
        samples: live.samples || 0
      }
    };
  });

  scored.sort((a, b) => b.score - a.score || a.origIdx - b.origIdx);

  return {
    ranked: scored.map((s) => s.provider),
    decisions: scored.map((s) => s.meta)
  };
}
