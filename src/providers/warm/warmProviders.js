import {
  isWarmProviderEnabled,
  registerWarmProviderConfig,
  runWarmTabPrompt
} from '../../utils/warmTabPool.js';
import { isTakeoverActive } from '../../utils/realChromePool.js';
import { SELECTORS as CHATGPT_SELECTORS } from '../chatgpt/selectors.js';
import { SELECTORS as DEEPSEEK_SELECTORS } from '../deepseek/selectors.js';
import { SELECTORS as QWEN_SELECTORS } from '../qwen/selectors.js';

const COMMON_CHALLENGES = [
  'iframe[src*="challenges.cloudflare.com"]',
  'iframe[src*="captcha"]',
  'input[name="cf-turnstile-response"]',
  '[class*="captcha"]',
  'text=Verify you are human'
];

export const WARM_PROVIDER_CONFIGS = {
  qwen: {
    name: 'qwen',
    label: 'Qwen Chat (Warm)',
    url: 'https://chat.qwen.ai/',
    supportsImages: true,
    webSearch: false,
    speedTier: 'fast',
    strengths: 'قوي جداً في البرمجة والعربي وتحليل الصور (Qwen 3.7-Plus) بسرعة Warm Tab',
    notes: 'يعمل عبر Real Chrome Warm Tab أو جلسة data/qwen-session.json',
    loginUrlPattern: /\/auth|\/login|\/signin/i,
    rateLimitPattern: /usage limit|too many requests|try again later|rate limit/i,
    selectors: {
      promptInput: QWEN_SELECTORS.promptInput,
      fileInput: QWEN_SELECTORS.fileInput,
      sendButton: QWEN_SELECTORS.sendButton,
      stopButton: QWEN_SELECTORS.stopButton,
      assistantMessage: [
        ...QWEN_SELECTORS.assistantMessage,
        '[class*="response-message"] .markdown-body',
        '.message-content'
      ],
      thinkingBlock: QWEN_SELECTORS.thinkingBlock,
      completionIndicator: QWEN_SELECTORS.completionIndicator,
      newChatButton: [
        'button[aria-label*="New Chat" i]',
        'a[href="/"]',
        'button:has-text("New Chat")',
        '[class*="new-chat"]'
      ],
      loginWall: ['button:has-text("Log in")', 'button:has-text("Sign in")'],
      challenge: [...QWEN_SELECTORS.challenge, ...COMMON_CHALLENGES]
    }
  },

  claude: {
    name: 'claude',
    label: 'Claude (Warm)',
    url: 'https://claude.ai/new',
    supportsImages: true,
    webSearch: true,
    speedTier: 'fast',
    strengths: 'أقوى موديل في التخطيط المعماري والبرمجة والتحليل العميق (role:agent-plan)',
    notes: 'يعمل عبر Real Chrome Warm Tab (سجّل دخولك مرة واحدة من Auth Console)',
    loginUrlPattern: /\/login|\/signup/i,
    rateLimitPattern: /message limit|reached your limit|try again at|rate limit/i,
    selectors: {
      promptInput: [
        'div[contenteditable="true"].ProseMirror',
        'div[contenteditable="true"][aria-label*="Claude" i]',
        'div[contenteditable="true"][role="textbox"]',
        'fieldset div[contenteditable="true"]'
      ],
      fileInput: ['input[type="file"]'],
      sendButton: [
        'button[aria-label="Send message" i]',
        'button[aria-label*="Send" i]',
        'fieldset button[type="button"]:has(svg)'
      ],
      stopButton: ['button[aria-label="Stop response" i]', 'button[aria-label*="Stop" i]'],
      assistantMessage: [
        '.font-claude-response',
        '.font-claude-message',
        '[data-test-render-count] .standard-markdown',
        'div[data-is-streaming] .grid-cols-1'
      ],
      thinkingBlock: ['[data-testid="thinking-block"]', '[class*="thinking"]'],
      completionIndicator: [
        'button[aria-label="Copy" i]',
        'button[data-testid="action-bar-copy"]'
      ],
      newChatButton: [
        'a[href="/new"]',
        'button[aria-label*="New chat" i]',
        'a[aria-label*="New chat" i]'
      ],
      loginWall: ['button:has-text("Continue with Google")', 'input[name="email"]'],
      challenge: COMMON_CHALLENGES
    }
  },

  mistral: {
    name: 'mistral',
    label: 'Mistral Le Chat (Warm)',
    url: 'https://chat.mistral.ai/chat',
    supportsImages: true,
    webSearch: true,
    speedTier: 'ultra-fast',
    strengths: 'توليد فائق السرعة (~1000 tok/s) وممتاز للبرمجة وخطوات Agent Act',
    notes: 'يعمل عبر Real Chrome Warm Tab (سجّل دخولك مرة واحدة من Auth Console)',
    loginUrlPattern: /auth\.mistral\.ai|\/login/i,
    rateLimitPattern: /rate limit|too many requests|limit reached/i,
    selectors: {
      promptInput: [
        'div.ProseMirror[contenteditable="true"]',
        'textarea[placeholder*="Ask" i]',
        'textarea[placeholder*="اسأل"]',
        'div[contenteditable="true"][role="textbox"]',
        'textarea'
      ],
      fileInput: ['input[type="file"]'],
      sendButton: [
        'button[type="submit"][aria-label*="Send" i]',
        'button[aria-label*="Send" i]',
        'button[aria-label*="إرسال"]',
        'form button[type="submit"]'
      ],
      stopButton: [
        'button[aria-label*="Stop" i]',
        'button[aria-label*="إيقاف"]',
        'button[aria-label*="توقف"]'
      ],
      assistantMessage: [
        '[data-message-author-role="assistant"] .prose',
        '[data-message-author-role="assistant"] [data-testid="text-message-part"]',
        '[data-message-author-role="assistant"]',
        '.prose.markdown-body',
        'article .prose'
      ],
      thinkingBlock: ['details', '[class*="thought"]', '[class*="thinking"]'],
      completionIndicator: [
        'button[aria-label*="Copy" i]',
        'button[aria-label*="نسخ"]'
      ],
      newChatButton: [
        'a[href="/chat"]',
        'button[aria-label*="New chat" i]',
        'a:has-text("New chat")',
        'a:has-text("محادثة جديدة")'
      ],
      loginWall: ['button:has-text("Sign in")', 'a[href*="auth.mistral.ai"]'],
      challenge: COMMON_CHALLENGES
    }
  },

  grok: {
    name: 'grok',
    label: 'Grok (Warm)',
    url: 'https://grok.com/',
    supportsImages: true,
    webSearch: true,
    speedTier: 'fast',
    strengths: 'ذكاء قوي + بحث ويب حي (X & Web) وسريع في التحليل والأخبار',
    notes: 'يعمل عبر Real Chrome Warm Tab (سجّل دخولك مرة واحدة من Auth Console)',
    loginUrlPattern: /accounts\.x\.ai|\/sign-in|\/login/i,
    rateLimitPattern: /rate limit|reached your limit|upgrade to supergrok/i,
    selectors: {
      promptInput: [
        'div[contenteditable="true"].ProseMirror',
        'textarea[aria-label*="Ask" i]',
        'textarea',
        'div[contenteditable="true"]'
      ],
      fileInput: ['input[type="file"]'],
      sendButton: [
        'button[type="submit"][aria-label*="Submit" i]',
        'button[aria-label*="Send" i]',
        'button[type="submit"]'
      ],
      stopButton: ['button[aria-label*="Stop" i]'],
      assistantMessage: [
        '.message-bubble .response-content-markdown',
        '.response-content-markdown',
        '[class*="markdown"]'
      ],
      thinkingBlock: ['[class*="thinking"]', 'details'],
      completionIndicator: ['button[aria-label*="Copy" i]'],
      newChatButton: [
        'a[href="/"]',
        'button[aria-label*="New chat" i]',
        'a[aria-label*="New chat" i]'
      ],
      loginWall: ['button:has-text("Sign in")', 'a:has-text("Sign in")'],
      challenge: COMMON_CHALLENGES
    }
  },

  'gemini-web': {
    name: 'gemini-web',
    label: 'Gemini Web (Warm)',
    url: 'https://gemini.google.com/app',
    supportsImages: true,
    webSearch: true,
    speedTier: 'fast',
    strengths: 'نماذج Gemini Pro Web بدون حد API يومي + تحليل صور ممتاز + بحث Google',
    notes: 'يعمل عبر Real Chrome Warm Tab (سجّل دخولك بحساب Google من Auth Console)',
    loginUrlPattern: /accounts\.google\.com/i,
    rateLimitPattern: /reached your limit|something went wrong|try again later/i,
    selectors: {
      promptInput: [
        'div.ql-editor[contenteditable="true"]',
        'rich-textarea div[contenteditable="true"]',
        'div[role="textbox"][aria-label*="prompt" i]'
      ],
      fileInput: ['input[type="file"]'],
      sendButton: [
        'button.send-button',
        'button[aria-label*="Send message" i]',
        'button[aria-label*="Send" i]'
      ],
      stopButton: ['button[aria-label*="Stop" i]', 'button.stop-button'],
      assistantMessage: [
        'model-response message-content .markdown',
        'message-content .markdown-main-panel',
        'model-response .response-container-content'
      ],
      thinkingBlock: ['model-thoughts', '[class*="thoughts"]'],
      completionIndicator: [
        'button[aria-label*="Copy" i]',
        'message-actions button'
      ],
      newChatButton: [
        'a[href="/app"]',
        'button[aria-label*="New chat" i]',
        '[data-test-id="new-chat-button"]'
      ],
      loginWall: ['a:has-text("Sign in")'],
      challenge: COMMON_CHALLENGES
    }
  },

  deepseek: {
    name: 'deepseek',
    label: 'DeepSeek (Warm)',
    url: 'https://chat.deepseek.com/',
    supportsImages: true,
    webSearch: false,
    speedTier: 'fast',
    strengths: 'قوي جداً في البرمجة والتحليل العميق بسرعة Warm Tab',
    notes: 'يستخدم Real Chrome Warm Tab تلقائياً عند الاتصال وإلا يرجع لجلسة Playwright',
    loginUrlPattern: /\/sign_in/i,
    rateLimitPattern: /server is busy|too many requests|rate limit/i,
    selectors: {
      promptInput: DEEPSEEK_SELECTORS.promptInput,
      fileInput: DEEPSEEK_SELECTORS.fileInput,
      sendButton: DEEPSEEK_SELECTORS.sendButton,
      stopButton: ['div[role="button"] svg rect', 'button[aria-label*="Stop" i]'],
      assistantMessage: DEEPSEEK_SELECTORS.assistantMessage,
      thinkingBlock: ['[class*="think"]', '[class*="reason"]'],
      completionIndicator: ['div.ds-icon-button[aria-label*="Copy" i]'],
      newChatButton: [
        'div:has-text("New chat"):visible',
        'button:has-text("New chat")',
        'a[href="/"]'
      ],
      loginWall: DEEPSEEK_SELECTORS.loginEmailInput,
      challenge: COMMON_CHALLENGES
    }
  },

  chatgpt: {
    name: 'chatgpt',
    label: 'ChatGPT (Warm)',
    url: 'https://chatgpt.com/',
    supportsImages: true,
    webSearch: true,
    speedTier: 'fast',
    strengths: 'جودة ممتازة بالعربي والكود والصور بسرعة Warm Tab',
    notes: 'يستخدم Real Chrome Warm Tab تلقائياً عند الاتصال وإلا يرجع لـ Guest Playwright',
    loginUrlPattern: /auth\.openai\.com/i,
    rateLimitPattern: /you've reached|limit for gpt|too many requests/i,
    selectors: {
      promptInput: ['#prompt-textarea', ...CHATGPT_SELECTORS.promptInput],
      fileInput: ['input[type="file"]', ...CHATGPT_SELECTORS.imageFileInput],
      sendButton: [
        'button[data-testid="send-button"]',
        'button[aria-label*="إرسال"]',
        ...CHATGPT_SELECTORS.sendButton
      ],
      stopButton: [
        'button[data-testid="stop-button"]',
        'button[aria-label*="إيقاف"]',
        ...CHATGPT_SELECTORS.stopButton
      ],
      assistantMessage: [
        '[data-message-author-role="assistant"] .markdown',
        ...CHATGPT_SELECTORS.assistantMessage
      ],
      thinkingBlock: [],
      completionIndicator: [
        'button[data-testid="copy-turn-action-button"]',
        'button[aria-label="Copy" i]',
        'button[aria-label*="نسخ"]'
      ],
      newChatButton: [
        'a[data-testid="create-new-chat-button"]',
        'button[aria-label*="New chat" i]',
        'a[aria-label*="محادثة جديدة"]',
        'button[aria-label*="محادثة جديدة"]',
        'a[href="/"]'
      ],
      optionalDismiss: [
        'button[aria-label="المتابعة"]',
        'button:has-text("المتابعة")',
        'button:has-text("قبول الكل")',
        'button:has-text("رفض غير الضروري")',
        'button:has-text("البقاء مسجّل الخروج")',
        'a:has-text("البقاء مسجّل الخروج")',
        'button:has-text("Accept all")',
        'button:has-text("Reject non-essential")',
        ...CHATGPT_SELECTORS.optionalDismiss
      ],
      loginWall: [],
      challenge: COMMON_CHALLENGES
    }
  }
};

// Register all warm provider definitions at module load
for (const config of Object.values(WARM_PROVIDER_CONFIGS)) {
  registerWarmProviderConfig(config);
}

/**
 * Builds provider registry entries for the Real-Chrome-exclusive authenticated giants
 * (claude, mistral, grok, gemini-web). They automatically become available once
 * REAL_CHROME_CDP_URL is configured.
 */
export function buildWarmOnlyProviders() {
  const names = ['claude', 'mistral', 'grok', 'gemini-web'];
  const registry = {};

  for (const name of names) {
    const cfg = WARM_PROVIDER_CONFIGS[name];
    registry[name] = {
      name,
      transport: 'warm-dom',
      supportsImages: cfg.supportsImages,
      isAvailable: () => isWarmProviderEnabled(name) && !isTakeoverActive(),
      run: (payload) => runWarmTabPrompt(name, payload)
    };
  }

  return registry;
}

/**
 * Hybrid runner helper (V3):
 * Prefers Real Chrome Warm Tab when enabled & not in takeover.
 * Only falls back to slow Playwright CFT if Real Chrome CDP itself is unreachable or in takeover —
 * NEVER falls back on normal site timeout/rate-limit (prevents 100s+ cascading fallback storms!).
 */
export async function runHybridDomProvider(providerName, payload, fallbackRunner) {
  if (isWarmProviderEnabled(providerName) && !isTakeoverActive()) {
    try {
      return await runWarmTabPrompt(providerName, payload);
    } catch (warmErr) {
      const isCdpDown = /Failed to connect to Real Chrome CDP|Human Takeover|not configured/i.test(
        String(warmErr?.message || '')
      );
      if (isCdpDown && typeof fallbackRunner === 'function') {
        const fallbackResult = await fallbackRunner(payload);
        return {
          ...fallbackResult,
          warmFallbackNote: warmErr.message
        };
      }
      throw warmErr;
    }
  }
  return fallbackRunner(payload);
}
