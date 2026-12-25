import { chromium } from 'playwright';
import { env } from '../../config/env.js';
import { ConcurrencyQueue } from '../../utils/queue.js';
import { CHATGPT_URL, SELECTORS } from './selectors.js';

export const chatgptQueue = new ConcurrencyQueue(env.maxConcurrentJobs);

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

async function executeChatGptFlow({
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

    await page.goto(CHATGPT_URL, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    steps.push({ action: 'navigate', target: CHATGPT_URL });

    if (await hasBotChallenge(page)) {
      const err = new Error(
        'ChatGPT presented a human verification / CAPTCHA challenge. Automation stopped.'
      );
      err.statusCode = 503;
      throw err;
    }

    const dismissTarget = await findFirstVisible(page, SELECTORS.optionalDismiss, 2000);
    if (dismissTarget) {
      await dismissTarget.locator.click();
      steps.push({ action: 'click', selector: dismissTarget.selector, note: 'Dismissed login modal' });
    }

    const inputMatch = await findFirstVisible(page, SELECTORS.promptInput, 15000);
    if (!inputMatch) {
      if (await hasBotChallenge(page)) {
        const err = new Error(
          'ChatGPT presented a human verification / CAPTCHA challenge. Automation stopped.'
        );
        err.statusCode = 503;
        throw err;
      }
      const err = new Error('Could not find the ChatGPT prompt text box on the page.');
      err.statusCode = 502;
      throw err;
    }

    if (image) {
      const fileInputMatch = await findFirstAttached(page, SELECTORS.imageFileInput, 10000);
      if (!fileInputMatch) {
        const err = new Error('Could not find the ChatGPT image file input on the page.');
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

      const tagName = await inputMatch.locator.evaluate((el) => el.tagName.toLowerCase());
      if (tagName === 'textarea' || tagName === 'input') {
        await inputMatch.locator.fill(message);
      } else {
        await inputMatch.locator.type(message, { delay: 15 });
      }
      steps.push({ action: 'type', selector: inputMatch.selector, value: message });
    }

    if (!submit) {
      return {
        ok: true,
        provider: 'chatgpt',
        submitted: false,
        steps,
        reply: null
      };
    }

    const sendMatch = await findFirstVisible(page, SELECTORS.sendButton, 15000);
    if (!sendMatch) {
      const err = new Error('Could not find the Send button after typing/uploading.');
      err.statusCode = 502;
      throw err;
    }

    const sendDeadline = Date.now() + 20000;
    while (Date.now() < sendDeadline) {
      const isDisabled = await sendMatch.locator
        .evaluate((el) => {
          return (
            el.disabled ||
            el.getAttribute('aria-disabled') === 'true' ||
            el.hasAttribute('data-visually-disabled')
          );
        })
        .catch(() => true);

      if (!isDisabled) break;
      await page.waitForTimeout(300);
    }

    await sendMatch.locator.click();
    steps.push({ action: 'click', selector: sendMatch.selector });

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const completedMatch = await findFirstVisible(
        page,
        SELECTORS.completedAssistantMessage,
        500
      );
      if (completedMatch) {
        const text = (await completedMatch.locator.last().innerText()).trim();
        if (text.length > 0) {
          steps.push({ action: 'read_reply', selector: completedMatch.selector });
          return {
            ok: true,
            provider: 'chatgpt',
            submitted: true,
            steps,
            reply: text
          };
        }
      }

      const stopVisible = await findFirstVisible(page, SELECTORS.stopButton, 300);
      if (!stopVisible) {
        const replyMatch = await findFirstVisible(page, SELECTORS.assistantMessage, 300);
        if (replyMatch) {
          const text = (await replyMatch.locator.last().innerText()).trim();
          if (text.length > 0) {
            steps.push({ action: 'read_reply', selector: replyMatch.selector });
            return {
              ok: true,
              provider: 'chatgpt',
              submitted: true,
              steps,
              reply: text
            };
          }
        }
      }

      await page.waitForTimeout(400);
    }

    return {
      ok: true,
      provider: 'chatgpt',
      submitted: true,
      steps,
      reply: null,
      warning: 'Message was submitted, but timed out waiting for the assistant reply.'
    };
  } finally {
    await browser.close();
  }
}

export function runChatGptPrompt(options) {
  return chatgptQueue.run(() => executeChatGptFlow(options));
}
