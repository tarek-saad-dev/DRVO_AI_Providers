import { env } from '../config/env.js';

/**
 * Error classification separating request/client compatibility & deprecation errors from
 * true provider outages, rate limits, auth expiry, and safety refusals.
 */
export function classifyError(errOrMessage, statusCode = null) {
  if (errOrMessage?.errorCategory) return errOrMessage.errorCategory;

  const code = statusCode || errOrMessage?.statusCode || null;
  const message = String(
    typeof errOrMessage === 'string'
      ? errOrMessage
      : errOrMessage?.message || ''
  );

  if (/safety_refusal/i.test(message)) return 'safety_refusal';
  if (
    code === 404 ||
    /no longer available|decommissioned|model.*not found|deprecated/i.test(message)
  ) {
    return 'deprecated_model';
  }
  if (code === 413 || /request too large|payload too large|tokens per minute.*limit|context_length_exceeded|maximum context length/i.test(message)) {
    return 'payload_too_large';
  }
  if (/configured for text-only|unsupported_capability|does not support image|vision is not supported/i.test(message)) {
    return 'unsupported_capability';
  }
  if (code === 401 || /session expired|login|sign_in|needs_auth|unauthorized/i.test(message)) {
    return 'auth_required';
  }
  if (code === 429 || /rate limit|too many requests|quota|resource_exhausted/i.test(message)) {
    return 'rate_limit';
  }
  if (code === 503 && /captcha|human|turnstile|verification|challenge/i.test(message)) {
    return 'challenge_blocked';
  }
  if (code === 400 || /invalid_request_error|invalid schema|invalid argument|bad request/i.test(message)) {
    return 'invalid_schema';
  }

  return 'provider_outage';
}

/** Parses Retry-After or rate-limit duration strings (e.g. "60", "1m30s", "500ms", HTTP date) into ms. */
export function parseDurationHeaderMs(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const str = String(raw).trim();
  if (/^\d+(\.\d+)?$/.test(str)) {
    return Math.max(0, Math.round(Number(str) * 1000));
  }
  // Duration like "2m15.5s", "45s", "500ms", "1h2m"
  const re = /(\d+(?:\.\d+)?)\s*(ms|s|m|h)/gi;
  let total = 0;
  let matched = false;
  let m;
  while ((m = re.exec(str)) !== null) {
    matched = true;
    const val = Number(m[1]);
    const unit = m[2].toLowerCase();
    if (unit === 'ms') total += val;
    else if (unit === 's') total += val * 1000;
    else if (unit === 'm') total += val * 60_000;
    else if (unit === 'h') total += val * 3_600_000;
  }
  if (matched) return Math.max(0, Math.round(total));
  const dateMs = Date.parse(str);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, dateMs - Date.now());
  }
  return null;
}

/**
 * Per-provider Circuit Breaker + Live Quota State (RPM / TPM / RPD / Retry-After / Reset Time).
 */
const circuits = new Map();
const quotas = new Map();

function getOrCreate(name) {
  let state = circuits.get(name);
  if (!state) {
    state = {
      name,
      status: 'CLOSED', // CLOSED | OPEN | RATE_LIMITED | NEEDS_AUTH | CHALLENGE | HALF_OPEN
      consecutiveFailures: 0,
      openedAt: null,
      cooldownUntil: null,
      lastError: null,
      lastErrorCategory: null,
      lastStatusCode: null,
      totalTrips: 0
    };
    circuits.set(name, state);
  }
  return state;
}

function getOrCreateQuota(name) {
  let q = quotas.get(name);
  if (!q) {
    q = {
      name,
      limitRequests: null,
      remainingRequests: null,
      resetRequestsAt: null,
      limitTokens: null,
      remainingTokens: null,
      resetTokensAt: null,
      retryAfterUntil: null,
      rpmTimestamps: [],
      tpmEntries: [], // { at, tokens }
      rpdDay: new Date().toISOString().slice(0, 10),
      rpdCount: 0,
      updatedAt: null
    };
    quotas.set(name, q);
  }
  return q;
}

function pruneQuotaWindow(q, now = Date.now()) {
  const cutoff = now - 60_000;
  if (q.rpmTimestamps.length) {
    q.rpmTimestamps = q.rpmTimestamps.filter((t) => t >= cutoff);
  }
  if (q.tpmEntries.length) {
    q.tpmEntries = q.tpmEntries.filter((e) => e.at >= cutoff);
  }
  const today = new Date(now).toISOString().slice(0, 10);
  if (q.rpdDay !== today) {
    q.rpdDay = today;
    q.rpdCount = 0;
  }
}

/**
 * Records official upstream rate-limit headers from Groq, Gemini, OpenRouter, Cerebras, etc.
 */
export function recordQuotaHeaders(name, headers, { tokensUsed = 0, now = Date.now() } = {}) {
  const q = getOrCreateQuota(name);
  pruneQuotaWindow(q, now);

  q.rpmTimestamps.push(now);
  q.rpdCount += 1;
  if (tokensUsed > 0) {
    q.tpmEntries.push({ at: now, tokens: tokensUsed });
  }

  const getH = (k) => {
    if (!headers) return null;
    if (typeof headers.get === 'function') return headers.get(k);
    return headers[k] ?? headers[k.toLowerCase()] ?? null;
  };

  const num = (v) => {
    const n = Number(v);
    return v !== null && v !== '' && Number.isFinite(n) ? n : null;
  };

  const limReq = num(getH('x-ratelimit-limit-requests'));
  const remReq = num(getH('x-ratelimit-remaining-requests'));
  const rstReqMs = parseDurationHeaderMs(getH('x-ratelimit-reset-requests'));
  const limTok = num(getH('x-ratelimit-limit-tokens'));
  const remTok = num(getH('x-ratelimit-remaining-tokens'));
  const rstTokMs = parseDurationHeaderMs(getH('x-ratelimit-reset-tokens'));
  const retryAfterMs = parseDurationHeaderMs(getH('retry-after'));

  if (limReq !== null) q.limitRequests = limReq;
  if (remReq !== null) q.remainingRequests = remReq;
  if (rstReqMs !== null) q.resetRequestsAt = now + rstReqMs;
  if (limTok !== null) q.limitTokens = limTok;
  if (remTok !== null) q.remainingTokens = remTok;
  if (rstTokMs !== null) q.resetTokensAt = now + rstTokMs;
  if (retryAfterMs !== null && retryAfterMs > 0) q.retryAfterUntil = now + retryAfterMs;

  q.updatedAt = new Date(now).toISOString();
  return getProviderQuotaState(name, now);
}

export function getProviderQuotaState(name, now = Date.now()) {
  const q = getOrCreateQuota(name);
  pruneQuotaWindow(q, now);

  // Clear expired reset timestamps so stale zeroes don't permanently block a provider
  const reqResetExpired = q.resetRequestsAt !== null && now >= q.resetRequestsAt;
  const tokResetExpired = q.resetTokensAt !== null && now >= q.resetTokensAt;
  const retryExpired = q.retryAfterUntil !== null && now >= q.retryAfterUntil;

  const remainingRequests = reqResetExpired ? q.limitRequests : q.remainingRequests;
  const remainingTokens = tokResetExpired ? q.limitTokens : q.remainingTokens;
  const retryAfterSec = !retryExpired && q.retryAfterUntil ? Math.ceil((q.retryAfterUntil - now) / 1000) : 0;
  const usedTpm = q.tpmEntries.reduce((s, e) => s + e.tokens, 0);

  return {
    name,
    limitRequests: q.limitRequests,
    remainingRequests,
    resetRequestsAt: reqResetExpired ? null : q.resetRequestsAt ? new Date(q.resetRequestsAt).toISOString() : null,
    limitTokens: q.limitTokens,
    remainingTokens,
    resetTokensAt: tokResetExpired ? null : q.resetTokensAt ? new Date(q.resetTokensAt).toISOString() : null,
    retryAfterSec,
    observedRpm: q.rpmTimestamps.length,
    observedTpm: usedTpm,
    observedRpd: q.rpdCount,
    updatedAt: q.updatedAt
  };
}

export function getAllQuotaStates() {
  const out = {};
  for (const name of quotas.keys()) {
    out[name] = getProviderQuotaState(name);
  }
  return out;
}

export function canAttemptProvider(name) {
  const state = getOrCreate(name);
  if (state.status === 'CLOSED') return { allowed: true, state };

  const now = Date.now();
  if (state.cooldownUntil && now >= state.cooldownUntil) {
    state.status = 'HALF_OPEN';
    return { allowed: true, state };
  }

  if (state.status === 'HALF_OPEN') {
    return { allowed: true, state };
  }

  return {
    allowed: false,
    state,
    retryAfterSec: Math.max(1, Math.ceil(((state.cooldownUntil || now) - now) / 1000))
  };
}

export function recordProviderSuccess(name) {
  const state = getOrCreate(name);
  state.status = 'CLOSED';
  state.consecutiveFailures = 0;
  state.openedAt = null;
  state.cooldownUntil = null;
  state.lastError = null;
  state.lastErrorCategory = null;
  state.lastStatusCode = null;
}

export function recordProviderFailure(name, errOrMessage, statusCode = null) {
  const state = getOrCreate(name);
  const code = statusCode || errOrMessage?.statusCode || null;
  const message =
    typeof errOrMessage === 'string'
      ? errOrMessage
      : errOrMessage?.message || 'Unknown provider failure';
  const category = classifyError(errOrMessage, code);

  state.lastError = message;
  state.lastErrorCategory = category;
  state.lastStatusCode = code;

  // Client/request compatibility, deprecated single model ID, and safety refusals do NOT mean provider outage!
  if (
    category === 'invalid_schema' ||
    category === 'payload_too_large' ||
    category === 'unsupported_capability' ||
    category === 'deprecated_model' ||
    category === 'safety_refusal'
  ) {
    return { ...state, category, tripped: false };
  }

  // Dedicated independent states (separate from outage circuit)
  if (category === 'rate_limit') {
    const retryMs = Number(errOrMessage?.retryAfterMs) || 60 * 1000;
    state.status = 'RATE_LIMITED';
    state.openedAt = Date.now();
    state.cooldownUntil = Date.now() + retryMs;
    state.totalTrips += 1;
    const q = getOrCreateQuota(name);
    q.retryAfterUntil = Date.now() + retryMs;
    return { ...state, category, tripped: true };
  }

  if (category === 'auth_required') {
    state.status = 'NEEDS_AUTH';
    state.openedAt = Date.now();
    state.cooldownUntil = Date.now() + 15 * 60 * 1000;
    state.totalTrips += 1;
    return { ...state, category, tripped: true };
  }

  if (category === 'challenge_blocked') {
    state.status = 'CHALLENGE';
    state.openedAt = Date.now();
    state.cooldownUntil = Date.now() + 15 * 60 * 1000;
    state.totalTrips += 1;
    return { ...state, category, tripped: true };
  }

  // True provider outage (5xx, ECONNRESET, timeout)
  state.consecutiveFailures += 1;
  const threshold = env.circuitFailureThreshold || 2;
  const shouldTrip = state.status === 'HALF_OPEN' || state.consecutiveFailures >= threshold;

  if (shouldTrip) {
    const cooldownMs = env.circuitCooldownMs || 5 * 60 * 1000;
    state.status = 'OPEN';
    state.openedAt = Date.now();
    state.cooldownUntil = Date.now() + cooldownMs;
    state.totalTrips += 1;
  }

  return { ...state, category, tripped: shouldTrip };
}

export function resetProviderCircuit(name = null) {
  if (name) {
    circuits.delete(name);
    quotas.delete(name);
    return;
  }
  circuits.clear();
  quotas.clear();
}

export function getProviderCircuit(name) {
  const check = canAttemptProvider(name);
  return {
    status: check.state.status,
    consecutiveFailures: check.state.consecutiveFailures,
    retryAfterSec: check.allowed ? 0 : check.retryAfterSec,
    lastError: check.state.lastError,
    lastErrorCategory: check.state.lastErrorCategory,
    lastStatusCode: check.state.lastStatusCode,
    totalTrips: check.state.totalTrips
  };
}

export function getAllCircuitStates() {
  const result = {};
  for (const name of circuits.keys()) {
    result[name] = getProviderCircuit(name);
  }
  return result;
}
