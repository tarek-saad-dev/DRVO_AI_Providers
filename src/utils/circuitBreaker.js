import { env } from '../config/env.js';

/**
 * Error classification separating request/client compatibility errors from
 * true provider outages, rate limits, auth expiry, and safety refusals.
 *
 * Categories that do NOT degrade provider health:
 * - invalid_schema         (HTTP 400 schema/parameter mismatch)
 * - payload_too_large      (HTTP 413 / token limit exceeded)
 * - unsupported_capability (e.g. text-only model sent image)
 * - safety_refusal         (model policy refusal — respected, never bypassed)
 *
 * Categories with dedicated states:
 * - rate_limit             -> RATE_LIMITED (independent cooldown, not outage)
 * - auth_required          -> NEEDS_AUTH (awaits human login)
 * - challenge_blocked      -> CHALLENGE (awaits human verification)
 * - provider_outage        -> counts toward OPEN outage circuit breaker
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
  if (code === 413 || /request too large|payload too large|tokens per minute.*limit|context_length_exceeded|maximum context length/i.test(message)) {
    return 'payload_too_large';
  }
  if (/configured for text-only|unsupported_capability|does not support image|vision is not supported/i.test(message)) {
    return 'unsupported_capability';
  }
  if (code === 401 || /session expired|not found|login|sign_in|needs_auth|unauthorized/i.test(message)) {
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

/**
 * Per-provider Circuit Breaker (CLOSED -> OPEN | RATE_LIMITED | NEEDS_AUTH | CHALLENGE -> HALF_OPEN).
 */
const circuits = new Map();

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

  // Client/request compatibility issues and safety refusals do NOT mean the provider is unhealthy!
  if (
    category === 'invalid_schema' ||
    category === 'payload_too_large' ||
    category === 'unsupported_capability' ||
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
    return;
  }
  circuits.clear();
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
