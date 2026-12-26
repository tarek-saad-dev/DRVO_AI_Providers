import { chromium } from 'playwright';
import { env } from '../../config/env.js';
import { globalBrowserQueue } from '../../utils/browserQueue.js';
import { IASK_URL, SELECTORS } from './selectors.js';

async function findFirstVisible(page, selectorList, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    for (const selector of selectorList) {
      const locator = page.locator(selector).first();
      if (await locator.isVisible().catch(() => false)) {
        return { selector, locator };
      }
    }
    await page.waitForTimeout(250);
  }

  return null;
}

async function hasBotChallenge(page) {
  const title = await page.title().catch(() => '');
  if (/just a moment|attention required|verify you are human/i.test(title)) {
    return true;
  }

  const challengeSelectors = [
    'iframe[src*="challenges.cloudflare.com"]',
    'input[name="cf-turnstile-response"]',
    'text=Verify you are human'
  ];

  for (const selector of challengeSelectors) {
    const visible = await page.locator(selector).first().isVisible().catch(() => false);
    if (visible) return true;
  }
  return false;
}

async function executeIaskFlow({
  message = '',
  image = null,
  submit = true,
  headless = env.playwrightHeadless,
  timeoutMs = env.defaultTimeoutMs
}) {
  if (image) {
    const err = new Error(
      'iAsk AI provider supports text prompts only. Use provider "chatgpt", "deepseek", "grepkit", or "auto" for images.'
    );
    err.statusCode = 400;
    throw err;
  }

  const steps = [];
  const browser = await chromium.launch({
    headless,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
  });

  try {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 }
    });
    const page = await context.newPage();

    await page.goto(IASK_URL, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    steps.push({ action: 'navigate', target: IASK_URL });

    if (await hasBotChallenge(page)) {
      const err = new Error(
        'iAsk AI presented a human verification / CAPTCHA challenge. Automation stopped.'
      );
      err.statusCode = 503;
      throw err;
    }

    const inputMatch = await findFirstVisible(page, SELECTORS.promptInput, 20000);
    if (!inputMatch) {
      const err = new Error('Could not find the iAsk AI prompt text box on the page.');
      err.statusCode = 502;
      throw err;
    }

    await inputMatch.locator.click();
    steps.push({ action: 'click', selector: inputMatch.selector });

    // Phoenix LiveView requires real typing events rather than fill()
    await inputMatch.locator.type(message, { delay: 15 });
    steps.push({ action: 'type', selector: inputMatch.selector, value: message });

    if (!submit) {
      return {
        ok: true,
        provider: 'iask',
        submitted: false,
        steps,
        reply: null
      };
    }

    await page.waitForTimeout(300);
    await inputMatch.locator.press('Enter');
    steps.push({ action: 'press_enter', selector: inputMatch.selector });

    const deadline = Date.now() + timeoutMs;
    let lastText = '';
    let stableTicks = 0;

    await page.waitForTimeout(1500);

    while (Date.now() < deadline) {
      const stopVisible = await findFirstVisible(page, SELECTORS.stopButton, 250);
      const replyMatch = await findFirstVisible(page, SELECTORS.assistantMessage, 400);

      if (replyMatch) {
        const currentText = (await replyMatch.locator.last().innerText().catch(() => '')).trim();
        if (currentText.length > 0 && !/^thinking/i.test(currentText)) {
          if (currentText === lastText) {
            stableTicks += 1;
          } else {
            lastText = currentText;
            stableTicks = 0;
          }

          const actionBarVisible = await findFirstVisible(
            page,
            SELECTORS.replyCompleteIndicator,
            250
          );
          if (!stopVisible && (actionBarVisible || stableTicks >= 3)) {
            steps.push({ action: 'read_reply', selector: replyMatch.selector });
            return {
              ok: true,
              provider: 'iask',
              submitted: true,
              steps,
              reply: currentText
            };
          }
        }
      }

      await page.waitForTimeout(450);
    }

    if (lastText.length > 0) {
      steps.push({ action: 'read_reply', selector: SELECTORS.assistantMessage[0] });
      return {
        ok: true,
        provider: 'iask',
        submitted: true,
        steps,
        reply: lastText,
        warning: 'Returned latest reply after reaching timeoutMs.'
      };
    }

    return {
      ok: true,
      provider: 'iask',
      submitted: true,
      steps,
      reply: null,
      warning: 'Message was submitted, but timed out waiting for the assistant reply.'
    };
  } finally {
    await browser.close();
  }
}

export function runIaskPrompt(options) {
  return globalBrowserQueue.run(() => executeIaskFlow(options));
}
