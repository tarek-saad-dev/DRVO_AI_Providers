import { chromium } from 'playwright';
import { env } from '../config/env.js';

const browsersByMode = new Map();

/**
 * Keeps a single warm Chromium process per headless mode so requests only pay
 * ~30ms to create an isolated BrowserContext instead of 3-4s to cold-boot Chromium.
 */
export async function getSharedBrowser(headless = env.playwrightHeadless) {
  const key = Boolean(headless);
  const existing = browsersByMode.get(key);

  if (existing && existing.isConnected()) {
    return existing;
  }

  const browser = await chromium.launch({
    headless: key,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding'
    ]
  });

  browser.on('disconnected', () => {
    if (browsersByMode.get(key) === browser) {
      browsersByMode.delete(key);
    }
  });

  browsersByMode.set(key, browser);
  return browser;
}

export async function closeAllSharedBrowsers() {
  for (const browser of browsersByMode.values()) {
    await browser.close().catch(() => {});
  }
  browsersByMode.clear();
}
