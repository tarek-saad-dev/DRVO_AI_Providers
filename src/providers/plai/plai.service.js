import { chromium } from 'playwright';
import { env } from '../../config/env.js';
import { globalBrowserQueue } from '../../utils/browserQueue.js';
import { PLAI_URL, SELECTORS } from './selectors.js';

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
  const visible = await page.locator('text=Verify you are human').first().isVisible().catch(() => false);
  return visible;
}

async function executePlaiFlow({
  message = '',
  image = null,
  submit = true,
  headless = env.playwrightHeadless,
  timeoutMs = env.defaultTimeoutMs
}) {
  if (image) {
    const err = new Error(
      'PLAI Chat provider currently supports text prompts. Use provider "chatgpt", "deepseek", "grepkit", or "auto" for images.'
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

    await page.goto(PLAI_URL, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    steps.push({ action: 'navigate', target: PLAI_URL });

    if (await hasBotChallenge(page)) {
      const err = new Error(
        'PLAI Chat presented a human verification / CAPTCHA challenge. Automation stopped.'
      );
      err.statusCode = 503;
      throw err;
    }

    const inputMatch = await findFirstVisible(page, SELECTORS.promptInput, 20000);
    if (!inputMatch) {
      const err = new Error('Could not find the PLAI Chat prompt text box on the page.');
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
        provider: 'plai',
        submitted: false,
        steps,
        reply: null
      };
    }

    const sendMatch = await findFirstVisible(page, SELECTORS.sendButton, 15000);
    if (!sendMatch) {
      const err = new Error('Could not find the PLAI Chat Send button.');
      err.statusCode = 502;
      throw err;
    }

    await sendMatch.locator.click();
    steps.push({ action: 'click', selector: sendMatch.selector });

    const deadline = Date.now() + timeoutMs;
    let lastText = '';
    let stableTicks = 0;

    await page.waitForTimeout(1500);

    while (Date.now() < deadline) {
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

          const footerVisible = await findFirstVisible(
            page,
            SELECTORS.replyCompleteIndicator,
            200
          );
          const sendText = (await sendMatch.locator.innerText().catch(() => '')).trim().toLowerCase();
          const notStopping = !sendText.includes('stop');

          if (notStopping && (footerVisible || stableTicks >= 2)) {
            if (/couldn't verify your browser|cloudflare turnstile/i.test(currentText)) {
              const err = new Error('PLAI Chat returned a Cloudflare Turnstile verification error.');
              err.statusCode = 503;
              throw err;
            }
            steps.push({ action: 'read_reply', selector: replyMatch.selector });
            return {
              ok: true,
              provider: 'plai',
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
        provider: 'plai',
        submitted: true,
        steps,
        reply: lastText,
        warning: 'Returned latest reply after reaching timeoutMs.'
      };
    }

    return {
      ok: true,
      provider: 'plai',
      submitted: true,
      steps,
      reply: null,
      warning: 'Message was submitted, but timed out waiting for the assistant reply.'
    };
  } finally {
    await browser.close();
  }
}

export function runPlaiPrompt(options) {
  return globalBrowserQueue.run(() => executePlaiFlow(options));
}
