import fs from 'node:fs';
import path from 'node:path';
import { env } from '../../config/env.js';
import { getSharedBrowser } from '../../utils/browserPool.js';
import { globalBrowserQueue } from '../../utils/browserQueue.js';
import { QWEN_URL, SELECTORS } from './selectors.js';

export const qwenQueue = globalBrowserQueue;

export function getQwenSessionState() {
  if (env.qwenSessionBase64) {
    try {
      return JSON.parse(Buffer.from(env.qwenSessionBase64, 'base64').toString('utf8'));
    } catch {
      return null;
    }
  }
  const sessionFile = path.resolve(process.cwd(), env.qwenSessionPath);
  return fs.existsSync(sessionFile) ? sessionFile : null;
}

export function isQwenSessionConfigured() {
  return Boolean(getQwenSessionState());
}

async function findFirst(page, selectorList, { timeoutMs = 10000, state = 'visible' } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const selector of selectorList) {
      const locator = page.locator(selector).first();
      const ok =
        state === 'visible'
          ? await locator.isVisible().catch(() => false)
          : (await locator.count().catch(() => 0)) > 0;
      if (ok) return { selector, locator };
    }
    await page.waitForTimeout(250);
  }
  return null;
}

async function hasBotChallenge(page) {
  const title = await page.title().catch(() => '');
  if (/just a moment|attention required|verify you are human/i.test(title)) return true;
  for (const selector of SELECTORS.challenge) {
    if (await page.locator(selector).first().isVisible().catch(() => false)) return true;
  }
  return false;
}

function challengeError(where) {
  const err = new Error(`Qwen presented a human verification / CAPTCHA challenge ${where}. Automation stopped.`);
  err.statusCode = 503;
  return err;
}

/** Reads the newest reply text with thinking/reasoning blocks stripped out. */
async function readLastReply(page) {
  return page
    .evaluate(
      ({ replySelectors, thinkingSelectors }) => {
        let nodes = [];
        for (const sel of replySelectors) {
          nodes = [...document.querySelectorAll(sel)];
          if (nodes.length) break;
        }
        const last = nodes[nodes.length - 1];
        if (!last) return '';
        const clone = last.cloneNode(true);
        for (const sel of thinkingSelectors) {
          clone.querySelectorAll(sel).forEach((n) => n.remove());
        }
        // innerText on a detached node ignores layout; use textContent with block breaks
        return (clone.innerText || clone.textContent || '').trim();
      },
      { replySelectors: SELECTORS.assistantMessage, thinkingSelectors: SELECTORS.thinkingBlock }
    )
    .catch(() => '');
}

async function anyVisible(page, selectorList) {
  for (const selector of selectorList) {
    if (await page.locator(selector).last().isVisible().catch(() => false)) return true;
  }
  return false;
}

async function executeQwenFlow({
  message = '',
  image = null,
  submit = true,
  headless = env.playwrightHeadless,
  timeoutMs = env.defaultTimeoutMs
}) {
  const steps = [];
  const storageState = getQwenSessionState();

  if (!storageState) {
    const err = new Error(
      `Qwen session not found at "${env.qwenSessionPath}". Sign in once and save it (node scripts/qwen-login.js or scripts/import-cookies.js qwen <cookies.json>).`
    );
    err.statusCode = 401;
    throw err;
  }

  const browser = await getSharedBrowser(headless);
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, storageState });

  try {
    const page = await context.newPage();
    await page.goto(QWEN_URL, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    steps.push({ action: 'navigate', target: QWEN_URL });
    await page.waitForTimeout(1500);

    if (await hasBotChallenge(page)) throw challengeError('on page load');

    const inputMatch = await findFirst(page, SELECTORS.promptInput, { timeoutMs: 25000 });
    if (!inputMatch) {
      if (/login|signin|auth/i.test(page.url())) {
        const err = new Error('Qwen session expired (redirected to login). Refresh data/qwen-session.json.');
        err.statusCode = 401;
        throw err;
      }
      const err = new Error('Could not find the Qwen prompt box on the page.');
      err.statusCode = 502;
      throw err;
    }

    if (image) {
      const fileMatch = await findFirst(page, SELECTORS.fileInput, { timeoutMs: 10000, state: 'attached' });
      if (!fileMatch) {
        const err = new Error('Could not find the Qwen file input on the page.');
        err.statusCode = 502;
        throw err;
      }
      await fileMatch.locator.setInputFiles(image);
      steps.push({ action: 'upload_image', selector: fileMatch.selector });
      await page.waitForTimeout(3000);
    }

    if (message && message.trim().length > 0) {
      await inputMatch.locator.click();
      const isEditable = await inputMatch.locator
        .evaluate((el) => el.getAttribute('contenteditable') !== null)
        .catch(() => false);
      if (isEditable) {
        await page.keyboard.insertText(message);
      } else {
        await inputMatch.locator.fill(message);
      }
      steps.push({ action: 'type', selector: inputMatch.selector, value: message });
    }

    if (!submit) {
      return { ok: true, provider: 'qwen', submitted: false, steps, reply: null };
    }

    // Click Send when it becomes enabled; fall back to Enter.
    const sendMatch = await findFirst(page, SELECTORS.sendButton, { timeoutMs: 10000 });
    if (sendMatch) {
      const enableDeadline = Date.now() + 20000;
      while (Date.now() < enableDeadline) {
        if (await sendMatch.locator.isEnabled().catch(() => false)) break;
        await page.waitForTimeout(300);
      }
      await sendMatch.locator.click();
      steps.push({ action: 'click', selector: sendMatch.selector });
    } else {
      await page.keyboard.press('Enter');
      steps.push({ action: 'press', key: 'Enter' });
    }

    // Wait for the reply to start, stream, and finish.
    const deadline = Date.now() + timeoutMs;
    let lastText = '';
    let stableTicks = 0;
    await page.waitForTimeout(1000);

    while (Date.now() < deadline) {
      if (await hasBotChallenge(page)) throw challengeError('while generating');

      const text = await readLastReply(page);
      if (text.length > 0) {
        if (text === lastText) stableTicks += 1;
        else {
          lastText = text;
          stableTicks = 0;
        }
        const streaming = await anyVisible(page, SELECTORS.stopButton);
        const completeBar = await anyVisible(page, SELECTORS.completionIndicator);
        if (!streaming && stableTicks >= 2 && (completeBar || stableTicks >= 6)) {
          steps.push({ action: 'read_reply', selector: SELECTORS.assistantMessage[0] });
          return { ok: true, provider: 'qwen', submitted: true, steps, reply: text };
        }
      }
      await page.waitForTimeout(450);
    }

    if (lastText.length > 0) {
      return {
        ok: true,
        provider: 'qwen',
        submitted: true,
        steps,
        reply: lastText,
        warning: 'Returned partial/latest reply after reaching timeoutMs.'
      };
    }
    return {
      ok: true,
      provider: 'qwen',
      submitted: true,
      steps,
      reply: null,
      warning: 'Message was submitted, but timed out waiting for the assistant reply.'
    };
  } finally {
    await context.close().catch(() => {});
  }
}

export function runQwenPrompt(options) {
  return qwenQueue.run(() => executeQwenFlow(options));
}
