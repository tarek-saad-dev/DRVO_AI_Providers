import { env } from '../config/env.js';
import { ROLES } from '../config/roles.js';
import { getProvidersRegistry } from '../routes/unified.routes.js';
import { recordProviderMetric } from './metrics.service.js';

export const PIPELINE_PRESETS = {
  research_then_write: {
    id: 'research_then_write',
    label: '🔍 بحث حي ← ✍️ صياغة نهائية',
    description: 'المرحلة 1 تبحث على الويب الحي (Brave/iAsk)، والمرحلة 2 تصيغ إجابة عربية/تقنية منظمة وموثقة.'
  },
  draft_and_refine: {
    id: 'draft_and_refine',
    label: '💻 مسودة أولى ← 🔧 مراجعة وتحسين',
    description: 'المرحلة 1 تكتب الحل أو الكود، والمرحلة 2 بموديل مختلف تراجعه وتصلّح الأخطاء وتطوّره.'
  },
  consensus: {
    id: 'consensus',
    label: '🧠 إجماع 3 موديلات ← 💎 دمج أفضل إجابة',
    description: 'يبعت سؤالك لـ 3 موديلات بالتوازي ثم يدمج أفضل ما في كل رد في إجابة واحدة نهائية.'
  },
  custom: {
    id: 'custom',
    label: '🛠️ Pipeline مخصصة (Custom Chain)',
    description: 'اختر بنفسك الموديل والدور والتعليمات لكل مرحلة بالتسلسل.'
  }
};

async function runByRoleOrProvider({ role, provider, message, excludeProviders = [], timeoutMs }) {
  const providers = getProvidersRegistry();
  const started = Date.now();

  if (provider && providers[provider] && providers[provider].isAvailable()) {
    const res = await providers[provider].run({
      message,
      submit: true,
      headless: env.playwrightHeadless,
      timeoutMs
    });
    return {
      ...res,
      durationSec: Number(((Date.now() - started) / 1000).toFixed(1))
    };
  }

  const order = (role && ROLES[role] ? ROLES[role].order : env.fallbackOrder).filter(
    (name) => !excludeProviders.includes(name)
  );

  const candidates = order
    .map((name) => providers[name])
    .filter((p) => p && p.isAvailable());

  let lastErr = new Error('No available providers for this pipeline stage.');
  for (const p of candidates) {
    try {
      const res = await p.run({
        message,
        submit: true,
        headless: env.playwrightHeadless,
        timeoutMs
      });
      if (res.reply && res.reply.trim().length > 0) {
        return {
          ...res,
          durationSec: Number(((Date.now() - started) / 1000).toFixed(1))
        };
      }
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}

export async function executePipeline({
  preset = 'draft_and_refine',
  message,
  stages: customStages = [],
  timeoutMs = 90000
}) {
  const totalStart = Date.now();
  const stages = [];

  if (preset === 'custom') {
    if (!Array.isArray(customStages) || customStages.length === 0) {
      const err = new Error('Preset "custom" requires a non-empty "stages" array.');
      err.statusCode = 400;
      throw err;
    }

    let prevOutput = '';
    for (let i = 0; i < customStages.length; i += 1) {
      const cfg = customStages[i] || {};
      const stagePrompt = cfg.instruction
        ? `${cfg.instruction}\n\nUser Prompt:\n${message}${prevOutput ? `\n\nPrevious Stage Output:\n${prevOutput}` : ''}`
        : prevOutput
          ? `Improve and build upon the previous output for the user's request.\n\nUser Prompt:\n${message}\n\nPrevious Stage Output:\n${prevOutput}`
          : message;

      const sStart = Date.now();
      const res = await runByRoleOrProvider({
        role: cfg.role || undefined,
        provider: cfg.provider && cfg.provider !== 'auto' ? cfg.provider : undefined,
        message: stagePrompt,
        timeoutMs
      });

      recordProviderMetric({
        provider: res.provider,
        ok: Boolean(res.reply),
        durationMs: Date.now() - sStart,
        chars: res.reply ? res.reply.length : 0
      });

      prevOutput = res.reply || prevOutput;
      stages.push({
        stage: i + 1,
        name: cfg.name || `Stage ${i + 1}`,
        role: cfg.role || cfg.provider || 'auto',
        provider: res.provider,
        durationSec: res.durationSec,
        reply: res.reply
      });
    }

    return {
      ok: true,
      preset: 'custom',
      totalDurationSec: Number(((Date.now() - totalStart) / 1000).toFixed(1)),
      stages,
      finalReply: prevOutput
    };
  }

  if (preset === 'research_then_write') {
    // Stage 1: Live Web Research
    const s1 = await runByRoleOrProvider({
      role: 'research',
      message: `Search and gather accurate, up-to-date facts and key points about:\n\n${message}`,
      timeoutMs
    });
    stages.push({
      stage: 1,
      name: 'Live Web Research',
      role: 'research',
      provider: s1.provider,
      durationSec: s1.durationSec,
      reply: s1.reply
    });

    // Stage 2: Clean synthesis in the user's language
    const s2 = await runByRoleOrProvider({
      role: 'fast',
      excludeProviders: [s1.provider],
      message: `Using the live research notes below, write a clear, accurate, well-structured final answer in the same language as the user's question.\n\nUser Question:\n${message}\n\nResearch Notes (from ${s1.provider}):\n${s1.reply}`,
      timeoutMs
    });
    stages.push({
      stage: 2,
      name: 'Final Synthesis & Writing',
      role: 'fast',
      provider: s2.provider,
      durationSec: s2.durationSec,
      reply: s2.reply
    });

    return {
      ok: true,
      preset,
      totalDurationSec: Number(((Date.now() - totalStart) / 1000).toFixed(1)),
      stages,
      finalReply: s2.reply
    };
  }

  if (preset === 'draft_and_refine') {
    // Stage 1: Initial draft
    const s1 = await runByRoleOrProvider({
      role: 'coding',
      message,
      timeoutMs
    });
    stages.push({
      stage: 1,
      name: 'Initial Draft',
      role: 'coding',
      provider: s1.provider,
      durationSec: s1.durationSec,
      reply: s1.reply
    });

    // Stage 2: Peer Review & Refinement by a DIFFERENT provider
    const s2 = await runByRoleOrProvider({
      role: 'fast',
      excludeProviders: [s1.provider],
      message: `You are an expert reviewer. Review the draft answer below for the user's request, fix any bugs, edge cases, or missing details, and output an improved, complete final answer in the same language as the user.\n\nUser Request:\n${message}\n\nDraft Answer (by ${s1.provider}):\n${s1.reply}`,
      timeoutMs
    });
    stages.push({
      stage: 2,
      name: 'Peer Review & Refinement',
      role: 'fast',
      provider: s2.provider,
      durationSec: s2.durationSec,
      reply: s2.reply
    });

    return {
      ok: true,
      preset,
      totalDurationSec: Number(((Date.now() - totalStart) / 1000).toFixed(1)),
      stages,
      finalReply: s2.reply
    };
  }

  if (preset === 'consensus') {
    const providers = getProvidersRegistry();
    const fanOutPool = ['groq', 'gemini', 'openrouter', 'chatgpt', 'lumo', 'zai']
      .filter((name) => providers[name]?.isAvailable())
      .slice(0, 3);

    const parallelResults = await Promise.all(
      fanOutPool.map(async (name, idx) => {
        try {
          const r = await runByRoleOrProvider({ provider: name, message, timeoutMs });
          return {
            stage: idx + 1,
            name: `Candidate #${idx + 1}`,
            role: 'candidate',
            provider: r.provider,
            durationSec: r.durationSec,
            ok: true,
            reply: r.reply
          };
        } catch (err) {
          return {
            stage: idx + 1,
            name: `Candidate #${idx + 1}`,
            role: 'candidate',
            provider: name,
            durationSec: 0,
            ok: false,
            error: err.message,
            reply: null
          };
        }
      })
    );

    stages.push(...parallelResults);
    const validAnswers = parallelResults.filter((r) => r.ok && r.reply);

    if (validAnswers.length === 0) {
      const err = new Error('All consensus candidate models failed.');
      err.statusCode = 503;
      throw err;
    }

    const combinedPrompt = [
      'You are a senior synthesizer. Combine the strongest, most accurate parts of the candidate answers below into ONE clean, comprehensive final answer in the same language as the user.',
      `\nUser Question:\n${message}\n`,
      ...validAnswers.map((a) => `--- Answer from ${a.provider} ---\n${a.reply}\n`)
    ].join('\n');

    const synth = await runByRoleOrProvider({
      role: 'fast',
      message: combinedPrompt,
      timeoutMs
    });

    stages.push({
      stage: stages.length + 1,
      name: 'Final Consensus Synthesizer',
      role: 'synthesizer',
      provider: synth.provider,
      durationSec: synth.durationSec,
      reply: synth.reply
    });

    return {
      ok: true,
      preset,
      totalDurationSec: Number(((Date.now() - totalStart) / 1000).toFixed(1)),
      stages,
      finalReply: synth.reply
    };
  }

  const err = new Error(
    `Unknown pipeline preset "${preset}". Supported: ${Object.keys(PIPELINE_PRESETS).join(', ')}.`
  );
  err.statusCode = 400;
  throw err;
}
