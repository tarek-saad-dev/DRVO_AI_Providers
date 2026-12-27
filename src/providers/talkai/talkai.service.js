import { chromium } from 'playwright';
import { env } from '../../config/env.js';
import { globalBrowserQueue } from '../../utils/browserQueue.js';
import { SELECTORS, TALKAI_URL } from './selectors.js';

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

async function findFirstAttached(page, selectorList, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    for (const selector of selectorList) {
      const locator = page.locator(selector).first();
      if ((await locator.count().catch(() => 0)) > 0) {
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

async function executeTalkAiFlow({
  message = '',
  image = null,
  submit = true,
  headless = env.playwrightHeadless,
  timeoutMs = env.defaultTimeoutMs
}) {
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

    await page.goto(TALKAI_URL, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    steps.push({ action: 'navigate', target: TALKAI_URL });

    if (await hasBotChallenge(page)) {
      const err = new Error(
        'TalkAI presented a human verification / CAPTCHA challenge. Automation stopped.'
      );
      err.statusCode = 503;
      throw err;
    }

    // Dismiss EU GDPR cookie consent banner (Google Funding Choices) if shown on European VPS
    const consentBtn = await findFirstVisible(
      page,
      ['button.fc-cta-consent', 'button[aria-label="Consent"]', '.fc-consent-root button.fc-primary-button'],
      2500
    );
    if (consentBtn) {
      await consentBtn.locator.click();
      steps.push({ action: 'click', selector: consentBtn.selector, note: 'Dismissed GDPR consent' });
      await page.waitForTimeout(400);
    }

    const inputMatch = await findFirstVisible(page, SELECTORS.promptInput, 20000);
    if (!inputMatch) {
      const err = new Error('Could not find the TalkAI prompt text box on the page.');
      err.statusCode = 502;
      throw err;
    }

    if (image) {
      const fileInputMatch = await findFirstAttached(page, SELECTORS.fileInput, 10000);
      if (!fileInputMatch) {
        const err = new Error('Could not find the TalkAI file input on the page.');
        err.statusCode = 502;
        throw err;
      }

      await fileInputMatch.locator.setInputFiles(image);
      steps.push({
        action: 'upload_image',
        selector: fileInputMatch.selector,
        file: typeof image === 'string' ? image : image.name
      });

      await page.waitForTimeout(2000);
    }

    if (message && message.trim().length > 0) {
      await inputMatch.locator.click();
      steps.push({ action: 'click', selector: inputMatch.selector });

      await inputMatch.locator.fill(message);
      steps.push({ action: 'type', selector: inputMatch.selector, value: message });
    }

    if (!submit) {
      return {
        ok: true,
        provider: 'talkai',
        submitted: false,
        steps,
        reply: null
      };
    }

    const sendMatch = await findFirstVisible(page, SELECTORS.sendButton, 15000);
    if (!sendMatch) {
      const err = new Error('Could not find the TalkAI Send button.');
      err.statusCode = 502;
      throw err;
    }

    await sendMatch.locator.click();
    steps.push({ action: 'click', selector: sendMatch.selector });

    const deadline = Date.now() + timeoutMs;
    let lastText = '';
    let stableTicks = 0;

    await page.waitForTimeout(1200);

    while (Date.now() < deadline) {
      const replyMatch = await findFirstVisible(page, SELECTORS.assistantMessage, 400);
      if (replyMatch) {
        const currentText = (await replyMatch.locator.last().innerText().catch(() => '')).trim();
        if (currentText.length > 0 && !/^generating/i.test(currentText)) {
          if (currentText === lastText) {
            stableTicks += 1;
          } else {
            lastText = currentText;
            stableTicks = 0;
          }

          const actionsVisible = await findFirstVisible(
            page,
            SELECTORS.replyCompleteIndicator,
            250
          );
          if (actionsVisible || stableTicks >= 3) {
            steps.push({ action: 'read_reply', selector: replyMatch.selector });
            return {
              ok: true,
              provider: 'talkai',
              submitted: true,
              steps,
              reply: currentText
            };
          }
        }
      }

      await page.waitForTimeout(400);
    }

    if (lastText.length > 0) {
      steps.push({ action: 'read_reply', selector: SELECTORS.assistantMessage[0] });
      return {
        ok: true,
        provider: 'talkai',
        submitted: true,
        steps,
        reply: lastText,
        warning: 'Returned latest reply after reaching timeoutMs.'
      };
    }

    return {
      ok: true,
      provider: 'talkai',
      submitted: true,
      steps,
      reply: null,
      warning: 'Message was submitted, but timed out waiting for the assistant reply.'
    };
  } finally {
    await browser.close();
  }
}

export function runTalkAiPrompt(options) {
  return globalBrowserQueue.run(() => executeTalkAiFlow(options));
}
