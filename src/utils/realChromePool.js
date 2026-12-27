import { chromium } from 'playwright';
import { env } from '../config/env.js';

/**
 * Manages the dedicated Real Google Chrome instance on Display :20.
 *
 * Key architectural rule (matching Instinct's clean browser behavior):
 * - NEVER keep Playwright CDP attached during Human Takeover ("المتصفح معاك") or status polling!
 * - Status, tab listing, tab focus/close, and opening login URLs use pure lightweight HTTP
 *   calls to http://127.0.0.1:9222/json/* with ZERO WebSocket / Runtime.enable attachment.
 * - Playwright connects lazily via connectOverCDP() ONLY when executing an actual warm-tab prompt,
 *   and disconnects immediately when Human Takeover starts.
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

function cdpBaseUrl() {
  return env.realChromeCdpUrl.replace(/\/+$/, '');
}

async function fetchCdpJson(pathname, { method = 'GET', timeoutMs = 4000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${cdpBaseUrl()}${pathname}`, {
      method,
      signal: controller.signal
    });
    const text = await res.text();
    try {
      return { ok: res.ok, status: res.status, data: JSON.parse(text), text };
    } catch {
      return { ok: res.ok, status: res.status, data: null, text };
    }
  } finally {
    clearTimeout(timer);
  }
}

export async function getRealChromeBrowser() {
  if (!isRealChromeConfigured()) {
    const err = new Error(
      'Real Chrome CDP is not configured. Set REAL_CHROME_CDP_URL=http://127.0.0.1:9222 in .env and run scripts/setup-auth-chrome.sh on the VPS.'
    );
    err.statusCode = 503;
    throw err;
  }

  if (takeoverActive) {
    const err = new Error(
      'Real Chrome is in Human Takeover mode ("المتصفح معاك"). Playwright CDP is intentionally disconnected.'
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

/**
 * Lists open Chrome tabs via pure HTTP /json/list (zero Playwright / DevTools attachment!).
 */
export async function listOpenChromePages() {
  if (!isRealChromeConfigured()) return [];
  try {
    const { ok, data } = await fetchCdpJson('/json/list');
    if (!ok || !Array.isArray(data)) return [];
    const pages = data.filter((t) => t.type === 'page');
    return pages.map((t, index) => ({
      index,
      id: t.id,
      url: t.url || 'about:blank',
      title: t.title || t.url || 'New Tab'
    }));
  } catch {
    return [];
  }
}

export async function focusOpenChromePage(indexOrId) {
  const pages = await listOpenChromePages();
  const target =
    pages.find((p) => p.id === String(indexOrId)) ||
    pages[Number.parseInt(indexOrId, 10)];
  if (!target) {
    const err = new Error(`Tab "${indexOrId}" not found.`);
    err.statusCode = 404;
    throw err;
  }
  await fetchCdpJson(`/json/activate/${encodeURIComponent(target.id)}`);
  return target;
}

export async function closeOpenChromePage(indexOrId) {
  const pages = await listOpenChromePages();
  const target =
    pages.find((p) => p.id === String(indexOrId)) ||
    pages[Number.parseInt(indexOrId, 10)];
  if (!target) {
    const err = new Error(`Tab "${indexOrId}" not found.`);
    err.statusCode = 404;
    throw err;
  }
  await fetchCdpJson(`/json/close/${encodeURIComponent(target.id)}`);
  return { ok: true, closedId: target.id, closedIndex: target.index };
}

/**
 * Starts Human Takeover ("المتصفح معاك"):
 * 1. Immediately disconnects Playwright CDP so ZERO automation hooks are attached to Chrome!
 * 2. Opens or activates the target URL using pure HTTP /json/new or /json/activate.
 */
export async function startHumanTakeover(targetUrl = null) {
  takeoverActive = true;
  takeoverStartedAt = new Date().toISOString();
  takeoverTargetUrl = targetUrl || null;

  // Detach Playwright completely so Chrome is 100% clean for manual sign-in / verification!
  await disconnectRealChrome();

  let openedUrl = null;
  if (isRealChromeConfigured() && targetUrl) {
    try {
      const origin = new URL(targetUrl).origin;
      const pages = await listOpenChromePages();
      const existing = pages.find((p) => {
        try {
          return new URL(p.url).origin === origin;
        } catch {
          return false;
        }
      });

      if (existing) {
        await fetchCdpJson(`/json/activate/${encodeURIComponent(existing.id)}`);
        openedUrl = existing.url;
      } else {
        // Chrome 111+ expects PUT for /json/new?<url> (GET fallback for older builds)
        const encoded = encodeURIComponent(targetUrl);
        let created = await fetchCdpJson(`/json/new?${targetUrl}`, { method: 'PUT' });
        if (!created.ok) {
          created = await fetchCdpJson(`/json/new?${encoded}`, { method: 'PUT' });
        }
        if (created.data?.id) {
          await fetchCdpJson(`/json/activate/${encodeURIComponent(created.data.id)}`);
        }
        openedUrl = created.data?.url || targetUrl;
      }
    } catch (err) {
      lastConnectError = err.message;
    }
  }

  return {
    takeoverActive,
    takeoverStartedAt,
    cdpDetached: !isRealChromeConnected(),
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

/**
 * Probes Real Chrome availability via lightweight HTTP /json/version + /json/list.
 * Does NOT attach Playwright CDP!
 */
export async function probeRealChromeHealth() {
  if (!isRealChromeConfigured()) {
    return {
      configured: false,
      connected: false,
      playwrightAttached: false,
      cdpUrl: null,
      takeoverActive,
      takeoverStartedAt,
      takeoverTargetUrl,
      novncUrl: env.authConsoleNovncUrl || null,
      lastConnectedAt,
      lastConnectError
    };
  }

  let reachable = false;
  let openTabs = 0;
  let browserVersion = null;

  try {
    const ver = await fetchCdpJson('/json/version', { timeoutMs: 3000 });
    if (ver.ok && ver.data) {
      reachable = true;
      browserVersion = ver.data.Browser || null;
      lastConnectError = null;
      const pages = await listOpenChromePages();
      openTabs = pages.length;
    }
  } catch (err) {
    lastConnectError = err.message;
    reachable = false;
  }

  return {
    configured: true,
    connected: reachable,
    playwrightAttached: isRealChromeConnected(),
    browserVersion,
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

export async function disconnectRealChrome() {
  if (cdpBrowser) {
    // Only disconnect our Playwright CDP client; do NOT kill the persistent Real Chrome process
    await cdpBrowser.close().catch(() => {});
    cdpBrowser = null;
  }
}
