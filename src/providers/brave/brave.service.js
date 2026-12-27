import { chromium } from 'playwright';
import { env } from '../../config/env.js';
import { globalBrowserQueue } from '../../utils/browserQueue.js';
import { BRAVE_URL, SELECTORS } from './selectors.js';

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

async function executeBraveFlow({
  message = '',
  image = null,
  submit = true,
  headless = env.playwrightHeadless,
  timeoutMs = env.defaultTimeoutMs
}) {
  if (image) {
    const err = new Error(
      'Brave Search AI supports text prompts only. Use provider "gemini", "chatgpt", "deepseek", "grepkit", or "auto" for images.'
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

    await page.goto(BRAVE_URL, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    steps.push({ action: 'navigate', target: BRAVE_URL });

    if (await hasBotChallenge(page)) {
      const err = new Error(
        'Brave Search AI presented a human verification / CAPTCHA challenge. Automation stopped.'
      );
      err.statusCode = 503;
      throw err;
    }

    const inputMatch = await findFirstVisible(page, SELECTORS.promptInput, 20000);
    if (!inputMatch) {
      const err = new Error('Could not find the Brave Search AI prompt input on the page.');
      err.statusCode = 502;
      throw err;
    }

    await inputMatch.locator.click();
    steps.push({ action: 'click', selector: inputMatch.selector });

    await inputMatch.locator.fill(message);
    steps.push({ action: 'type', selector: inputMatch.selector, value: message });

    if (!submit) {
      return {
        ok: true,
        provider: 'brave',
        submitted: false,
        steps,
        reply: null
      };
    }

    const sendMatch = await findFirstVisible(page, SELECTORS.sendButton, 15000);
    if (!sendMatch) {
      const err = new Error('Could not find the Brave Search AI Ask button.');
      err.statusCode = 502;
      throw err;
    }

    const enableDeadline = Date.now() + 15000;
    while (Date.now() < enableDeadline) {
      const isDisabled = await sendMatch.locator
        .evaluate((el) => el.disabled || el.getAttribute('aria-disabled') === 'true')
        .catch(() => true);
      if (!isDisabled) break;
      await page.waitForTimeout(250);
    }

    await sendMatch.locator.click();
    steps.push({ action: 'click', selector: sendMatch.selector });

    const deadline = Date.now() + timeoutMs;
    let lastText = '';
    let stableTicks = 0;

    await page.waitForTimeout(1500);

    while (Date.now() < deadline) {
      const stopVisible = await findFirstVisible(page, SELECTORS.stopButton, 250);
      const replyMatch = await findFirstVisible(page, SELECTORS.assistantMessage, 400);

      if (replyMatch) {
        const currentText = (await replyMatch.locator.last().innerText().catch(() => '')).trim();
        if (currentText.length > 0) {
          if (currentText === lastText) {
            stableTicks += 1;
          } else {
            lastText = currentText;
            stableTicks = 0;
          }

          const footerVisible = await findFirstVisible(
            page,
            SELECTORS.replyCompleteIndicator,
            250
          );
          if (!stopVisible && (footerVisible || stableTicks >= 3)) {
            steps.push({ action: 'read_reply', selector: replyMatch.selector });
            return {
              ok: true,
              provider: 'brave',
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
        provider: 'brave',
        submitted: true,
        steps,
        reply: lastText,
        warning: 'Returned latest reply after reaching timeoutMs.'
      };
    }

    return {
      ok: true,
      provider: 'brave',
      submitted: true,
      steps,
      reply: null,
      warning: 'Message was submitted, but timed out waiting for the assistant reply.'
    };
  } finally {
    await browser.close();
  }
}

export function runBravePrompt(options) {
  return globalBrowserQueue.run(() => executeBraveFlow(options));
}
