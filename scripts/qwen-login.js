import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const SESSION_PATH = path.resolve(process.cwd(), 'data', 'qwen-session.json');
fs.mkdirSync(path.dirname(SESSION_PATH), { recursive: true });

console.log('[Qwen Setup] Opening maximized Chromium at https://chat.qwen.ai/ ...');
console.log('[Qwen Setup] Please confirm age / sign in if prompted, and send ONE test message so we capture the reply DOM & save your session.');

const browser = await chromium.launch({
  headless: false,
  args: ['--start-maximized']
});
const context = await browser.newContext({ viewport: null });
const page = await context.newPage();

await page.goto('https://chat.qwen.ai/', { waitUntil: 'domcontentloaded' });
await page.bringToFront();

// Wait up to 4 minutes until a conversation URL (/c/...) loads and an assistant reply appears,
// OR the user completes age verification / login and sends a message
const deadline = Date.now() + 240_000;
let captured = null;

while (Date.now() < deadline) {
  const url = page.url();
  if (url.includes('/c/')) {
    // Wait briefly for reply to finish streaming
    await page.waitForTimeout(5000);
    const info = await page.evaluate(() => {
      const candidates = [
        '.response-message-content',
        '.markdown-prose',
        '.qwen-markdown',
        '[class*="markdown"]',
        '[class*="response-message"]',
        '[class*="assistant"]'
      ];
      const matches = [];
      for (const sel of candidates) {
        const els = [...document.querySelectorAll(sel)];
        if (els.length > 0) {
          const last = els[els.length - 1];
          const text = (last.innerText || '').trim();
          if (text.length > 0) {
            matches.push({
              selector: sel,
              count: els.length,
              tag: last.tagName.toLowerCase(),
              class: last.className,
              text: text.slice(0, 200)
            });
          }
        }
      }
      const stopBtns = [...document.querySelectorAll('button')].filter((b) => {
        const l = (b.getAttribute('aria-label') || b.innerText || '').toLowerCase();
        return l.includes('stop') || l.includes('copy') || l.includes('send');
      }).map((b) => ({
        ariaLabel: b.getAttribute('aria-label'),
        class: b.className,
        text: (b.innerText || '').trim().slice(0, 40),
        disabled: b.disabled
      }));
      return { url: location.href, matches, buttons: stopBtns };
    });

    if (info.matches.length > 0) {
      captured = info;
      break;
    }
  }
  await page.waitForTimeout(1000);
}

await context.storageState({ path: SESSION_PATH });
console.log(`[Qwen Setup] Session saved to ${SESSION_PATH}`);
if (captured) {
  console.log('=== QWEN REPLY DOM ===');
  console.log(JSON.stringify(captured, null, 2));
} else {
  console.log('[Qwen Setup] Session saved, but no /c/ reply was observed before timeout.');
}

await browser.close();
