/**
 * Role-Based Routing Registry for DRVO_AI_Providers.
 * Each role defines a prioritized fallback order ranked by real-world strengths
 * observed in live benchmarks.
 */
export const ROLES = {
  coding: {
    id: 'coding',
    label: '💻 برمجة وكود (Coding)',
    description: 'أفضل الموديلات لكتابة الكود الكامل وتصحيح الأخطاء بدون تقطيع',
    order: ['gemini', 'chatgpt', 'lumo', 'groq', 'openrouter', 'deepseek', 'qwen', 'talkai', 'easemate', 'grepkit', 'iask', 'deepai']
  },
  research: {
    id: 'research',
    label: '🌐 بحث ومعلومات حديثة (Research)',
    description: 'أفضل الموديلات للبحث الحي والمصادر والمعلومات الحديثة',
    order: ['brave', 'iask', 'chatgpt', 'gemini', 'lumo', 'talkai', 'easemate', 'openrouter']
  },
  vision: {
    id: 'vision',
    label: '🖼️ تحليل الصور والملفات (Vision)',
    description: 'الموديلات التي تدعم رفع الصور وتحليلها بدقة',
    order: ['gemini', 'chatgpt', 'qwen', 'deepseek', 'grepkit', 'talkai', 'easemate']
  },
  arabic: {
    id: 'arabic',
    label: '✍️ كتابة ومحادثة عربية (Arabic)',
    description: 'أفضل الموديلات في الصياغة العربية والمصرية الطبيعية',
    order: ['chatgpt', 'lumo', 'gemini', 'zai', 'groq', 'deepseek', 'qwen', 'talkai', 'easemate', 'openrouter', 'deepai']
  },
  fast: {
    id: 'fast',
    label: '⚡ أسرع رد ممكن (Fast)',
    description: 'أسرع الموديلات استجابة (أقل من 3 ثواني عبر APIs ثم أسرع DOM)',
    order: ['groq', 'cerebras', 'gemini', 'cloudflare', 'openrouter', 'talkai', 'easemate', 'chatgpt', 'deepai']
  },

  // --- Instinct Autonomous Agent Roles (Ranked by Live V3 Benchmark Evidence) ---
  'agent-act': {
    id: 'agent-act',
    label: '🤖 Agent Act (خطوات سريعة < 2s)',
    description: 'قرارات Click/Type السريعة داخل Instinct Agent Loop (100% Tool Calling)',
    order: ['gemini', 'groq', 'cerebras', 'deepseek', 'gemini-web', 'chatgpt', 'openrouter', 'talkai', 'deepai']
  },
  'agent-vision': {
    id: 'agent-vision',
    label: '👁️ Agent Vision (تحليل الشاشة)',
    description: 'تحليل Screenshots وتحديد العناصر بدقة بصرية عالية لـ Instinct (100% Vision)',
    order: ['gemini', 'deepseek', 'gemini-web', 'chatgpt', 'claude', 'qwen', 'grepkit', 'talkai']
  },
  'agent-plan': {
    id: 'agent-plan',
    label: '🧠 Agent Plan (تخطيط واستنتاج عميق)',
    description: 'تخطيط المهام المعقدة والبرمجة العميقة وحفظ السياق في Instinct',
    order: ['deepseek', 'gemini', 'gemini-web', 'chatgpt', 'claude', 'qwen', 'groq', 'lumo', 'openrouter']
  },
  'agent-research': {
    id: 'agent-research',
    label: '🔎 Agent Research (بحث ويب حي)',
    description: 'جمع معلومات حديثة من الويب دون استهلاك متصفح Instinct',
    order: ['brave', 'gemini-web', 'chatgpt', 'iask', 'grok', 'gemini', 'lumo']
  },
  'agent-extract': {
    id: 'agent-extract',
    label: '📦 Agent Extract (HTML/JSON نظيف)',
    description: 'استخراج البيانات وتحويل النصوص و HTML إلى JSON منظم بسرعة (100% JSON)',
    order: ['groq', 'gemini', 'cerebras', 'deepseek', 'deepai', 'gemini-web', 'cloudflare', 'lumo', 'qwen']
  }
};

/**
 * Lightweight zero-latency heuristic classifier for role="smart".
 */
export function detectSmartRole({ message = '', hasImage = false }) {
  if (hasImage) return 'vision';

  const text = String(message || '').trim();
  const lower = text.toLowerCase();

  // Coding / technical signals
  if (
    /```|\b(html|css|javascript|typescript|python|react|node\.?js|express|sql|api|docker|nginx|git|bug|error|function|class|regex|json|php|laravel|flutter|dart)\b|كود|برمج|دالة|موقع|ويبسايت|تطبيق|سيرفر|قاعدة بيانات|باك اند|فرونت اند/i.test(
      text
    )
  ) {
    return 'coding';
  }

  // Live research / current events / factual lookup signals
  if (
    /\b(latest|today|2025|2026|2027|news|price|weather|stock|compare|search|source|who won|current)\b|أخبار|سعر|اليوم|النهارده|أحدث|ابحث|مصدر|مقارنة أسعار|الطقس/i.test(
      lower
    )
  ) {
    return 'research';
  }

  // Short / quick questions -> fast
  if (text.length <= 60) {
    return 'fast';
  }

  // Arabic long-form prose -> arabic
  if (/[\u0600-\u06FF]/.test(text)) {
    return 'arabic';
  }

  return 'fast';
}
