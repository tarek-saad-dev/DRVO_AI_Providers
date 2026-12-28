/**
 * Quota & Latency-Aware Provider Routing Scorer for DRVO_AI_Providers (Phase 2B.5).
 *
 * Dynamically ranks compatible, healthy providers considering:
 * - Available quota (remaining RPM / TPM / RPD, Retry-After, reset time)
 * - Estimated request size vs remaining token quota
 * - Recent P50 & P95 latency (rolling window from metrics.service.js, with cold-start priors)
 * - Recent success rate / failures
 * - Live browser queue wait penalty
 * - Required capabilities (native tools, vision+tools combined)
 * - Authorized cost budget (never escalates to paid_api outside approved budget)
 */
import { getProviderCapabilities } from '../config/capabilities.js';
import { getProviderQuotaState } from '../utils/circuitBreaker.js';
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
    liveStatsFn = getProviderLiveStats,
    quotaStatsFn = getProviderQuotaState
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
  const estReqTokens = Number(requirements.estimatedTokens) || Math.ceil((Number(requirements.payloadChars) || 1200) / 4);

  const scored = candidates.map((provider, origIdx) => {
    const cap = getProviderCapabilities(provider);
    const live = liveStatsFn(provider.name) || {};
    const quota = quotaStatsFn(provider.name) || {};
    const isApi = provider.transport === 'api' || cap.transport === 'api';

    // 1. Estimated latency (live P50/P95 weighted, falling back to capability prior)
    const priorMs = cap.baseLatencyMs ?? (isApi ? 1400 : 11000);
    const estP50 = typeof live.p50Ms === 'number' && live.samples >= 2 ? live.p50Ms : priorMs;
    const estP95 = typeof live.p50Ms === 'number' && typeof live.p95Ms === 'number' && live.samples >= 2
      ? live.p95Ms
      : Math.round(estP50 * 1.35);

    const estQueueWaitMs = isApi
      ? 0
      : Math.max(0, (qStats.queued || 0) * 6000 + ((qStats.active || 0) >= (qStats.maxConcurrent || 2) ? 4000 : 0));
    const effectiveLatencyMs = Math.round(estP50 * 0.7 + estP95 * 0.3 + estQueueWaitMs);
    const latencyScore = Math.max(
      0,
      Math.min(100, Math.round(105 - Math.log2(Math.max(250, effectiveLatencyMs) / 250) * 18))
    );

    // 2. Reliability score: 0..100
    const reliabilityScore =
      typeof live.recentSuccessRate === 'number' && live.samples >= 2
        ? Math.round(live.recentSuccessRate * 100)
        : 88;

    // 3. Quota headroom score: 0..100 (heavily penalizes exhausted/low RPM or TPM or active Retry-After)
    let quotaScore = 90;
    let quotaWarning = null;
    if (quota.retryAfterSec > 0) {
      quotaScore = 0;
      quotaWarning = `retry_after_${quota.retryAfterSec}s`;
    } else {
      if (typeof quota.remainingRequests === 'number') {
        if (quota.remainingRequests <= 0) {
          quotaScore = 5;
          quotaWarning = 'rpm_exhausted';
        } else if (typeof quota.limitRequests === 'number' && quota.limitRequests > 0) {
          const pct = quota.remainingRequests / quota.limitRequests;
          if (pct < 0.1) {
            quotaScore = Math.min(quotaScore, 25);
            quotaWarning = 'rpm_low';
          } else if (pct < 0.25) {
            quotaScore = Math.min(quotaScore, 60);
          } else {
            quotaScore = Math.max(quotaScore, 95);
          }
        }
      }
      if (typeof quota.remainingTokens === 'number') {
        if (quota.remainingTokens < estReqTokens) {
          quotaScore = Math.min(quotaScore, 5);
          quotaWarning = `tpm_insufficient_${quota.remainingTokens}_lt_${estReqTokens}`;
        } else if (typeof quota.limitTokens === 'number' && quota.limitTokens > 0) {
          const pct = quota.remainingTokens / quota.limitTokens;
          if (pct < 0.15) {
            quotaScore = Math.min(quotaScore, 30);
            quotaWarning = quotaWarning || 'tpm_low';
          }
        }
      }
    }

    // 4. Role preference prior
    const rolePriorScore = Math.max(20, 100 - origIdx * 10);

    // 5. Capability, Verification & Cost Budget Bonus/Penalty
    let capBonus = 0;
    if (requirements.needsTools && cap.nativeToolCalling) capBonus += 25;
    if (requirements.needsImages && isApi && cap.imageInput) capBonus += 20;
    if (requirements.needsVisionWithTools && cap.visionWithTools) capBonus += 12;
    if (!isApi && speedHeavy) capBonus -= 22;
    if (!isInteractive && isApi) capBonus += 8;
    if (cap.pricing?.tier === 'paid_api' && !requirements.allowPaid) capBonus -= 200;
    if (quotaScore <= 5) capBonus -= 45; // Strongly demote quota-exhausted provider below healthy peers

    // 6. Weighted composite score
    const wLatency = speedHeavy ? 0.38 : qualityHeavy ? 0.18 : 0.28;
    const wReliability = 0.24;
    const wQuota = 0.20;
    const wRole = qualityHeavy ? 0.38 : speedHeavy ? 0.18 : 0.28;

    const totalScore = Number(
      (
        latencyScore * wLatency +
        reliabilityScore * wReliability +
        quotaScore * wQuota +
        rolePriorScore * wRole +
        capBonus
      ).toFixed(2)
    );

    return {
      provider,
      origIdx,
      score: totalScore,
      meta: {
        provider: provider.name,
        transport: isApi ? 'api' : 'warm-dom',
        costTier: cap.pricing?.tier || cap.costTier || 'free_api',
        score: totalScore,
        effectiveLatencyMs,
        estP50Ms: estP50,
        estP95Ms: estP95,
        estQueueWaitMs,
        reliabilityPct: reliabilityScore,
        quotaScore,
        ...(quotaWarning ? { quotaWarning } : {}),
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
