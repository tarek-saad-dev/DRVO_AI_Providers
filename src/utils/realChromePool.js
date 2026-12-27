import { chromium } from 'playwright';
import { env } from '../config/env.js';

/**
 * Manages the CDP connection to the dedicated Real Google Chrome instance
 * running on its own isolated Xvfb display (:20) + persistent userDataDir.
 * Supports Human Takeover Mode ("المتصفح معاك / خلصت، كمل") via noVNC.
 */
let cdpBrowser = null;
let connectingPromise = null;
let lastConnectError = null;
let lastConnectedAt = null;
let takeoverActive = false;
let takeoverStartedAt = null;
let takeoverTargetUrl = null;

export function isRealChromeConfigured() {
  return Boolean(env.realChromeCdpUrl && env.warmTabEnabled);
}

export function isTakeoverActive() {
  return takeoverActive;
}

export function isRealChromeConnected() {
  return Boolean(cdpBrowser && cdpBrowser.isConnected());
}

export async function getRealChromeBrowser() {
  if (!isRealChromeConfigured()) {
    const err = new Error(
      'Real Chrome CDP is not configured. Set REAL_CHROME_CDP_URL=http://127.0.0.1:9222 in .env and run scripts/setup-auth-chrome.sh on the VPS.'
    );
    err.statusCode = 503;
    throw err;
  }

  if (cdpBrowser && cdpBrowser.isConnected()) {
    return cdpBrowser;
  }

  if (connectingPromise) {
    return connectingPromise;
  }

  connectingPromise = (async () => {
    try {
      const browser = await chromium.connectOverCDP(env.realChromeCdpUrl, {
        timeout: 8000
      });
      browser.on('disconnected', () => {
        if (cdpBrowser === browser) {
          cdpBrowser = null;
        }
      });
      cdpBrowser = browser;
      lastConnectedAt = new Date().toISOString();
      lastConnectError = null;
      return browser;
    } catch (err) {
      lastConnectError = err.message;
      const wrapped = new Error(`Failed to connect to Real Chrome CDP (${env.realChromeCdpUrl}): ${err.message}`);
      wrapped.statusCode = 503;
      throw wrapped;
    } finally {
      connectingPromise = null;
    }
  })();

  return connectingPromise;
}

export async function getRealChromeContext() {
  const browser = await getRealChromeBrowser();
  const contexts = browser.contexts();
  if (contexts.length > 0) {
    return contexts[0];
  }
  return browser.newContext({ viewport: null });
}

export async function startHumanTakeover(targetUrl = null) {
  takeoverActive = true;
  takeoverStartedAt = new Date().toISOString();
  takeoverTargetUrl = targetUrl || null;

  let openedUrl = null;
  if (isRealChromeConfigured()) {
    try {
      const context = await getRealChromeContext();
      if (targetUrl) {
        // Focus existing tab for that origin if present, otherwise open a new tab
        const origin = new URL(targetUrl).origin;
        let page = context.pages().find((p) => {
          try {
            return new URL(p.url()).origin === origin;
          } catch {
            return false;
          }
        });
        if (!page) {
          page = await context.newPage();
          await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
        }
        await page.bringToFront().catch(() => {});
        openedUrl = page.url();
      }
    } catch (err) {
      lastConnectError = err.message;
    }
  }

  return {
    takeoverActive,
    takeoverStartedAt,
    openedUrl
  };
}

export function finishHumanTakeover() {
  takeoverActive = false;
  takeoverStartedAt = null;
  takeoverTargetUrl = null;
  return {
    takeoverActive: false,
    resumedAt: new Date().toISOString()
  };
}

export async function probeRealChromeHealth() {
  if (!isRealChromeConfigured()) {
    return {
      configured: false,
      connected: false,
      cdpUrl: null,
      takeoverActive,
      takeoverStartedAt,
      takeoverTargetUrl,
      novncUrl: env.authConsoleNovncUrl || null,
      lastConnectedAt,
      lastConnectError
    };
  }

  let connected = isRealChromeConnected();
  let openTabs = 0;

  if (!connected) {
    try {
      await getRealChromeBrowser();
      connected = isRealChromeConnected();
    } catch {
      connected = false;
    }
  }

  if (connected) {
    try {
      const context = await getRealChromeContext();
      openTabs = context.pages().length;
    } catch {
      openTabs = 0;
    }
  }

  return {
    configured: true,
    connected,
    cdpUrl: env.realChromeCdpUrl,
    openTabs,
    takeoverActive,
    takeoverStartedAt,
    takeoverTargetUrl,
    novncUrl: env.authConsoleNovncUrl || null,
    lastConnectedAt,
    lastConnectError
  };
}

export async function listOpenChromePages() {
  if (!isRealChromeConfigured()) return [];
  try {
    const context = await getRealChromeContext();
    const pages = context.pages().filter((p) => !p.isClosed());
    const out = [];
    for (let i = 0; i < pages.length; i += 1) {
      const p = pages[i];
      const title = await p.title().catch(() => '');
      out.push({
        index: i,
        url: p.url(),
        title: title || p.url()
      });
    }
    return out;
  } catch {
    return [];
  }
}

export async function focusOpenChromePage(index) {
  const context = await getRealChromeContext();
  const pages = context.pages().filter((p) => !p.isClosed());
  const target = pages[index];
  if (!target) {
    const err = new Error(`Tab index ${index} not found.`);
    err.statusCode = 404;
    throw err;
  }
  await target.bringToFront();
  return { index, url: target.url(), title: await target.title().catch(() => '') };
}

export async function closeOpenChromePage(index) {
  const context = await getRealChromeContext();
  const pages = context.pages().filter((p) => !p.isClosed());
  const target = pages[index];
  if (!target) {
    const err = new Error(`Tab index ${index} not found.`);
    err.statusCode = 404;
    throw err;
  }
  await target.close().catch(() => {});
  return { ok: true, closedIndex: index };
}

export async function disconnectRealChrome() {
  if (cdpBrowser) {
    // Only disconnect our CDP client; do NOT kill the persistent Real Chrome process
    await cdpBrowser.close().catch(() => {});
    cdpBrowser = null;
  }
}
