/**
 * Live DOM inspector for a chat provider using a saved Playwright session.
 *
 * Usage:
 *   node scripts/inspect-provider.js <name> <url> [--headless] [--no-send] [--prompt "text"]
 * Needs data/<name>-session.json. Prints a JSON report (also saved to
 * data/inspect-<name>.json and data/inspect-<name>.png - data/ is gitignored).
 *
 * It finds: prompt input, file inputs, send button, stop button (while streaming),
 * the assistant reply container + ancestor chain, and the post-completion action bar.
 * It stops immediately and reports if a CAPTCHA / bot check is detected.
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const argv = process.argv.slice(2);
const flag = (f) => argv.includes(f);
const opt = (f, d) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : d);
const [name, url] = argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--prompt');

if (!name || !url) {
  console.error('Usage: node scripts/inspect-provider.js <name> <url> [--headless] [--no-send] [--prompt "text"]');
  process.exit(1);
}

const MARKER = 'ZEBRAQUILL';
const prompt = opt('--prompt', `Reply with exactly one word and nothing else: ${MARKER}`);
const sessionFile = path.resolve(process.cwd(), 'data', `${name}-session.json`);
if (!fs.existsSync(sessionFile)) {
  console.error(`Missing ${sessionFile}. Create it first (login script or scripts/import-cookies.js).`);
  process.exit(1);
}

// ---- code that runs inside the page ----
const SNAPSHOT_FN = () => {
  const attrs = (el) => {
    const o = {};
    for (const a of el.attributes) {
      if (/^(id|class|role|type|name|placeholder|aria-.*|data-.*|title|accept|contenteditable|href)$/.test(a.name)) {
        o[a.name] = String(a.value).slice(0, 120);
      }
    }
    return o;
  };
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
  };
  const chain = (el, n = 6) => {
    const out = [];
    for (let i = 0; el && i < n && el !== document.body; i++, el = el.parentElement) {
      out.push({ tag: el.tagName.toLowerCase(), ...attrs(el) });
    }
    return out;
  };
  const inputs = [...document.querySelectorAll('textarea, input[type="text"], input:not([type]), [contenteditable="true"], [contenteditable=""], [role="textbox"]')]
    .map((el) => ({ tag: el.tagName.toLowerCase(), visible: visible(el), ...attrs(el) }));
  const fileInputs = [...document.querySelectorAll('input[type="file"]')].map((el) => ({
    visible: visible(el), multiple: el.multiple, ...attrs(el)
  }));
  const buttons = [...document.querySelectorAll('button, [role="button"]')]
    .filter(visible)
    .map((el) => ({
      tag: el.tagName.toLowerCase(),
      text: (el.innerText || '').trim().slice(0, 30),
      disabled: el.disabled === true || el.getAttribute('aria-disabled') === 'true' || /disabled/.test(el.className?.toString() || ''),
      hasSvg: !!el.querySelector('svg'),
      ...attrs(el)
    }));
  const challenge = !!document.querySelector(
    'iframe[src*="challenges.cloudflare.com"], iframe[src*="captcha"], input[name="cf-turnstile-response"], [class*="captcha"], #nc_1_wrapper, [id*="nocaptcha"], [class*="slider-captcha"]'
  ) || /just a moment|verify you are human|attention required|captcha|verification/i.test(document.title);
  return { url: location.href, title: document.title, challenge, inputs, fileInputs, buttons };
};

const FIND_REPLY_FN = (marker) => {
  const attrs = (el) => {
    const o = {};
    for (const a of el.attributes) {
      if (/^(id|class|role|aria-.*|data-.*)$/.test(a.name)) o[a.name] = String(a.value).slice(0, 120);
    }
    return o;
  };
  const norm = (s) => (s || '').replace(/[\s.!"'`*]/g, '');
  const hits = [...document.querySelectorAll('body *')].filter(
    (el) => norm(el.innerText) === marker && !['SCRIPT', 'STYLE'].includes(el.tagName)
  );
  const result = hits.map((el) => {
    const chain = [];
    let cur = el;
    for (let i = 0; cur && i < 8 && cur !== document.body; i++, cur = cur.parentElement) {
      chain.push({ tag: cur.tagName.toLowerCase(), ...attrs(cur) });
    }
    const container = el.closest('[class*="response"], [class*="assistant"], [class*="message"], [class*="markdown"]');
    const thinking = [...document.querySelectorAll('[class*="think"], [class*="reason"], details, [data-testid*="think"]')]
      .slice(0, 5).map((t) => ({ tag: t.tagName.toLowerCase(), ...attrs(t) }));
    return { chain, nearestContainer: container ? { tag: container.tagName.toLowerCase(), ...attrs(container) } : null, thinkingCandidates: thinking };
  });
  return result;
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = { provider: name, url, steps: [] };

const browser = await chromium.launch({ headless: flag('--headless'), args: ['--no-sandbox'] });
const context = await browser.newContext({ storageState: sessionFile, viewport: { width: 1280, height: 800 } });
const page = await context.newPage();

async function finish(code = 0) {
  const out = path.resolve(process.cwd(), 'data', `inspect-${name}.json`);
  fs.writeFileSync(out, JSON.stringify(report, null, 2));
  await page.screenshot({ path: path.resolve(process.cwd(), 'data', `inspect-${name}.png`) }).catch(() => {});
  console.log('\n=== INSPECT REPORT (paste everything between the markers) ===');
  console.log(JSON.stringify(report, null, 2));
  console.log('=== END REPORT ===');
  console.log(`Saved: ${out}`);
  await browser.close().catch(() => {});
  process.exit(code);
}

try {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(5000);
  report.idle = await page.evaluate(SNAPSHOT_FN);
  if (report.idle.challenge) {
    report.error = 'CAPTCHA / bot check detected - stopped. Refresh the session manually.';
    await finish(2);
  }

  if (flag('--no-send')) await finish(0);

  const inputSel = 'textarea:visible, [contenteditable="true"]:visible, [role="textbox"]:visible';
  const input = page.locator(inputSel).first();
  await input.waitFor({ state: 'visible', timeout: 30000 });
  await input.click();
  const isCE = await input.evaluate((el) => el.getAttribute('contenteditable') !== null || el.getAttribute('role') === 'textbox');
  if (isCE) await page.keyboard.insertText(prompt); else await input.fill(prompt);
  await sleep(800);
  report.typed = await page.evaluate(SNAPSHOT_FN); // send button should be enabled now
  report.promptInputKind = isCE ? 'contenteditable' : 'textarea';

  await page.keyboard.press('Enter');
  report.steps.push('pressed Enter to send (if nothing was sent, the Send button in report.typed is the target)');

  // sample while streaming for a stop button
  report.streaming = [];
  let done = false;
  let lastText = '';
  let stable = 0;
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    await sleep(500);
    const snap = await page.evaluate(SNAPSHOT_FN);
    if (snap.challenge) { report.error = 'CAPTCHA / bot check appeared - stopped.'; await finish(2); }
    if (report.streaming.length < 3) {
      report.streaming.push(snap.buttons.filter((b) => /stop|cancel|abort|generat/i.test(JSON.stringify(b))));
    }
    const text = await page.evaluate((m) => document.body.innerText.includes(m), MARKER).catch(() => false);
    const body = text ? await page.evaluate(() => document.body.innerText.length) : 0;
    if (text && body === lastText) stable += 1; else { stable = 0; lastText = body; }
    if (text && stable >= 6) { done = true; break; }
  }
  report.completed = done;
  report.reply = await page.evaluate(FIND_REPLY_FN, MARKER);
  report.afterDone = await page.evaluate(SNAPSHOT_FN);
  await finish(0);
} catch (e) {
  report.error = String(e?.message || e);
  await finish(1);
}
