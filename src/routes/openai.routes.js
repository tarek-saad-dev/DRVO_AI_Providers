import crypto from 'node:crypto';
import { Router } from 'express';
import { env } from '../config/env.js';
import {
  filterCompatibleProviders,
  inspectRequestRequirements,
  refreshDynamicCapabilities
} from '../config/capabilities.js';
import { detectSmartRole, ROLES } from '../config/roles.js';
import { recordProviderMetric } from '../services/metrics.service.js';
import { rankProvidersLatencyAware } from '../services/router.service.js';
import {
  compileMessagesForDom,
  isSafetyRefusal,
  parseAndRepairDomOutput
} from '../services/toolShim.service.js';
import {
  canAttemptProvider,
  classifyError,
  recordProviderFailure,
  recordProviderSuccess
} from '../utils/circuitBreaker.js';
import { normalizePriority } from '../utils/queue.js';
import { isSessionBoundToWarmTab, isWarmProviderEnabled } from '../utils/warmTabPool.js';
import { getProvidersRegistry } from './unified.routes.js';

const router = Router();

/**
 * GET /v1/models
 * Standard OpenAI models endpoint so Instinct & any OpenAI SDK can discover
 * virtual roles (role:agent-act, role:agent-vision, role:agent-plan, ...) and providers.
 */
router.get('/models', (_req, res) => {
  const providers = getProvidersRegistry();
  const created = Math.floor(Date.now() / 1000);
  const data = [
    { id: 'auto', object: 'model', created, owned_by: 'drvo-ai-providers' },
    { id: 'smart', object: 'model', created, owned_by: 'drvo-ai-providers' }
  ];

  for (const role of Object.values(ROLES)) {
    data.push({
      id: `role:${role.id}`,
      object: 'model',
      created,
      owned_by: 'drvo-role'
    });
  }

  for (const p of Object.values(providers)) {
    if (!p.isAvailable()) continue;
    data.push({
      id: p.name,
      object: 'model',
      created,
      owned_by: `drvo-${p.transport || 'dom'}`
    });
  }

  res.json({ object: 'list', data });
});

function resolveTargetSelection(modelField, messages, hasImage) {
  const raw = String(modelField || 'smart').trim();
  const lower = raw.toLowerCase();
  const providers = getProvidersRegistry();

  // Explicit provider:model override, e.g. "groq/llama-3.3-70b-versatile"
  if (raw.includes('/') && !lower.startsWith('role:')) {
    const slashIdx = raw.indexOf('/');
    const provName = raw.slice(0, slashIdx).toLowerCase();
    const specificModel = raw.slice(slashIdx + 1);
    if (providers[provName]) {
      return {
        mode: 'direct',
        candidates: [providers[provName]],
        modelOverride: specificModel,
        roleId: null
      };
    }
  }

  // Direct provider match (e.g. "qwen", "claude", "groq", "provider:deepseek")
  const cleanedDirect = lower.startsWith('provider:') ? lower.slice(9) : lower;
  if (providers[cleanedDirect]) {
    return {
      mode: 'direct',
      candidates: [providers[cleanedDirect]],
      modelOverride: undefined,
      roleId: null
    };
  }

  // Role selection: "role:agent-act", "agent-act", "smart", or "auto"
  let roleId = null;
  if (lower.startsWith('role:')) {
    roleId = lower.slice(5);
  } else if (ROLES[lower]) {
    roleId = lower;
  } else if (lower === 'smart') {
    const lastUser = [...messages].reverse().find((m) => m?.role === 'user');
    const previewText =
      typeof lastUser?.content === 'string'
        ? lastUser.content
        : Array.isArray(lastUser?.content)
          ? lastUser.content.map((p) => p?.text || '').join(' ')
          : '';
    roleId = detectSmartRole({ message: previewText, hasImage });
  }

  const orderList = roleId && ROLES[roleId] ? ROLES[roleId].order : env.fallbackOrder;
  const candidates = orderList
    .map((name) => providers[name])
    .filter((p) => p && p.isAvailable() && (!hasImage || p.supportsImages));

  return {
    mode: roleId ? `role:${roleId}` : 'auto',
    candidates,
    modelOverride: undefined,
    roleId
  };
}

function initSseHeaders(res, extraHeaders = {}) {
  if (res.headersSent) return;
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  for (const [k, v] of Object.entries(extraHeaders)) {
    if (v !== undefined && v !== null) res.setHeader(k, String(v));
  }
  res.flushHeaders?.();
}

function writeSseChunk(res, { id, created, model, delta, finishReason = null }) {
  const payload = {
    id,
    object: 'chat.completion.chunk',
    created,
    model,
    choices: [
      {
        index: 0,
        delta,
        finish_reason: finishReason
      }
    ]
  };
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

function approxTokens(text) {
  return Math.max(1, Math.ceil(String(text || '').length / 4));
}

function stripImagesFromMessages(messages) {
  return messages.map((m) => {
    if (!m || !Array.isArray(m.content)) return m;
    if (!m.content.some((p) => p?.type === 'image_url')) return m;
    const kept = m.content.filter((p) => p?.type !== 'image_url');
    return {
      ...m,
      content:
        kept.length > 0
          ? kept
          : [{ type: 'text', text: '[Image omitted: vision providers temporarily rate-limited; use DOM/text context.]' }]
    };
  });
}

/**
 * POST /v1/chat/completions
 * Production OpenAI-compatible Inference Gateway for Instinct & OpenAI SDKs.
 *
 * Features:
 * - model: "role:agent-act" | "role:agent-vision" | "role:agent-plan" | "role:agent-research" | "role:agent-extract" | "smart" | "auto" | "<provider>"
 * - X-Session-Id header (or body.session_id) for stateful Warm Tab continuation
 * - Native tools/response_format on API providers + Automatic Tool/JSON Shim + Groq 0.4s Repair on DOM providers
 * - Real-time SSE streaming (stream: true) on both API & Warm-Tab DOM providers
 * - Circuit Breaker with automatic failover across healthy providers
 */
router.post('/chat/completions', async (req, res, next) => {
  try {
    const body = req.body ?? {};
    const messages = Array.isArray(body.messages) ? body.messages : [];
    if (messages.length === 0) {
      return res.status(400).json({
        error: {
          message: 'Field "messages" must be a non-empty array of OpenAI chat messages.',
          type: 'invalid_request_error',
          param: 'messages'
        }
      });
    }

    const sessionId =
      String(req.headers['x-session-id'] || body.session_id || body.user || '').trim() || null;
    // Server-governed priority (P0 reserved only for callers holding AUTH_CONSOLE_TOKEN; P1-P4 open)
    const rawPriority = req.headers['x-drvo-priority'] || body.priority || 'P2';
    const allowCritical =
      Boolean(env.authConsoleToken) &&
      String(req.headers['x-auth-token'] || '').trim() === env.authConsoleToken;
    const priority = normalizePriority(rawPriority, { allowCritical });
    const tools = Array.isArray(body.tools) && body.tools.length > 0 ? body.tools : null;
    const toolChoice = body.tool_choice ?? null;
    const responseFormat = body.response_format ?? null;
    const stream = Boolean(body.stream);
    const temperature = typeof body.temperature === 'number' ? body.temperature : undefined;
    const maxTokens = Number(body.max_tokens || body.max_completion_tokens) || 4096;
    const timeoutMs = Number(body.timeout_ms || body.timeoutMs) || env.defaultTimeoutMs;
    const deadlineAt = Date.now() + timeoutMs;

    // Unified Retry Budget & Vision Policy headers
    const rawVisionPolicy = String(
      req.headers['x-drvo-vision-policy'] || body.vision_policy || ''
    )
      .trim()
      .toLowerCase();
    const allowPaid =
      String(req.headers['x-drvo-allow-paid'] || body.allow_paid || '').toLowerCase() === 'true';
    const requestedMaxAttempts = Number(
      req.headers['x-drvo-max-attempts'] || body.max_attempts || 4
    );
    const maxAttempts = Number.isFinite(requestedMaxAttempts)
      ? Math.max(1, Math.min(6, Math.round(requestedMaxAttempts)))
      : 4;

    // Trigger non-blocking TTL-cached dynamic catalog refresh
    void refreshDynamicCapabilities().catch(() => {});

    // Pre-compile full DOM prompt once to check for attached images & token estimates
    const fullDomCompiled = await compileMessagesForDom({
      messages,
      tools,
      toolChoice,
      responseFormat,
      incrementalOnly: false
    });
    const hasRawImage = Boolean(fullDomCompiled.image);
    const hasImage = rawVisionPolicy === 'none' ? false : hasRawImage;

    const selection = resolveTargetSelection(body.model, messages, hasImage);

    // Capability-Based Routing: inspect request requirements and filter out
    // incompatible, deprecated, or over-budget providers BEFORE dispatching!
    const requestRequirements = inspectRequestRequirements({
      messages,
      tools,
      toolChoice,
      responseFormat,
      stream,
      hasImage,
      visionPolicy: rawVisionPolicy || null,
      allowPaid
    });
    const { compatible: compatibleCandidates, skipped: skippedIncompatible } =
      filterCompatibleProviders(selection.candidates, requestRequirements, {
        isDirect: selection.mode === 'direct',
        modelOverride: selection.modelOverride
      });

    // Filter out circuit-open / rate-limited / auth-blocked providers
    // (if all compatible circuits are open, allow half-open fallback except NEEDS_AUTH/CHALLENGE)
    let healthyCandidates = compatibleCandidates.filter((p) => canAttemptProvider(p.name).allowed);
    if (healthyCandidates.length === 0) {
      healthyCandidates = compatibleCandidates.filter((p) => {
        const st = canAttemptProvider(p.name).state.status;
        return st !== 'NEEDS_AUTH' && st !== 'CHALLENGE';
      });
    }
    if (healthyCandidates.length === 0) {
      healthyCandidates = compatibleCandidates;
    }

    // Latency-Aware Provider Routing: score compatible healthy providers by live P50/P95,
    // success rate, queue wait, native tool/vision capabilities, role, and priority.
    let routingDecisions = [];
    if (selection.mode !== 'direct' && healthyCandidates.length > 1) {
      const routed = rankProvidersLatencyAware(healthyCandidates, {
        roleId: selection.roleId,
        priority,
        requirements: requestRequirements
      });
      healthyCandidates = routed.ranked;
      routingDecisions = routed.decisions;
    }

    if (healthyCandidates.length === 0) {
      const visionRequired = requestRequirements.visionPolicy === 'required';
      const status = visionRequired ? 503 : skippedIncompatible.length > 0 ? 422 : 503;
      const code = visionRequired
        ? 'vision_unavailable'
        : skippedIncompatible.length > 0
          ? 'no_compatible_providers'
          : 'no_providers_available';
      return res.status(status).json({
        error: {
          message: visionRequired
            ? 'No compatible vision provider is currently available for this VISION_REQUIRED request.'
            : skippedIncompatible.length > 0
              ? 'No compatible AI provider matches the request requirements (e.g., images, tool count, or payload size).'
              : 'No AI providers are currently available for this request.',
          type: status === 422 ? 'invalid_request_error' : 'server_error',
          code,
          waitingState: visionRequired ? 'WAITING_VISION' : 'WAITING_PROVIDER',
          requirements: requestRequirements,
          skippedIncompatible
        }
      });
    }

    const completionId = `chatcmpl-${crypto.randomBytes(8).toString('hex')}`;
    const created = Math.floor(Date.now() / 1000);
    const attempts = [];
    let activeMessages = rawVisionPolicy === 'none' && hasRawImage ? stripImagesFromMessages(messages) : messages;
    let degradedMode = '';

    // Build candidate queue bounded by unified retry budget (`maxAttempts`) and total `deadlineAt`.
    // Only VISION_OPTIONAL may gracefully degrade to text-only; VISION_REQUIRED NEVER degrades!
    const triedNames = new Set();
    const runQueue = [...healthyCandidates];
    let didDegradeToText = false;

    for (let idx = 0; idx < runQueue.length; idx++) {
      if (attempts.length >= maxAttempts) break;
      if (Date.now() >= deadlineAt - 1500) break;
      const provider = runQueue[idx];
      triedNames.add(provider.name);
      const started = Date.now();
      const remainingTimeoutMs = Math.max(2500, deadlineAt - Date.now());
      const isApi = provider.transport === 'api';
      const canStreamLive =
        stream &&
        !tools &&
        !responseFormat &&
        (isApi || isWarmProviderEnabled(provider.name));

      let streamedAnyChunk = false;

      const onChunk = canStreamLive
        ? (deltaText) => {
            if (!deltaText) return;
            if (!streamedAnyChunk) {
              initSseHeaders(res, {
                'X-DRVO-Provider': provider.name,
                'X-DRVO-Transport': isApi ? 'api' : 'warm-dom',
                'X-DRVO-Mode': selection.mode
              });
              writeSseChunk(res, {
                id: completionId,
                created,
                model: provider.name,
                delta: { role: 'assistant', content: '' }
              });
              streamedAnyChunk = true;
            }
            writeSseChunk(res, {
              id: completionId,
              created,
              model: provider.name,
              delta: { content: deltaText }
            });
          }
        : null;

      try {
        let rawResult;
        let sessionMode = 'stateless';

        if (isApi) {
          rawResult = await provider.run({
            messages: activeMessages,
            message: fullDomCompiled.prompt,
            image: degradedMode ? null : fullDomCompiled.image,
            model: selection.modelOverride,
            tools,
            toolChoice,
            responseFormat,
            temperature,
            maxTokens,
            stream: canStreamLive,
            onChunk,
            timeoutMs: remainingTimeoutMs,
            deadlineAt,
            maxModelRetries: Math.max(1, Math.min(2, maxAttempts - attempts.length))
          });
        } else {
          // Check if this warm tab already holds the active session conversation!
          const isContinuation = Boolean(sessionId && isSessionBoundToWarmTab(provider.name, sessionId));
          const compiled = isContinuation
            ? await compileMessagesForDom({
                messages: activeMessages,
                tools,
                toolChoice,
                responseFormat,
                incrementalOnly: true
              })
            : fullDomCompiled;

          rawResult = await provider.run({
            message: compiled.prompt,
            image: degradedMode ? null : compiled.image,
            submit: true,
            headless: env.playwrightHeadless,
            timeoutMs,
            sessionId,
            priority,
            onChunk
          });
          sessionMode = rawResult.sessionMode || (isContinuation ? 'stateful-continuation' : 'stateless');
        }

        const hasValidContent =
          (typeof rawResult?.reply === 'string' && rawResult.reply.trim().length > 0) ||
          (Array.isArray(rawResult?.toolCalls) && rawResult.toolCalls.length > 0);

        if (!hasValidContent) {
          throw new Error(rawResult?.warning || 'Provider returned an empty response.');
        }

        // Separate Transport Success vs Protocol Success vs Safety Refusal
        let assistantContent = rawResult.reply || null;
        let toolCalls = rawResult.toolCalls || undefined;
        let finishReason = rawResult.finishReason || (toolCalls ? 'tool_calls' : 'stop');
        let repaired = false;
        let protocolSuccess = true;
        let safetyRefusal = false;

        if (!isApi && (tools || responseFormat)) {
          const parsed = await parseAndRepairDomOutput({
            rawReply: rawResult.reply || '',
            tools,
            toolChoice,
            responseFormat
          });
          assistantContent = parsed.content;
          toolCalls = parsed.tool_calls;
          finishReason = parsed.finish_reason;
          repaired = parsed.repaired;
          protocolSuccess = parsed.protocolSuccess !== false;
          safetyRefusal = Boolean(parsed.safetyRefusal);
        } else if (isApi && !toolCalls?.length && isSafetyRefusal(assistantContent)) {
          // Respect model safety refusals cleanly without bypassing or retrying on other providers
          safetyRefusal = true;
          protocolSuccess = false;
        }

        // Only record provider success when transport succeeded (safety refusal does NOT penalize provider health)
        recordProviderSuccess(provider.name);
        recordProviderMetric({
          provider: provider.name,
          ok: true,
          durationMs: Date.now() - started,
          chars: (assistantContent || '').length
        });

        const resolvedModel = rawResult.model || provider.name;
        const protocolStatus = safetyRefusal
          ? 'safety_refusal'
          : protocolSuccess
            ? 'ok'
            : 'invalid_protocol';
        const totalAttemptsCount = attempts.length + 1;
        const fallbackReason =
          attempts.length > 0
            ? attempts
                .map((a) => `${a.provider}:${a.errorCategory || a.statusCode || 'err'}`)
                .join(',')
                .slice(0, 200)
            : '';

        if (stream) {
          if (!streamedAnyChunk) {
            initSseHeaders(res, {
              'X-DRVO-Provider': provider.name,
              'X-DRVO-Model': resolvedModel,
              'X-DRVO-Transport': rawResult.transport || provider.transport || 'dom',
              'X-DRVO-Mode': selection.mode,
              'X-DRVO-Router': selection.mode === 'direct' ? 'direct' : 'latency-aware',
              'X-DRVO-Session-Mode': sessionMode,
              'X-DRVO-Priority-Applied': `P${priority}`,
              'X-DRVO-Transport-Success': 'true',
              'X-DRVO-Protocol-Status': protocolStatus,
              'X-DRVO-Attempts': String(totalAttemptsCount),
              'X-DRVO-Retry-Budget': `${totalAttemptsCount}/${maxAttempts}`,
              'X-DRVO-Vision-Policy': requestRequirements.visionPolicy,
              ...(degradedMode ? { 'X-DRVO-Degraded': degradedMode } : {}),
              ...(rawResult.timing?.queueWaitMs != null
                ? { 'X-DRVO-Queue-Wait-Ms': String(rawResult.timing.queueWaitMs) }
                : {}),
              ...(fallbackReason ? { 'X-DRVO-Fallback-Reason': fallbackReason } : {}),
              'X-DRVO-Repaired': repaired ? 'true' : 'false'
            });
            writeSseChunk(res, {
              id: completionId,
              created,
              model: resolvedModel,
              delta: { role: 'assistant', content: '' }
            });
            if (toolCalls && toolCalls.length > 0) {
              writeSseChunk(res, {
                id: completionId,
                created,
                model: resolvedModel,
                delta: {
                  tool_calls: toolCalls.map((tc, idx) => ({ index: idx, ...tc }))
                }
              });
            } else if (assistantContent) {
              writeSseChunk(res, {
                id: completionId,
                created,
                model: resolvedModel,
                delta: { content: assistantContent }
              });
            }
          }
          writeSseChunk(res, {
            id: completionId,
            created,
            model: resolvedModel,
            delta: {},
            finishReason
          });
          res.write('data: [DONE]\n\n');
          return res.end();
        }

        // Standard JSON OpenAI chat.completion response
        res.setHeader('X-DRVO-Engine-Version', rawResult.engineVersion || 'v3');
        res.setHeader('X-DRVO-Priority-Applied', `P${priority}`);
        res.setHeader('X-DRVO-Provider', provider.name);
        res.setHeader('X-DRVO-Model', resolvedModel);
        res.setHeader('X-DRVO-Transport', rawResult.transport || provider.transport || 'dom');
        res.setHeader('X-DRVO-Mode', selection.mode);
        res.setHeader('X-DRVO-Router', selection.mode === 'direct' ? 'direct' : 'latency-aware');
        res.setHeader('X-DRVO-Session-Mode', sessionMode);
        res.setHeader('X-DRVO-Transport-Success', 'true');
        res.setHeader('X-DRVO-Protocol-Status', protocolStatus);
        res.setHeader('X-DRVO-Attempts', String(totalAttemptsCount));
        res.setHeader('X-DRVO-Retry-Budget', `${totalAttemptsCount}/${maxAttempts}`);
        res.setHeader('X-DRVO-Vision-Policy', requestRequirements.visionPolicy);
        if (degradedMode) res.setHeader('X-DRVO-Degraded', degradedMode);
        if (fallbackReason) res.setHeader('X-DRVO-Fallback-Reason', fallbackReason);
        if (rawResult.timing?.queueWaitMs != null) {
          res.setHeader('X-DRVO-Queue-Wait-Ms', String(rawResult.timing.queueWaitMs));
        }
        if (rawResult.timing?.initMs != null) {
          res.setHeader('X-DRVO-Init-Ms', String(rawResult.timing.initMs));
        }
        if (rawResult.timing?.ttftMs != null) {
          res.setHeader('X-DRVO-TTFT-Ms', String(rawResult.timing.ttftMs));
        }
        if (repaired) res.setHeader('X-DRVO-Repaired', 'true');

        const promptTokens = rawResult.usage?.prompt_tokens ?? approxTokens(fullDomCompiled.prompt);
        const completionTokens =
          rawResult.usage?.completion_tokens ??
          approxTokens(assistantContent || JSON.stringify(toolCalls || ''));

        const messagePayload = {
          role: 'assistant',
          content: assistantContent
        };
        if (toolCalls && toolCalls.length > 0) {
          messagePayload.tool_calls = toolCalls;
        }

        return res.json({
          id: completionId,
          object: 'chat.completion',
          created,
          model: resolvedModel,
          choices: [
            {
              index: 0,
              message: messagePayload,
              finish_reason: finishReason
            }
          ],
          usage: {
            prompt_tokens: promptTokens,
            completion_tokens: completionTokens,
            total_tokens: promptTokens + completionTokens
          },
          drvo: {
            engineVersion: rawResult.engineVersion || 'v3',
            provider: provider.name,
            transport: rawResult.transport || provider.transport || 'dom',
            mode: selection.mode,
            sessionMode,
            transportSuccess: true,
            protocolSuccess,
            safetyRefusal,
            repaired,
            durationMs: Date.now() - started,
            timing: rawResult.timing || null,
            signatureTrace: rawResult.signatureTrace || null,
            requirements: requestRequirements,
            skippedIncompatible,
            routing: routingDecisions,
            attempts: [...attempts, { provider: provider.name, ok: true, protocolStatus }]
          }
        });
      } catch (err) {
        const errorCategory = classifyError(err, err.statusCode);
        recordProviderFailure(provider.name, err);
        recordProviderMetric({
          provider: provider.name,
          ok: false,
          durationMs: Date.now() - started,
          error: err.message
        });
        attempts.push({
          provider: provider.name,
          ok: false,
          statusCode: err.statusCode || 500,
          errorCategory,
          retryAfterSec: err.retryAfterMs ? Math.ceil(err.retryAfterMs / 1000) : null,
          durationMs: Date.now() - started,
          error: err.message
        });

        // If we already began writing SSE headers/chunks, terminate stream cleanly
        if (streamedAnyChunk) {
          writeSseChunk(res, {
            id: completionId,
            created,
            model: provider.name,
            delta: {},
            finishReason: 'stop'
          });
          res.write('data: [DONE]\n\n');
          return res.end();
        }
      }

      // If we exhausted all vision candidates on a non-direct VISION_OPTIONAL request,
      // gracefully degrade to text-only within the remaining retry budget & deadline.
      // NEVER degrade VISION_REQUIRED requests — preserve visual correctness!
      if (
        idx === runQueue.length - 1 &&
        !didDegradeToText &&
        hasImage &&
        requestRequirements.visionPolicy === 'optional' &&
        selection.mode !== 'direct' &&
        attempts.length < maxAttempts &&
        Date.now() < deadlineAt - 2000
      ) {
        didDegradeToText = true;
        activeMessages = stripImagesFromMessages(messages);
        degradedMode = 'vision-to-text';
        const textSelection = resolveTargetSelection(body.model, activeMessages, false);
        const textReqs = inspectRequestRequirements({
          messages: activeMessages,
          tools,
          toolChoice,
          responseFormat,
          stream,
          hasImage: false,
          visionPolicy: 'none',
          allowPaid
        });
        const { compatible: textCompat } = filterCompatibleProviders(textSelection.candidates, textReqs, {
          isDirect: false
        });
        const extraProviders = textCompat.filter(
          (p) => !triedNames.has(p.name) && canAttemptProvider(p.name).allowed
        );
        const retryTextApi = textCompat.filter(
          (p) => p.transport === 'api' && p.name !== 'gemini' && !extraProviders.includes(p)
        );
        runQueue.push(...extraProviders, ...retryTextApi);
      }
    }

    const anyRateLimited = attempts.some((a) => a.errorCategory === 'rate_limit' || a.statusCode === 429);
    const minRetryAfterSec = attempts
      .map((a) => a.retryAfterSec)
      .filter((n) => typeof n === 'number' && n > 0)
      .sort((a, b) => a - b)[0] || (anyRateLimited ? 60 : null);
    const visionRequired = requestRequirements.visionPolicy === 'required';
    const waitingState = visionRequired
      ? 'WAITING_VISION'
      : anyRateLimited
        ? 'WAITING_QUOTA'
        : 'WAITING_PROVIDER';
    const errorCode = visionRequired
      ? 'vision_quota_exhausted'
      : anyRateLimited
        ? 'quota_exhausted'
        : 'all_providers_failed';

    if (minRetryAfterSec) {
      res.setHeader('Retry-After', String(minRetryAfterSec));
    }
    res.setHeader('X-DRVO-Retry-Budget', `${attempts.length}/${maxAttempts}`);
    res.setHeader('X-DRVO-Waiting-State', waitingState);

    return res.status(anyRateLimited && !visionRequired ? 429 : 503).json({
      error: {
        message: visionRequired
          ? 'All compatible vision providers failed or hit quota limits for this VISION_REQUIRED request.'
          : 'All candidate AI providers failed to complete this request.',
        type: 'server_error',
        code: errorCode,
        waitingState,
        retryAfterSec: minRetryAfterSec,
        retryBudget: { used: attempts.length, max: maxAttempts },
        requirements: requestRequirements,
        skippedIncompatible,
        attempts
      }
    });
  } catch (error) {
    return next(error);
  }
});

export default router;
