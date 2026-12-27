# Connecting `Instinct` to `DRVO_AI_Providers` (OpenAI-Compatible Gateway)

`DRVO_AI_Providers` exposes a drop-in OpenAI-compatible inference gateway on localhost (`http://127.0.0.1:3055/v1`) with:
- **Zero-network localhost latency** between Plane B (`Instinct`) and Plane A (`DRVO_AI_Providers`).
- **Agent-Specific Roles** (`role:agent-act`, `role:agent-vision`, `role:agent-plan`, `role:agent-research`, `role:agent-extract`).
- **Stateful Conversation Tabs (`X-Session-Id`)** so multi-step agent loops keep their context inside Warm Tabs without resending the full prompt history.
- **Automatic Tool-Calling & JSON Repair Shim** (when routing to DOM models like Qwen/Claude/ChatGPT/DeepSeek, malformed JSON is auto-repaired via Groq in ~0.4s and returned as standard `choices[0].message.tool_calls`).
- **Real-Time SSE Streaming (`stream: true`)** + **Circuit Breaker Failover**.

---

## 1. Node.js / TypeScript (`openai` SDK)

```js
import OpenAI from 'openai';

const ai = new OpenAI({
  baseURL: 'http://127.0.0.1:3055/v1',
  apiKey: 'drvo-local' // any non-empty string
});

// Example A: Fast browser action decision (< 2s) with Tool Calling
const actRes = await ai.chat.completions.create(
  {
    model: 'role:agent-act',
    messages: [
      { role: 'system', content: 'You control a browser. Decide the next single click or type action.' },
      { role: 'user', content: 'DOM shows button#login-btn "Sign In". Click it.' }
    ],
    tools: [
      {
        type: 'function',
        function: {
          name: 'click',
          description: 'Click an element by CSS selector',
          parameters: {
            type: 'object',
            properties: { selector: { type: 'string' } },
            required: ['selector']
          }
        }
      }
    ]
  },
  {
    headers: { 'X-Session-Id': 'instinct-task-42' }
  }
);

console.log(actRes.choices[0].message.tool_calls);
```

### Example B: Vision Screenshot Analysis (`role:agent-vision`)
```js
const visionRes = await ai.chat.completions.create({
  model: 'role:agent-vision',
  messages: [
    {
      role: 'user',
      content: [
        { type: 'text', text: 'Where is the checkout button? Return JSON {x, y, label}.' },
        { type: 'image_url', image_url: { url: `data:image/png;base64,${screenshotBase64}` } }
      ]
    }
  ],
  response_format: { type: 'json_object' }
});
```

### Example C: Deep Multi-Step Planning with Streaming (`role:agent-plan`)
```js
const stream = await ai.chat.completions.create(
  {
    model: 'role:agent-plan',
    stream: true,
    messages: [{ role: 'user', content: 'Create a 6-step plan to book a flight and compare prices.' }]
  },
  { headers: { 'X-Session-Id': 'instinct-task-99' } }
);

for await (const chunk of stream) {
  process.stdout.write(chunk.choices[0]?.delta?.content || '');
}
```

---

## 2. Python (`openai` SDK)

```python
from openai import OpenAI

client = OpenAI(
    base_url="http://127.0.0.1:3055/v1",
    api_key="drvo-local",
)

resp = client.chat.completions.create(
    model="role:agent-plan",
    messages=[{"role": "user", "content": "Plan how to audit a web checkout flow."}],
    extra_headers={"X-Session-Id": "instinct-task-101"},
)
print(resp.choices[0].message.content)
```

---

## 3. Available `model` Values

| `model` | Behavior |
| :--- | :--- |
| `role:agent-act` | Ultra-fast action decisions (`groq` → `cerebras` → `gemini` → `openrouter` → `mistral` → `qwen` → `chatgpt`) |
| `role:agent-vision` | Screenshot & image understanding (`gemini` → `chatgpt` → `qwen` → `claude` → `gemini-web` → `deepseek` → `grepkit`) |
| `role:agent-plan` | Deep reasoning & architecture (`claude` → `qwen` → `gemini` → `chatgpt` → `deepseek` → `mistral` → `grok`) |
| `role:agent-research` | Live web search (`brave` → `grok` → `iask` → `chatgpt` → `gemini`) |
| `role:agent-extract` | Fast HTML/text -> JSON extraction (`groq` → `cerebras` → `gemini` → `openrouter` → `lumo`) |
| `smart` | Auto-detects role from prompt/image |
| `auto` | Uses `FALLBACK_ORDER` |
| `qwen`, `claude`, `mistral`, `grok`, `gemini-web`, `chatgpt`, `deepseek`, `groq`, `gemini`, ... | Pin directly to a specific provider |
| `groq/llama-3.3-70b-versatile` | Pin to a specific API provider + specific upstream model |
