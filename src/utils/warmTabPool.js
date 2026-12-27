import { env } from '../config/env.js';
import { ConcurrencyQueue } from './queue.js';
import {
  getRealChromeContext,
  isRealChromeConfigured,
  isTakeoverActive
} from './realChromePool.js';

/**
 * Tier 2 Warm-Tab Engine (TabManager State Machine).
 *
 * Keeps persistent, pre-loaded, authenticated tabs inside the dedicated Real Chrome
 * instance so prompts avoid cold-boot and page.goto() overhead:
 * - SPA "New Chat" reset (< 200ms) between stateless turns
 * - Stateful Conversation Binding via X-Session-Id (zero repeated history overhead for Instinct!)
 * - Per-provider Mutex Queue (parallel across providers, serialized per provider tab)
 * - Automatic Tab Recycling after N turns or M minutes (prevents Chrome memory leaks 24/7)
 * - Live DOM delta streaming via MutationObserver-assisted polling for SSE stream:true
 */
const slots = new Map();
const providerConfigs = new Map();

/**
 * V3 Critical-Section Focus Lock:
 * Serializes ONLY the ~300-500ms browser focus + prompt input + Send click phase across tabs
 * in the same Real Chrome window (preventing focus-stealing collisions during concurrent requests!),
 * while allowing all tabs to generate & stream replies in 100% true parallel!
 */
const inputSubmitLock = new ConcurrencyQueue(1);

function getOrCreateSlot(name) {
  let slot = slots.get(name);
  if (!slot) {
    slot = {
      name,
      status: 'OFFLINE', // OFFLINE | BOOTING | IDLE_WARM | BUSY | STREAMING | NEEDS_AUTH | COOLDOWN | RECYCLING
      page: null,
      queue: new ConcurrencyQueue(1),
      createdAt: null,
      lastUsedAt: null,
      turns: 0,
      isFreshReady: false,
      boundSessionId: null,
      lastError: null,
      cooldownUntil: null
    };
    slots.set(name, slot);
  }
  return slot;
}

export function registerWarmProviderConfig(config) {
  providerConfigs.set(config.name, config);
  getOrCreateSlot(config.name);
}

export function getWarmProviderConfig(name) {
  return providerConfigs.get(name) || null;
}

export function getAllWarmProviderConfigs() {
  return [...providerConfigs.values()];
}

export function isWarmProviderEnabled(name) {
  return isRealChromeConfigured() && env.warmTabProviders.includes(name) && providerConfigs.has(name);
}

export function isSessionBoundToWarmTab(providerName, sessionId) {
  if (!sessionId) return false;
  const slot = slots.get(providerName);
  if (!slot || !slot.page || slot.page.isClosed()) return false;
  return slot.boundSessionId === sessionId && slot.turns > 0 && slot.status !== 'NEEDS_AUTH';
}

async function findFirst(page, selectorList = [], { timeoutMs = 8000, state = 'visible' } = {}) {
  if (!selectorList || selectorList.length === 0) return null;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const selector of selectorList) {
      try {
        const locator = page.locator(selector).first();
        const ok =
          state === 'visible'
            ? await locator.isVisible().catch(() => false)
            : (await locator.count().catch(() => 0)) > 0;
        if (ok) return { selector, locator };
      } catch {
        // invalid selector or transient DOM error
      }
    }
    await page.waitForTimeout(200);
  }
  return null;
}

async function anyVisible(page, selectorList = []) {
  for (const selector of selectorList || []) {
    try {
      if (await page.locator(selector).last().isVisible().catch(() => false)) return true;
    } catch {
      // ignore
    }
  }
  return false;
}

async function detectChallengeOrAuth(page, config) {
  const url = page.url();
  const title = await page.title().catch(() => '');

  if (/just a moment|attention required|verify you are human|security check/i.test(title)) {
    return { type: 'CHALLENGE', reason: `Bot verification page ("${title}")` };
  }

  for (const sel of config.selectors.challenge || []) {
    if (await page.locator(sel).first().isVisible().catch(() => false)) {
      return { type: 'CHALLENGE', reason: `Challenge element matched (${sel})` };
    }
  }

  if (config.loginUrlPattern && config.loginUrlPattern.test(url)) {
    return { type: 'NEEDS_AUTH', reason: `Redirected to login URL (${url})` };
  }

  for (const sel of config.selectors.loginWall || []) {
    if (await page.locator(sel).first().isVisible().catch(() => false)) {
      // Only treat as login wall if the main prompt box is NOT visible
      const hasPrompt = await anyVisible(page, config.selectors.promptInput);
      if (!hasPrompt) {
        return { type: 'NEEDS_AUTH', reason: `Login wall visible (${sel})` };
      }
    }
  }

  return null;
}

async function readRepliesSnapshot(page, config) {
  return page
    .evaluate(
      ({ replySelectors, thinkingSelectors }) => {
        let nodes = [];
        let matchedSelector = null;
        for (const sel of replySelectors) {
          const found = [...document.querySelectorAll(sel)];
          if (found.length > 0) {
            nodes = found;
            matchedSelector = sel;
            break;
          }
        }
        const last = nodes[nodes.length - 1];
        if (!last) return { count: 0, text: '', selector: matchedSelector };

        const clone = last.cloneNode(true);
        for (const sel of thinkingSelectors || []) {
          clone.querySelectorAll(sel).forEach((n) => n.remove());
        }
        const text = (clone.innerText || clone.textContent || '').trim();
        return { count: nodes.length, text, selector: matchedSelector };
      },
      {
        replySelectors: config.selectors.assistantMessage || [],
        thinkingSelectors: config.selectors.thinkingBlock || []
      }
    )
    .catch(() => ({ count: 0, text: '', selector: null }));
}

async function dismissOptionalOverlays(page, config, steps = null) {
  if (!config.selectors.optionalDismiss?.length) return;
  for (let pass = 0; pass < 2; pass += 1) {
    const dismiss = await findFirst(page, config.selectors.optionalDismiss, { timeoutMs: 700 });
    if (!dismiss) break;
    await dismiss.locator.click({ timeout: 2500 }).catch(() => {});
    if (steps) steps.push({ action: 'dismiss_overlay', selector: dismiss.selector });
    await page.waitForTimeout(220);
  }
}

async function ensureWarmTab(slot, config, { forceReload = false } = {}) {
  const context = await getRealChromeContext();

  // Reuse an already-open tab matching the provider origin if slot lost track after restart
  if (!slot.page || slot.page.isClosed()) {
    const targetOrigin = new URL(config.url).origin;
    const existing = context.pages().find((p) => {
      try {
        return !p.isClosed() && new URL(p.url()).origin === targetOrigin;
      } catch {
        return false;
      }
    });

    if (existing) {
      slot.page = existing;
      slot.createdAt = slot.createdAt || Date.now();
    } else {
      slot.status = 'BOOTING';
      const page = await context.newPage();
      await page.goto(config.url, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForTimeout(900);
      slot.page = page;
      slot.createdAt = Date.now();
      slot.turns = 0;
      slot.isFreshReady = true;
      slot.boundSessionId = null;
    }
  } else if (forceReload) {
    slot.status = 'BOOTING';
    await slot.page.goto(config.url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await slot.page.waitForTimeout(800);
    slot.isFreshReady = true;
    slot.boundSessionId = null;
  }

  const page = slot.page;

  // Dismiss optional popups/modals (English + Arabic)
  await dismissOptionalOverlays(page, config);

  const gate = await detectChallengeOrAuth(page, config);
  if (gate) {
    slot.status = 'NEEDS_AUTH';
    slot.lastError = gate.reason;
    const err = new Error(
      `${config.label} requires human login or verification (${gate.reason}). Open Auth Console -> "المتصفح معاك" to sign in once.`
    );
    err.statusCode = gate.type === 'NEEDS_AUTH' ? 401 : 503;
    throw err;
  }

  const promptMatch = await findFirst(page, config.selectors.promptInput, { timeoutMs: 15000 });
  if (!promptMatch) {
    slot.status = 'NEEDS_AUTH';
    slot.lastError = 'Prompt input box not visible (may need login).';
    const err = new Error(
      `Could not find ${config.label} prompt box. Open Auth Console to verify the tab is signed in.`
    );
    err.statusCode = 502;
    throw err;
  }

  slot.status = 'IDLE_WARM';
  slot.lastError = null;
  return { page, promptMatch };
}

async function resetTabToNewChat(slot, config, steps = []) {
  const page = slot.page;
  if (!page || page.isClosed()) return;

  // Fast SPA reset via New Chat button (< 200ms!)
  if (config.selectors.newChatButton?.length) {
    const btn = await findFirst(page, config.selectors.newChatButton, { timeoutMs: 1400 });
    if (btn) {
      await btn.locator.click({ timeout: 3000 }).catch(() => {});
      await page.waitForTimeout(250);
      steps.push({ action: 'spa_new_chat', selector: btn.selector });
      slot.boundSessionId = null;
      slot.isFreshReady = true;
      return;
    }
  }

  // Fallback lightweight navigation to base chat URL
  await page.goto(config.url, { waitUntil: 'domcontentloaded', timeout: 25000 });
  await page.waitForTimeout(550);
  steps.push({ action: 'navigate_reset', target: config.url });
  slot.boundSessionId = null;
  slot.isFreshReady = true;
}

export async function recycleWarmTab(providerName) {
  const config = providerConfigs.get(providerName);
  if (!config) return { ok: false, error: `Unknown warm provider "${providerName}"` };
  const slot = getOrCreateSlot(providerName);

  return slot.queue.run(async () => {
    slot.status = 'RECYCLING';
    if (slot.page && !slot.page.isClosed()) {
      await slot.page.close().catch(() => {});
    }
    slot.page = null;
    slot.createdAt = null;
    slot.turns = 0;
    slot.boundSessionId = null;
    slot.lastError = null;

    if (!isTakeoverActive() && isRealChromeConfigured()) {
      try {
        await ensureWarmTab(slot, config);
      } catch (err) {
        return { ok: false, provider: providerName, status: slot.status, error: err.message };
      }
    } else {
      slot.status = 'OFFLINE';
    }
    return { ok: true, provider: providerName, status: slot.status };
  });
}

export async function warmupProviderTab(providerName) {
  const config = providerConfigs.get(providerName);
  if (!config) {
    const err = new Error(`Unknown warm provider "${providerName}"`);
    err.statusCode = 404;
    throw err;
  }
  const slot = getOrCreateSlot(providerName);
  return slot.queue.run(async () => {
    await ensureWarmTab(slot, config);
    return getWarmTabSummary(slot);
  });
}

export async function probeAllWarmTabsAfterTakeover() {
  const results = [];
  for (const [name, config] of providerConfigs.entries()) {
    const slot = slots.get(name);
    if (!slot || !slot.page || slot.page.isClosed()) continue;
    try {
      const gate = await detectChallengeOrAuth(slot.page, config);
      const hasPrompt = !gate && (await anyVisible(slot.page, config.selectors.promptInput));
      if (hasPrompt) {
        slot.status = 'IDLE_WARM';
        slot.lastError = null;
        slot.cooldownUntil = null;
      } else if (gate) {
        slot.status = 'NEEDS_AUTH';
        slot.lastError = gate.reason;
      }
      results.push(getWarmTabSummary(slot));
    } catch (err) {
      results.push({ name, status: slot.status, error: err.message });
    }
  }
  return results;
}

function getWarmTabSummary(slot) {
  const now = Date.now();
  return {
    name: slot.name,
    enabled: env.warmTabProviders.includes(slot.name),
    status: slot.status,
    tabOpen: Boolean(slot.page && !slot.page.isClosed()),
    url: slot.page && !slot.page.isClosed() ? slot.page.url() : null,
    turns: slot.turns,
    maxTurns: env.warmTabMaxTurns,
    isFreshReady: Boolean(slot.isFreshReady),
    ageMinutes: slot.createdAt ? Math.round((now - slot.createdAt) / 60000) : 0,
    maxAgeMinutes: env.warmTabMaxAgeMinutes,
    boundSessionId: slot.boundSessionId,
    queue: slot.queue.stats(),
    lastError: slot.lastError,
    lastUsedAt: slot.lastUsedAt ? new Date(slot.lastUsedAt).toISOString() : null
  };
}

export function getAllWarmTabStatuses() {
  return [...slots.values()].map(getWarmTabSummary);
}

/**
 * Executes a prompt inside a persistent Warm Tab on Real Chrome with:
 * - Zero page.goto() overhead when warm
 * - Stateful conversation continuation when X-Session-Id matches
 * - Live token delta streaming via `onChunk(delta)` for SSE
 * - Auto-recycling when turns or age limits are reached
 */
export async function runWarmTabPrompt(
  providerName,
  {
    message = '',
    image = null,
    submit = true,
    timeoutMs = env.defaultTimeoutMs,
    sessionId = null,
    priority = 2,
    onChunk = null
  }
) {
  const config = providerConfigs.get(providerName);
  if (!config) {
    const err = new Error(`Warm provider "${providerName}" is not registered.`);
    err.statusCode = 404;
    throw err;
  }

  if (image && !config.supportsImages) {
    const err = new Error(`Provider "${providerName}" does not support image uploads.`);
    err.statusCode = 400;
    throw err;
  }

  if (isTakeoverActive()) {
    const err = new Error(
      `Real Chrome is currently in Human Takeover mode ("المتصفح معاك"). Finish takeover to resume "${providerName}".`
    );
    err.statusCode = 503;
    throw err;
  }

  const slot = getOrCreateSlot(providerName);
  const enqueuedAt = Date.now();

  return slot.queue.run(async () => {
    const queueWaitMs = Date.now() - enqueuedAt;
    const execStartedAt = Date.now();

    if (isTakeoverActive()) {
      const err = new Error('Real Chrome entered Human Takeover mode.');
      err.statusCode = 503;
      throw err;
    }

    const steps = [];
    const { page } = await ensureWarmTab(slot, config);
    slot.status = 'BUSY';

    try {
      // V3 Critical-Section Focus Lock: acquire briefly ONLY for bringToFront + type + click Send (~300-500ms)
      // so concurrent requests across multiple tabs NEVER steal focus or drop keystrokes!
      let beforeSnap;
      let initMs;
      let submittedAt;

      const submitPhaseResult = await inputSubmitLock.run(async () => {
        await page.bringToFront().catch(() => {});

        // Decide whether to continue existing conversation or SPA-reset to a New Chat.
        const isContinuation = Boolean(sessionId && slot.boundSessionId === sessionId && slot.turns > 0);
        if (!isContinuation && !slot.isFreshReady) {
          const initialSnap = await readRepliesSnapshot(page, config);
          if (slot.turns > 0 || (initialSnap && initialSnap.count > 0)) {
            await resetTabToNewChat(slot, config, steps);
          }
        }

        // Always clear any newly appeared overlay/cookie modal before typing
        await dismissOptionalOverlays(page, config, steps);

        const promptMatch = await findFirst(page, config.selectors.promptInput, { timeoutMs: 10000 });
        if (!promptMatch) {
          await ensureWarmTab(slot, config, { forceReload: true });
        }
        const activeInput =
          promptMatch || (await findFirst(page, config.selectors.promptInput, { timeoutMs: 10000 }));
        if (!activeInput) {
          slot.status = 'NEEDS_AUTH';
          const err = new Error(`Prompt box unavailable on ${config.label} warm tab.`);
          err.statusCode = 502;
          throw err;
        }

        // Snapshot existing replies before sending (critical for multi-turn tabs!)
        beforeSnap = await readRepliesSnapshot(page, config);
        initMs = Date.now() - execStartedAt;

        // Optional image upload
        if (image) {
          const fileMatch = await findFirst(page, config.selectors.fileInput, {
            timeoutMs: 8000,
            state: 'attached'
          });
          if (!fileMatch) {
            const err = new Error(`Could not find file upload input on ${config.label}.`);
            err.statusCode = 502;
            throw err;
          }
          await fileMatch.locator.setInputFiles(image);
          steps.push({ action: 'upload_image', selector: fileMatch.selector });
          await page.waitForTimeout(2000);
        }

        // Type or fill prompt (V3 resilient focus prevents 30s overlay click hangs!)
        if (message && message.trim().length > 0) {
          await activeInput.locator.click({ timeout: 5000 }).catch(async () => {
            await dismissOptionalOverlays(page, config, steps);
            await activeInput.locator.click({ force: true, timeout: 4000 }).catch(async () => {
              await activeInput.locator.focus({ timeout: 3000 });
            });
          });

          const isEditable = await activeInput.locator
            .evaluate((el) => {
              const tag = el.tagName.toLowerCase();
              return tag !== 'textarea' && tag !== 'input';
            })
            .catch(() => false);

          if (isEditable) {
            await page.keyboard.press('Control+A').catch(() => {});
            await page.keyboard.insertText(message);
          } else {
            await activeInput.locator.fill(message);
          }
          steps.push({ action: 'type', selector: activeInput.selector, chars: message.length });
        }

        if (!submit) {
          return { earlyReturn: true, isContinuation };
        }

        // Click Send button (or press Enter fallback)
        const sendMatch = await findFirst(page, config.selectors.sendButton, { timeoutMs: 5000 });
        if (sendMatch) {
          const enableDeadline = Date.now() + 10000;
          while (Date.now() < enableDeadline) {
            const disabled = await sendMatch.locator
              .evaluate(
                (el) =>
                  el.disabled ||
                  el.getAttribute('aria-disabled') === 'true' ||
                  el.className?.includes('disabled')
              )
              .catch(() => false);
            if (!disabled) break;
            await page.waitForTimeout(120);
          }
          await sendMatch.locator.click({ timeout: 5000 }).catch(() => sendMatch.locator.click({ force: true }));
          steps.push({ action: 'click_send', selector: sendMatch.selector });
        } else {
          await page.keyboard.press('Enter');
          steps.push({ action: 'press_enter' });
        }

        submittedAt = Date.now();
        return { earlyReturn: false, isContinuation };
      }, { priority });

      const { isContinuation } = submitPhaseResult;
      if (submitPhaseResult.earlyReturn) {
        slot.status = 'IDLE_WARM';
        return {
          ok: true,
          provider: providerName,
          transport: 'warm-dom',
          timing: { queueWaitMs, initMs, ttftMs: null },
          submitted: false,
          steps,
          reply: null
        };
      }

      // V3 Event-Driven Wakeup Bridge: bind once per page so MutationObserver wakes us immediately
      let notifyWake = null;
      if (!page.__drvoBindingReady) {
        try {
          await page.exposeBinding('__drvoNotifyMut', () => {
            if (typeof page.__drvoOnMut === 'function') page.__drvoOnMut();
          });
          page.__drvoBindingReady = true;
        } catch {
          page.__drvoBindingReady = true;
        }
      }
      page.__drvoOnMut = () => {
        if (notifyWake) {
          const fn = notifyWake;
          notifyWake = null;
          fn();
        }
      };

      const waitForDomEventOrTick = (maxMs) =>
        new Promise((resolve) => {
          const t = setTimeout(() => {
            if (notifyWake === done) notifyWake = null;
            resolve();
          }, maxMs);
          const done = () => {
            clearTimeout(t);
            resolve();
          };
          notifyWake = done;
        });

      // Inject event-driven throttled MutationObserver (pushes wakeups max every 60ms)
      await page
        .evaluate(() => {
          if (window.__drvoObserver) {
            try {
              window.__drvoObserver.disconnect();
            } catch {}
          }
          window.__drvoLastMut = Date.now();
          let lastPush = 0;
          window.__drvoObserver = new MutationObserver(() => {
            const now = Date.now();
            window.__drvoLastMut = now;
            if (now - lastPush >= 60 && typeof window.__drvoNotifyMut === 'function') {
              lastPush = now;
              window.__drvoNotifyMut();
            }
          });
          window.__drvoObserver.observe(document.body, {
            childList: true,
            subtree: true,
            characterData: true
          });
        })
        .catch(() => {});

      slot.status = 'STREAMING';
      slot.isFreshReady = false;
      const deadline = Date.now() + timeoutMs;
      let streamedText = '';
      let lastText = '';
      let stableTicks = 0;
      let ttftMs = null;

      await waitForDomEventOrTick(250);

      while (Date.now() < deadline) {
        const gate = await detectChallengeOrAuth(page, config);
        if (gate) {
          slot.status = 'NEEDS_AUTH';
          slot.lastError = gate.reason;
          const err = new Error(`${config.label} triggered ${gate.type}: ${gate.reason}`);
          err.statusCode = gate.type === 'NEEDS_AUTH' ? 401 : 503;
          throw err;
        }

        const snap = await readRepliesSnapshot(page, config);
        const isNewReply =
          snap.count > beforeSnap.count ||
          (snap.count > 0 && snap.text.length > 0 && snap.text !== beforeSnap.text);

        if (isNewReply && snap.text.length > 0) {
          // Skip transient "Thinking..." / "يفكر..." placeholders before actual answer starts
          const isPlaceholderOnly =
            (config.placeholderPattern && config.placeholderPattern.test(snap.text)) ||
            /^(يفكر|جاري التفكير|thinking\.{0,3}|searching\.{0,3})[\s\d:مصباحًAMPM.-]*$/i.test(snap.text);
          if (isPlaceholderOnly) {
            await waitForDomEventOrTick(180);
            continue;
          }

          if (ttftMs === null) {
            ttftMs = Date.now() - submittedAt;
          }

          // Check rate limit text inside reply if configured
          if (config.rateLimitPattern && config.rateLimitPattern.test(snap.text)) {
            slot.status = 'COOLDOWN';
            slot.cooldownUntil = Date.now() + 60000;
            const err = new Error(`${config.label} hit rate/quota limit: ${snap.text.slice(0, 120)}`);
            err.statusCode = 429;
            throw err;
          }

          // Emit real-time incremental delta for SSE clients!
          if (typeof onChunk === 'function' && snap.text.length > streamedText.length) {
            const delta = snap.text.startsWith(streamedText)
              ? snap.text.slice(streamedText.length)
              : snap.text;
            if (delta) {
              streamedText = snap.text;
              onChunk(delta);
            }
          }

          if (snap.text === lastText) {
            stableTicks += 1;
          } else {
            lastText = snap.text;
            stableTicks = 0;
          }

          const isStopVisible = await anyVisible(page, config.selectors.stopButton);
          const hasCompleteBar = config.selectors.completionIndicator?.length
            ? await anyVisible(page, config.selectors.completionIndicator)
            : false;
          const quietMs = await page
            .evaluate(() => Date.now() - (window.__drvoLastMut || 0))
            .catch(() => 0);

          if (!isStopVisible && ((hasCompleteBar && stableTicks >= 2) || (stableTicks >= 3 && quietMs >= 450))) {
            slot.turns += 1;
            slot.lastUsedAt = Date.now();
            slot.boundSessionId = sessionId || null;
            slot.status = 'IDLE_WARM';

            // Schedule background tab recycle or V3 Zero-Wait Post-Turn SPA Reset for stateless turns!
            const ageMin = slot.createdAt ? (Date.now() - slot.createdAt) / 60000 : 0;
            if (!sessionId) {
              if (slot.turns >= env.warmTabMaxTurns || ageMin >= env.warmTabMaxAgeMinutes) {
                setTimeout(() => {
                  recycleWarmTab(providerName).catch(() => {});
                }, 150);
              } else {
                // Background pre-reset to New Chat while user reads response -> 0ms wait on next request!
                setTimeout(() => {
                  if (slot.status === 'IDLE_WARM' && !slot.boundSessionId && !isTakeoverActive()) {
                    slot.queue
                      .run(
                        async () => {
                          if (slot.status === 'IDLE_WARM' && !slot.isFreshReady && !isTakeoverActive()) {
                            await inputSubmitLock.run(
                              async () => {
                                await resetTabToNewChat(slot, config).catch(() => {});
                              },
                              { priority: 4 }
                            );
                          }
                        },
                        { priority: 4 }
                      )
                      .catch(() => {});
                  }
                }, 120);
              }
            }

            steps.push({ action: 'read_reply', selector: snap.selector, turns: slot.turns });
            return {
              ok: true,
              provider: providerName,
              transport: 'warm-dom',
              engineVersion: 'v3',
              timing: { queueWaitMs, initMs, ttftMs: ttftMs ?? Date.now() - submittedAt },
              sessionMode: isContinuation ? 'stateful-continuation' : sessionId ? 'stateful-new' : 'stateless-warm',
              submitted: true,
              steps,
              reply: snap.text
            };
          }
        }

        await waitForDomEventOrTick(140);
      }

      // Timeout fallback: return latest text if we already streamed partial content
      slot.status = 'IDLE_WARM';
      slot.turns += 1;
      slot.lastUsedAt = Date.now();
      slot.boundSessionId = sessionId || null;

      if (lastText.length > 0) {
        return {
          ok: true,
          provider: providerName,
          transport: 'warm-dom',
          engineVersion: 'v3',
          timing: { queueWaitMs, initMs, ttftMs },
          sessionMode: isContinuation ? 'stateful-continuation' : 'stateless-warm',
          submitted: true,
          steps,
          reply: lastText,
          warning: 'Returned latest streamed reply after reaching timeoutMs.'
        };
      }

      return {
        ok: true,
        provider: providerName,
        transport: 'warm-dom',
        engineVersion: 'v3',
        timing: { queueWaitMs, initMs, ttftMs },
        submitted: true,
        steps,
        reply: null,
        warning: 'Message submitted on warm tab, but timed out waiting for reply.'
      };
    } catch (err) {
      if (slot.status === 'BUSY' || slot.status === 'STREAMING') {
        slot.status = 'IDLE_WARM';
      }
      slot.lastError = err.message;
      throw err;
    }
  }, { priority });
}
