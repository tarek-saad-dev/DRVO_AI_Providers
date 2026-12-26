import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { env } from '../../config/env.js';
import { ConcurrencyQueue } from '../../utils/queue.js';
import { DEEPSEEK_URL, SELECTORS } from './selectors.js';

export const deepseekQueue = new ConcurrencyQueue(env.maxConcurrentJobs);

export function getDeepSeekSessionState() {
  if (env.deepseekSessionBase64) {
    try {
      const json = Buffer.from(env.deepseekSessionBase64, 'base64').toString('utf8');
      return JSON.parse(json);
    } catch {
      return null;
    }
  }

  const sessionFile = path.resolve(process.cwd(), env.deepseekSessionPath);
  if (fs.existsSync(sessionFile)) {
    return sessionFile;
  }

  return null;
}

export function isDeepSeekSessionConfigured() {
  return Boolean(getDeepSeekSessionState());
}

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
    'text=Verify you are human',
    '[class*="captcha"]',
    'iframe[src*="captcha"]'
  ];

  for (const selector of challengeSelectors) {
    const visible = await page.locator(selector).first().isVisible().catch(() => false);
    if (visible) return true;
  }
  return false;
}

async function executeDeepSeekFlow({
  message = '',
  image = null,
  submit = true,
  headless = env.playwrightHeadless,
  timeoutMs = env.defaultTimeoutMs
}) {
  const steps = [];
  const storageState = getDeepSeekSessionState();

  if (!storageState && (!env.deepseekEmail || !env.deepseekPassword)) {
    const err = new Error(
      `DeepSeek session not found at "${env.deepseekSessionPath}". Run "node scripts/deepseek-login.js" once to save an authenticated session.`
    );
    err.statusCode = 401;
    throw err;
  }

  const browser = await chromium.launch({
    headless,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
  });

  try {
    const contextOptions = {
      viewport: { width: 1280, height: 800 }
    };
    if (storageState) {
      contextOptions.storageState = storageState;
    }

    const context = await browser.newContext(contextOptions);
    const page = await context.newPage();

    await page.goto(DEEPSEEK_URL, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    steps.push({ action: 'navigate', target: DEEPSEEK_URL });

    // Wait briefly for redirect to /sign_in or chat composer load
    await page.waitForTimeout(1500);

    if (page.url().includes('/sign_in')) {
      if (!env.deepseekEmail || !env.deepseekPassword) {
        const err = new Error(
          'DeepSeek session expired or missing (redirected to /sign_in). Re-run "node scripts/deepseek-login.js" to refresh data/deepseek-session.json.'
        );
        err.statusCode = 401;
        throw err;
      }

      const emailInput = await findFirstVisible(page, SELECTORS.loginEmailInput, 10000);
      const passInput = await findFirstVisible(page, SELECTORS.loginPasswordInput, 10000);
      const loginBtn = await findFirstVisible(page, SELECTORS.loginSubmitButton, 10000);

      if (!emailInput || !passInput || !loginBtn) {
        const err = new Error('Could not locate DeepSeek login form inputs.');
        err.statusCode = 502;
        throw err;
      }

      await emailInput.locator.fill(env.deepseekEmail);
      steps.push({ action: 'type', selector: emailInput.selector, field: 'email' });

      await passInput.locator.fill(env.deepseekPassword);
      steps.push({ action: 'type', selector: passInput.selector, field: 'password' });

      await loginBtn.locator.click();
      steps.push({ action: 'click', selector: loginBtn.selector });

      await page.waitForTimeout(3000);

      if (await hasBotChallenge(page) || page.url().includes('/sign_in')) {
        const err = new Error(
          'DeepSeek login requires human verification (CAPTCHA). Run "node scripts/deepseek-login.js" once to refresh data/deepseek-session.json.'
        );
        err.statusCode = 503;
        throw err;
      }
    }

    if (await hasBotChallenge(page)) {
      const err = new Error(
        'DeepSeek presented a human verification / CAPTCHA challenge. Automation stopped.'
      );
      err.statusCode = 503;
      throw err;
    }

    // Step 1: Locate prompt textarea
    const inputMatch = await findFirstVisible(page, SELECTORS.promptInput, 25000);
    if (!inputMatch) {
      const err = new Error('Could not find the DeepSeek prompt text box on the page.');
      err.statusCode = 502;
      throw err;
    }

    // Optional Step 1b: Upload image / file if provided
    if (image) {
      const fileInputMatch = await findFirstAttached(page, SELECTORS.fileInput, 10000);
      if (!fileInputMatch) {
        const err = new Error('Could not find the DeepSeek file input on the page.');
        err.statusCode = 502;
        throw err;
      }

      await fileInputMatch.locator.setInputFiles(image);
      steps.push({
        action: 'upload_image',
        selector: fileInputMatch.selector,
        file: typeof image === 'string' ? image : image.name
      });

      // Give DeepSeek time to process/OCR the uploaded file/image
      await page.waitForTimeout(3000);
    }

    // Step 2: Click & type message
    if (message && message.trim().length > 0) {
      await inputMatch.locator.click();
      steps.push({ action: 'click', selector: inputMatch.selector });

      await inputMatch.locator.fill(message);
      steps.push({ action: 'type', selector: inputMatch.selector, value: message });
    }

    if (!submit) {
      return {
        ok: true,
        provider: 'deepseek',
        submitted: false,
        steps,
        reply: null
      };
    }

    // Step 3: Wait for primary circular send button to be enabled, then click
    const sendSelector = SELECTORS.sendButton[0];
    const sendBtn = page.locator(sendSelector).last();
    await sendBtn.waitFor({ state: 'visible', timeout: 10000 });

    const enableDeadline = Date.now() + 20000;
    while (Date.now() < enableDeadline) {
      const isDisabled = await sendBtn
        .evaluate((el) => el.className.includes('ds-button--disabled'))
        .catch(() => true);
      if (!isDisabled) break;
      await page.waitForTimeout(300);
    }

    await sendBtn.click();
    steps.push({ action: 'click', selector: sendSelector });

    // Step 4: Wait for assistant reply markdown to appear and finish streaming
    const deadline = Date.now() + timeoutMs;
    let lastText = '';
    let stableTicks = 0;

    await page.waitForTimeout(1000);

    while (Date.now() < deadline) {
      const replyMatch = await findFirstVisible(page, SELECTORS.assistantMessage, 500);
      if (replyMatch) {
        const currentText = (await replyMatch.locator.last().innerText().catch(() => '')).trim();
        const isSendDisabledAgain = await sendBtn
          .evaluate((el) => el.className.includes('ds-button--disabled'))
          .catch(() => false);

        if (currentText.length > 0) {
          if (currentText === lastText) {
            stableTicks += 1;
          } else {
            lastText = currentText;
            stableTicks = 0;
          }

          // Generation finished when send button reverts to disabled AND text has settled
          if (isSendDisabledAgain && stableTicks >= 2) {
            steps.push({ action: 'read_reply', selector: replyMatch.selector });
            return {
              ok: true,
              provider: 'deepseek',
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
        provider: 'deepseek',
        submitted: true,
        steps,
        reply: lastText,
        warning: 'Returned partial/latest reply after reaching timeoutMs.'
      };
    }

    return {
      ok: true,
      provider: 'deepseek',
      submitted: true,
      steps,
      reply: null,
      warning: 'Message was submitted, but timed out waiting for the assistant reply.'
    };
  } finally {
    await browser.close();
  }
}

export function runDeepSeekPrompt(options) {
  return deepseekQueue.run(() => executeDeepSeekFlow(options));
}
