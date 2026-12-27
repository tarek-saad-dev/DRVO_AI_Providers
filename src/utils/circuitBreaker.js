import { env } from '../config/env.js';

/**
 * Per-provider Circuit Breaker (CLOSED -> OPEN -> HALF_OPEN).
 * Prevents slow cascading timeouts when a provider hits rate limits, auth expiry,
 * or repeated errors during automated agent loops.
 */
const circuits = new Map();

function getOrCreate(name) {
  let state = circuits.get(name);
  if (!state) {
    state = {
      name,
      status: 'CLOSED', // CLOSED | OPEN | HALF_OPEN
      consecutiveFailures: 0,
      openedAt: null,
      cooldownUntil: null,
      lastError: null,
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
  if (state.status === 'OPEN' && state.cooldownUntil && now >= state.cooldownUntil) {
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
  state.lastStatusCode = null;
}

export function recordProviderFailure(name, errOrMessage, statusCode = null) {
  const state = getOrCreate(name);
  const code = statusCode || errOrMessage?.statusCode || null;
  const message =
    typeof errOrMessage === 'string'
      ? errOrMessage
      : errOrMessage?.message || 'Unknown provider failure';

  state.consecutiveFailures += 1;
  state.lastError = message;
  state.lastStatusCode = code;

  // Immediate trip on auth expiry (401), CAPTCHA/bot gate (503), or rate limit (429)
  const isAuthError = code === 401 || /session expired|not found|login|sign_in|needs_auth/i.test(message);
  const isRateLimit = code === 429 || /rate limit|too many requests|quota/i.test(message);
  const isChallenge = code === 503 && /captcha|human|turnstile|verification|challenge/i.test(message);

  const threshold = env.circuitFailureThreshold || 2;
  const shouldTrip =
    state.status === 'HALF_OPEN' ||
    isAuthError ||
    isRateLimit ||
    isChallenge ||
    state.consecutiveFailures >= threshold;

  if (shouldTrip) {
    let cooldownMs = env.circuitCooldownMs || 5 * 60 * 1000;
    if (isRateLimit) cooldownMs = 60 * 1000; // 1 min cooldown on 429
    if (isAuthError) cooldownMs = 15 * 60 * 1000; // 15 min until human takeover resets it

    state.status = 'OPEN';
    state.openedAt = Date.now();
    state.cooldownUntil = state.openedAt + cooldownMs;
    state.totalTrips += 1;
  }

  return state;
}

export function resetProviderCircuit(name = null) {
  if (name) {
    circuits.delete(name);
    return;
  }
  circuits.clear();
}

export function getAllCircuitStates() {
  const now = Date.now();
  const out = {};
  for (const [name, state] of circuits.entries()) {
    const isExpiredOpen = state.status === 'OPEN' && state.cooldownUntil && now >= state.cooldownUntil;
    out[name] = {
      status: isExpiredOpen ? 'HALF_OPEN' : state.status,
      consecutiveFailures: state.consecutiveFailures,
      retryAfterSec:
        state.status === 'OPEN' && state.cooldownUntil && now < state.cooldownUntil
          ? Math.ceil((state.cooldownUntil - now) / 1000)
          : 0,
      lastError: state.lastError,
      lastStatusCode: state.lastStatusCode,
      totalTrips: state.totalTrips
    };
  }
  return out;
}
