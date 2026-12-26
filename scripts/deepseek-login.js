import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const SESSION_PATH = path.resolve(process.cwd(), 'data', 'deepseek-session.json');
fs.mkdirSync(path.dirname(SESSION_PATH), { recursive: true });

console.log('[DeepSeek Login] Opening maximized Chromium window at https://chat.deepseek.com/sign_in ...');

const browser = await chromium.launch({
  headless: false,
  args: ['--start-maximized']
});
const context = await browser.newContext({ viewport: null });
const page = await context.newPage();

await page.goto('https://chat.deepseek.com/sign_in', { waitUntil: 'domcontentloaded' });
await page.bringToFront();

// Pre-fill email & password if provided via env so the user only clicks Log in + completes verification
const email = process.env.DEEPSEEK_EMAIL || '';
const password = process.env.DEEPSEEK_PASSWORD || '';
if (email && password) {
  try {
    await page.locator('input[type="text"][placeholder="Phone number / email address"]').fill(email, { timeout: 5000 });
    await page.locator('input[type="password"][placeholder="Password"]').fill(password, { timeout: 5000 });
  } catch {
    // Ignore if already filled or layout differs
  }
}

console.log('[DeepSeek Login] Waiting up to 5 minutes for you to complete login & verification...');

const deadline = Date.now() + 300_000;
let loggedIn = false;

while (Date.now() < deadline) {
  const url = page.url();
  const hasTextarea = await page.locator('textarea').first().isVisible().catch(() => false);
  if (!url.includes('/sign_in') && hasTextarea) {
    loggedIn = true;
    break;
  }
  await page.waitForTimeout(1000);
}

if (!loggedIn) {
  console.error('[DeepSeek Login] Timed out waiting for login.');
  await browser.close();
  process.exit(1);
}

await page.waitForTimeout(2000);
await context.storageState({ path: SESSION_PATH });
console.log(`[DeepSeek Login] Session saved to ${SESSION_PATH}`);

const domInfo = await page.evaluate(() => {
  const pick = (el) => {
    if (!el) return null;
    const attrs = {};
    for (const a of el.attributes) attrs[a.name] = a.value;
    return {
      tag: el.tagName.toLowerCase(),
      attrs,
      text: (el.innerText || '').trim().slice(0, 80),
      outerHTML: el.outerHTML.slice(0, 300)
    };
  };

  const textareas = [...document.querySelectorAll('textarea')].map(pick);
  const fileInputs = [...document.querySelectorAll('input[type="file"]')].map(pick);
  const roleButtons = [...document.querySelectorAll('div[role="button"], button')]
    .filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.top > window.innerHeight * 0.4;
    })
    .map(pick);

  return {
    url: location.href,
    textareas,
    fileInputs,
    composerButtons: roleButtons
  };
});

console.log('=== DEEPSEEK COMPOSER DOM ===');
console.log(JSON.stringify(domInfo, null, 2));

await browser.close();
