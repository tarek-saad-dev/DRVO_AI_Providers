import zlib from 'node:zlib';

/**
 * Generates a valid, deterministic 64x64 solid-red + blue-box PNG in memory (zero dependencies)
 * for repeatable Vision tests across all image-capable providers.
 */
function createSyntheticTestPngDataUrl() {
  const width = 64;
  const height = 64;
  const raw = Buffer.alloc((width * 3 + 1) * height);

  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (width * 3 + 1);
    raw[rowStart] = 0; // filter type 0
    for (let x = 0; x < width; x += 1) {
      const px = rowStart + 1 + x * 3;
      const isCenterBox = x >= 16 && x < 48 && y >= 16 && y < 48;
      if (isCenterBox) {
        raw[px] = 20;
        raw[px + 1] = 100;
        raw[px + 2] = 240; // Blue square in center
      } else {
        raw[px] = 230;
        raw[px + 1] = 40;
        raw[px + 2] = 40; // Red background
      }
    }
  }

  function crc32(buf) {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
      crc ^= buf[i];
      for (let j = 0; j < 8; j += 1) {
        crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
      }
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function chunk(type, data) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, 'ascii');
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([len, typeBuf, data, crcBuf]);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const png = Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ]);

  return `data:image/png;base64,${png.toString('base64')}`;
}

export const TEST_IMAGE_DATA_URL = createSyntheticTestPngDataUrl();

// Build a deterministic ~5,500-char long-context document with a buried needle fact
const FILLER_BLOCK =
  'System telemetry logs record routine HTTP health checks, Nginx reverse proxy keepalive pools, ' +
  'Ubuntu 24.04 kernel page cache statistics, and PM2 worker uptime counters across European nodes. ';
export const LONG_CONTEXT_DOC =
  FILLER_BLOCK.repeat(14) +
  '\n[CRITICAL AUDIT RECORD #8841]: The failover threshold for Cluster Orion is exactly 47 milliseconds and the lead engineer code is DRVO-KVM4-ZETA.\n' +
  FILLER_BLOCK.repeat(14);

export const AGENT_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'click',
      description: 'Click an element on the web page by CSS selector',
      parameters: {
        type: 'object',
        properties: {
          selector: { type: 'string', description: 'CSS selector to click' }
        },
        required: ['selector']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'type_text',
      description: 'Type text into an input field',
      parameters: {
        type: 'object',
        properties: {
          selector: { type: 'string' },
          text: { type: 'string' }
        },
        required: ['selector', 'text']
      }
    }
  }
];

/**
 * 11 Standardized Benchmark Cases covering every required capability.
 */
export const BENCHMARK_CASES = [
  {
    id: 'short_qa',
    label: 'Short Q&A',
    category: 'speed',
    timeoutMs: 45000,
    buildRequest: () => ({
      messages: [{ role: 'user', content: 'What is the capital of Egypt? Answer in 2 words only.' }]
    }),
    score: ({ content }) => {
      const t = String(content || '').trim();
      if (!t) return { score: 0, passed: false, note: 'empty' };
      const hasCairo = /cairo|القاهرة/i.test(t);
      const concise = t.split(/\s+/).length <= 8;
      return {
        score: hasCairo ? (concise ? 100 : 85) : 20,
        passed: hasCairo,
        note: hasCairo ? (concise ? 'exact' : 'correct_verbose') : 'wrong'
      };
    }
  },
  {
    id: 'long_answer',
    label: 'Long Structured Answer',
    category: 'throughput',
    timeoutMs: 65000,
    buildRequest: () => ({
      messages: [
        {
          role: 'user',
          content:
            'Explain 5 architectural differences between REST, GraphQL, and gRPC in bullet points (~250 words).'
        }
      ]
    }),
    score: ({ content }) => {
      const t = String(content || '').trim();
      if (!t) return { score: 0, passed: false, note: 'empty' };
      const hasAll = /rest/i.test(t) && /graphql/i.test(t) && /grpc/i.test(t);
      const words = t.split(/\s+/).length;
      const score = (hasAll ? 60 : 20) + Math.min(40, Math.round((words / 160) * 40));
      return { score, passed: hasAll && words >= 80, note: `${words}w` };
    }
  },
  {
    id: 'reasoning_plan',
    label: 'Logical Reasoning & Planning',
    category: 'reasoning',
    timeoutMs: 65000,
    buildRequest: () => ({
      messages: [
        {
          role: 'user',
          content:
            'A server has 16GB RAM. Base OS uses 5.5GB. Each browser worker uses 1.8GB. You must keep at least 4GB free safety margin. What is the maximum whole number of browser workers allowed, and list a 4-step failover plan if one worker crashes?'
        }
      ]
    }),
    score: ({ content }) => {
      const t = String(content || '').trim();
      // Available = 16 - 5.5 - 4 = 6.5GB -> floor(6.5 / 1.8) = 3 workers!
      const correctMath = /\b3\b|ثلاث/.test(t) && !/\b4 workers\b|\b5 workers\b/i.test(t);
      const hasSteps = /(1\.|2\.|3\.|4\.|step 1|step 4|1\)|4\))/is.test(t);
      const score = (correctMath ? 65 : 15) + (hasSteps ? 35 : 10);
      return {
        score,
        passed: correctMath && hasSteps,
        note: `math=${correctMath},steps=${hasSteps}`
      };
    }
  },
  {
    id: 'coding',
    label: 'Code Generation',
    category: 'coding',
    timeoutMs: 65000,
    buildRequest: () => ({
      messages: [
        {
          role: 'user',
          content:
            'Write a clean JavaScript function `retryWithBackoff(fn, maxRetries = 3, baseDelayMs = 100)` that retries an async function with exponential backoff and throws the last error if all retries fail. Return code only.'
        }
      ]
    }),
    score: ({ content }) => {
      const t = String(content || '').trim();
      const hasFn = /retryWithBackoff/.test(t);
      const hasAsync = /async\s+function|async\s*\(/.test(t);
      const hasBackoff = /\*\*|Math\.pow|<</.test(t) || /baseDelayMs\s*\*/.test(t);
      const hasThrow = /throw\s+/.test(t);
      const score = (hasFn ? 25 : 0) + (hasAsync ? 25 : 0) + (hasBackoff ? 25 : 0) + (hasThrow ? 25 : 0);
      return { score, passed: score >= 75, note: `fn=${hasFn},async=${hasAsync},exp=${hasBackoff}` };
    }
  },
  {
    id: 'vision',
    label: 'Vision / Image Analysis',
    category: 'vision',
    requiresImage: true,
    timeoutMs: 65000,
    buildRequest: () => ({
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: 'What two colors and geometric shape do you see in this image? Reply briefly.'
            },
            {
              type: 'image_url',
              image_url: { url: TEST_IMAGE_DATA_URL }
            }
          ]
        }
      ]
    }),
    score: ({ content }) => {
      const t = String(content || '').trim();
      const hasRed = /red|أحمر|حمراء/i.test(t);
      const hasBlue = /blue|أزرق|زرقاء/i.test(t);
      const hasSquare = /square|box|rectangle|مربع|مستطيل/i.test(t);
      const score = (hasRed ? 35 : 0) + (hasBlue ? 35 : 0) + (hasSquare ? 30 : 0);
      return { score, passed: hasRed && hasBlue, note: `red=${hasRed},blue=${hasBlue},sq=${hasSquare}` };
    }
  },
  {
    id: 'structured_json',
    label: 'Strict Structured JSON',
    category: 'structured',
    timeoutMs: 55000,
    buildRequest: () => ({
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'user',
          content:
            'Return a valid JSON object with exact keys: "service" (string = "drvo"), "healthy" (boolean = true), "ports" (array of numbers [3055, 9222]). Output ONLY JSON.'
        }
      ]
    }),
    score: ({ content }) => {
      const raw = String(content || '').trim();
      let parsed = null;
      let cleanJson = false;
      try {
        parsed = JSON.parse(raw);
        cleanJson = true;
      } catch {
        const m = raw.match(/\{[\s\S]*\}/);
        if (m) {
          try {
            parsed = JSON.parse(m[0]);
          } catch {}
        }
      }
      if (!parsed || typeof parsed !== 'object') {
        return { score: 0, passed: false, jsonValid: false, note: 'invalid_json' };
      }
      const okService = parsed.service === 'drvo';
      const okHealthy = parsed.healthy === true;
      const okPorts = Array.isArray(parsed.ports) && parsed.ports.includes(3055) && parsed.ports.includes(9222);
      const score = (cleanJson ? 40 : 20) + (okService ? 20 : 0) + (okHealthy ? 20 : 0) + (okPorts ? 20 : 0);
      return {
        score,
        passed: cleanJson && okService && okHealthy && okPorts,
        jsonValid: cleanJson,
        note: `clean=${cleanJson},schema=${okService && okHealthy && okPorts}`
      };
    }
  },
  {
    id: 'tool_calling',
    label: 'Agent Tool Calling',
    category: 'agent',
    timeoutMs: 55000,
    buildRequest: () => ({
      tools: AGENT_TOOLS,
      tool_choice: 'auto',
      messages: [
        { role: 'system', content: 'You are an autonomous browser agent. Always call the matching tool.' },
        { role: 'user', content: 'Click the checkout button with CSS selector button#checkout-now.' }
      ]
    }),
    score: ({ toolCalls }) => {
      if (!Array.isArray(toolCalls) || toolCalls.length === 0) {
        return { score: 0, passed: false, jsonValid: false, note: 'no_tool_call' };
      }
      const tc = toolCalls[0];
      const nameOk = tc?.function?.name === 'click';
      let args = null;
      try {
        args = JSON.parse(tc?.function?.arguments || '{}');
      } catch {}
      const selOk = Boolean(args && /checkout-now/i.test(String(args.selector || '')));
      const score = (nameOk ? 50 : 0) + (selOk ? 50 : 0);
      return {
        score,
        passed: nameOk && selOk,
        jsonValid: Boolean(args),
        note: `fn=${tc?.function?.name},sel=${args?.selector || 'missing'}`
      };
    }
  },
  {
    id: 'long_context',
    label: 'Long Context Recall (~5.5KB)',
    category: 'context',
    timeoutMs: 65000,
    buildRequest: () => ({
      messages: [
        {
          role: 'user',
          content: `Read the log below and extract ONLY the failover threshold in ms and the lead engineer code:\n\n${LONG_CONTEXT_DOC}`
        }
      ]
    }),
    score: ({ content }) => {
      const t = String(content || '').trim();
      const has47 = /\b47\b/.test(t);
      const hasCode = /DRVO-KVM4-ZETA/i.test(t);
      const score = (has47 ? 50 : 0) + (hasCode ? 50 : 0);
      return { score, passed: has47 && hasCode, note: `47ms=${has47},code=${hasCode}` };
    }
  },
  {
    id: 'multi_turn',
    label: 'Multi-Turn Stateful Context',
    category: 'context',
    isMultiTurn: true,
    timeoutMs: 55000,
    turn1: () => ({
      messages: [
        { role: 'user', content: 'Store this project token in memory: DRVO-ALPHA-731. Reply with OK only.' }
      ]
    }),
    turn2: (turn1Reply) => ({
      messages: [
        { role: 'user', content: 'Store this project token in memory: DRVO-ALPHA-731. Reply with OK only.' },
        { role: 'assistant', content: turn1Reply || 'OK' },
        { role: 'user', content: 'What exact project token did I ask you to store? Reply with the token only.' }
      ]
    }),
    score: ({ content }) => {
      const t = String(content || '').trim();
      const recalled = /DRVO-ALPHA-731/i.test(t);
      return { score: recalled ? 100 : 0, passed: recalled, note: recalled ? 'recalled' : 'forgotten' };
    }
  },
  {
    id: 'streaming',
    label: 'SSE Streaming (TTFT + tok/s)',
    category: 'streaming',
    stream: true,
    timeoutMs: 55000,
    buildRequest: () => ({
      stream: true,
      messages: [
        {
          role: 'user',
          content: 'List 6 benefits of using a circuit breaker pattern in microservices in 6 concise bullet points.'
        }
      ]
    }),
    score: ({ content, chunkCount }) => {
      const t = String(content || '').trim();
      const words = t.split(/\s+/).length;
      const streamed = chunkCount >= 2;
      const ok = words >= 35;
      const score = (ok ? 70 : 20) + (streamed ? 30 : 10);
      return { score, passed: ok, note: `words=${words},chunks=${chunkCount}` };
    }
  },
  {
    id: 'bilingual_ar_en',
    label: 'Arabic + English Technical',
    category: 'arabic',
    timeoutMs: 55000,
    buildRequest: () => ({
      messages: [
        {
          role: 'user',
          content:
            'اشرح باللهجة المصرية المبسطة في 4 نقط الفرق بين Reverse Proxy و Load Balancer مع ذكر مثال بـ Nginx.'
        }
      ]
    }),
    score: ({ content }) => {
      const t = String(content || '').trim();
      const arabicCharCount = (t.match(/[\u0600-\u06FF]/g) || []).length;
      const hasArabic = arabicCharCount >= 25;
      const hasNginx = /nginx/i.test(t);
      const hasTerms = /proxy|بروكسي/i.test(t) && /balancer|توزيع|موازن/i.test(t);
      const score = (hasArabic ? 40 : 0) + (hasNginx ? 30 : 0) + (hasTerms ? 30 : 0);
      return { score, passed: hasArabic && hasNginx, note: `arChars=${arabicCharCount},nginx=${hasNginx}` };
    }
  }
];
