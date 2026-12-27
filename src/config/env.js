import 'dotenv/config';

function parseBool(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  return String(value).toLowerCase() === 'true';
}

function parseIntSafe(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export const env = {
  port: parseIntSafe(process.env.PORT, 3000),
  host: process.env.HOST || '0.0.0.0',
  nodeEnv: process.env.NODE_ENV || 'development',
  playwrightHeadless: parseBool(process.env.PLAYWRIGHT_HEADLESS, false),
  defaultTimeoutMs: parseIntSafe(process.env.DEFAULT_TIMEOUT_MS, 45000),
  maxConcurrentJobs: parseIntSafe(process.env.MAX_CONCURRENT_JOBS, 3),
  fallbackOrder: (
    process.env.FALLBACK_ORDER ||
    'groq,cerebras,gemini,openrouter,cloudflare,qwen,claude,mistral,grok,gemini-web,chatgpt,zai,lumo,deepseek,grepkit,brave,talkai,easemate,iask,deepai'
  )
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
  maxImageSizeMb: parseIntSafe(process.env.MAX_IMAGE_SIZE_MB, 20),
  jsonBodyLimit: process.env.JSON_BODY_LIMIT || '25mb',
  deepseekSessionPath: process.env.DEEPSEEK_SESSION_PATH || 'data/deepseek-session.json',
  deepseekSessionBase64: process.env.DEEPSEEK_SESSION_BASE64 || '',
  deepseekEmail: process.env.DEEPSEEK_EMAIL || '',
  deepseekPassword: process.env.DEEPSEEK_PASSWORD || '',
  qwenSessionPath: process.env.QWEN_SESSION_PATH || 'data/qwen-session.json',
  qwenSessionBase64: process.env.QWEN_SESSION_BASE64 || '',

  // Circuit Breaker tuning
  circuitFailureThreshold: parseIntSafe(process.env.CIRCUIT_FAILURE_THRESHOLD, 2),
  circuitCooldownMs: parseIntSafe(process.env.CIRCUIT_COOLDOWN_MS, 300000),

  // Tier 2: Dedicated Real Chrome (CDP) + Warm Tab Pool + Admin Auth Console (noVNC)
  realChromeCdpUrl: (process.env.REAL_CHROME_CDP_URL || '').trim(),
  warmTabEnabled: parseBool(
    process.env.WARM_TAB_ENABLED,
    Boolean((process.env.REAL_CHROME_CDP_URL || '').trim())
  ),
  warmTabMaxTurns: parseIntSafe(process.env.WARM_TAB_MAX_TURNS, 25),
  warmTabMaxAgeMinutes: parseIntSafe(process.env.WARM_TAB_MAX_AGE_MINUTES, 60),
  warmTabProviders: (
    process.env.WARM_TAB_PROVIDERS || 'qwen,deepseek,mistral,claude,grok,gemini-web,chatgpt'
  )
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
  authConsoleToken: (process.env.AUTH_CONSOLE_TOKEN || '').trim(),
  authConsoleNovncUrl: (process.env.AUTH_CONSOLE_NOVNC_URL || '').trim(),

  // Optional Free-Tier Official API keys (zero-browser, <1s responses when set)
  groqApiKey: process.env.GROQ_API_KEY || '',
  groqModel: process.env.GROQ_MODEL || 'llama-3.1-8b-instant',
  cerebrasApiKey: process.env.CEREBRAS_API_KEY || '',
  cerebrasModel: process.env.CEREBRAS_MODEL || 'llama-3.3-70b',
  geminiApiKey: process.env.GEMINI_API_KEY || '',
  geminiModel: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
  openrouterApiKey: process.env.OPENROUTER_API_KEY || '',
  openrouterModel: process.env.OPENROUTER_MODEL || 'openrouter/free',
  cloudflareApiKey: process.env.CLOUDFLARE_API_KEY || '',
  cloudflareAccountId: process.env.CLOUDFLARE_ACCOUNT_ID || '',
  cloudflareModel: process.env.CLOUDFLARE_MODEL || '@cf/meta/llama-3.3-70b-instruct-fp8-fast'
};
