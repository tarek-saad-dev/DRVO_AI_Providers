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
    order: ['gemini', 'chatgpt', 'lumo', 'groq', 'openrouter', 'deepseek', 'talkai', 'easemate', 'grepkit', 'iask', 'deepai']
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
    order: ['gemini', 'chatgpt', 'deepseek', 'grepkit', 'talkai', 'easemate']
  },
  arabic: {
    id: 'arabic',
    label: '✍️ كتابة ومحادثة عربية (Arabic)',
    description: 'أفضل الموديلات في الصياغة العربية والمصرية الطبيعية',
    order: ['chatgpt', 'lumo', 'gemini', 'zai', 'groq', 'deepseek', 'talkai', 'easemate', 'openrouter', 'deepai']
  },
  fast: {
    id: 'fast',
    label: '⚡ أسرع رد ممكن (Fast)',
    description: 'أسرع الموديلات استجابة (أقل من 3 ثواني عبر APIs ثم أسرع DOM)',
    order: ['groq', 'cerebras', 'gemini', 'cloudflare', 'openrouter', 'talkai', 'easemate', 'chatgpt', 'deepai']
  }
};
