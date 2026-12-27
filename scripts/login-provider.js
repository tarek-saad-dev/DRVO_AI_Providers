import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const TARGETS = {
  qwen: {
    url: 'https://chat.qwen.ai/',
    sessionFile: 'data/qwen-session.json',
    chatUrlPattern: /chat\.qwen\.ai\/c\//i
  },
  mistral: {
    url: 'https://chat.mistral.ai/',
    sessionFile: 'data/mistral-session.json',
    chatUrlPattern: /chat\.mistral\.ai\/chat\//i
  },
  grok: {
    url: 'https://grok.com/',
    sessionFile: 'data/grok-session.json',
    chatUrlPattern: /grok\.com\/c\//i
  },
  claude: {
    url: 'https://claude.ai/',
    sessionFile: 'data/claude-session.json',
    chatUrlPattern: /claude\.ai\/chat\//i
  },
  'gemini-web': {
    url: 'https://gemini.google.com/app',
    sessionFile: 'data/gemini-web-session.json',
    chatUrlPattern: /gemini\.google\.com\/app\//i
  }
};

const key = (process.argv[2] || '').toLowerCase();
const target = TARGETS[key];

if (!target) {
  console.error(`Usage: node scripts/login-provider.js <${Object.keys(TARGETS).join('|')}>`);
  process.exit(1);
}

const sessionPath = path.resolve(process.cwd(), target.sessionFile);
fs.mkdirSync(path.dirname(sessionPath), { recursive: true });

console.log(`[Login:${key}] Opening maximized Chromium at ${target.url} ...`);
console.log(`[Login:${key}] Please log in and send ONE quick message (e.g. "hi") so we capture the reply DOM & save your session.`);

const browser = await chromium.launch({
  headless: false,
  args: ['--start-maximized']
});
const context = await browser.newContext({ viewport: null });
const page = await context.newPage();

await page.goto(target.url, { waitUntil: 'domcontentloaded' });
await page.bringToFront();

const deadline = Date.now() + 300_000;
let captured = null;

while (Date.now() < deadline) {
  const url = page.url();
  if (target.chatUrlPattern.test(url)) {
    // Wait 6s for assistant reply to finish streaming
    await page.waitForTimeout(6000);
    const dom = await page.evaluate(() => {
      const inputs = [...document.querySelectorAll('textarea, [contenteditable="true"]')].map((el) => ({
        tag: el.tagName.toLowerCase(),
        id: el.id || null,
        name: el.getAttribute('name'),
        placeholder: el.getAttribute('placeholder') || el.getAttribute('data-placeholder'),
        ariaLabel: el.getAttribute('aria-label'),
        class: (el.className || '').toString().slice(0, 100)
      }));
      const fileInputs = [...document.querySelectorAll('input[type="file"]')].map((el) => ({
        id: el.id || null,
        accept: el.getAttribute('accept'),
        multiple: el.hasAttribute('multiple')
      }));
      const markdownCandidates = [
        '.response-message-content',
        '.qwen-markdown',
        '.markdown-prose',
        '.prose',
        '[data-message-author-role="assistant"]',
        '[class*="markdown"]',
        '[class*="assistant"]'
      ];
      const replyMatches = [];
      for (const sel of markdownCandidates) {
        const els = [...document.querySelectorAll(sel)];
        if (els.length > 0) {
          const last = els[els.length - 1];
          const text = (last.innerText || '').trim();
          if (text.length > 0) {
            replyMatches.push({
              selector: sel,
              count: els.length,
              tag: last.tagName.toLowerCase(),
              class: (last.className || '').toString().slice(0, 120),
              text: text.slice(0, 200)
            });
          }
        }
      }
      const actionButtons = [...document.querySelectorAll('button')].filter((b) => {
        const label = (b.getAttribute('aria-label') || b.innerText || '').toLowerCase();
        return /send|stop|copy|regenerate|submit/.test(label);
      }).map((b) => ({
        ariaLabel: b.getAttribute('aria-label'),
        text: (b.innerText || '').trim().slice(0, 40),
        class: (b.className || '').toString().slice(0, 80),
        disabled: b.disabled
      }));
      return { url: location.href, inputs, fileInputs, replyMatches, actionButtons };
    });

    if (dom.replyMatches.length > 0) {
      captured = dom;
      break;
    }
  }
  await page.waitForTimeout(1000);
}

await context.storageState({ path: sessionPath });
console.log(`[Login:${key}] Session saved to ${sessionPath}`);
if (captured) {
  console.log(`=== ${key.toUpperCase()} CAPTURED DOM ===`);
  console.log(JSON.stringify(captured, null, 2));
} else {
  console.log(`[Login:${key}] Timed out before detecting a chat reply, saved current session anyway.`);
}

await browser.close();
