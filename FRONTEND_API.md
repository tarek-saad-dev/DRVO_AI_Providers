# DRVO AI Providers — Frontend Guide

**Base URL:** `https://ai-providers.drvotech.com`  
**CORS:** Enabled (`*`)  
**Auth:** None required  
**Max Upload Size:** `20 MB` (`multipart/form-data`) / `25 MB` (JSON Base64)

## Endpoints

### Recommended: Unified Auto-Fallback Endpoint
- **`POST https://ai-providers.drvotech.com/api/v1/chat`**
  - Set `"provider": "auto"` (default) to automatically try configured Free-Tier APIs first (`groq` → `cerebras` → `gemini` → `openrouter` → `cloudflare`), then fall back seamlessly to the 7 live browser DOM providers (`chatgpt` → `zai` → `lumo` → `deepseek` → `grepkit` → `iask` → `deepai`).
  - Or pick any specific provider by name (`"chatgpt"`, `"zai"`, `"lumo"`, `"deepseek"`, `"grepkit"`, `"iask"`, `"deepai"`, `"groq"`, `"cerebras"`, `"gemini"`, `"openrouter"`, `"cloudflare"`).
- **`GET https://ai-providers.drvotech.com/api/v1/providers`** — Lists all providers, `transport` (`api` vs `dom`), `available`, `supportsImages`, & `fallbackOrder`.
- **`GET https://ai-providers.drvotech.com/playground`** — Interactive web UI to test all providers.

### Direct Provider Endpoints
- **ChatGPT (Text + Image):** `POST https://ai-providers.drvotech.com/api/v1/chatgpt/chat`
- **Z.ai GLM (Text):** `POST https://ai-providers.drvotech.com/api/v1/zai/chat`
- **Lumo Proton (Text):** `POST https://ai-providers.drvotech.com/api/v1/lumo/chat`
- **DeepSeek (Text + Image):** `POST https://ai-providers.drvotech.com/api/v1/deepseek/chat`
- **GrepKit AI (Text + Image):** `POST https://ai-providers.drvotech.com/api/v1/grepkit/chat`
- **PLAI Chat (Text):** `POST https://ai-providers.drvotech.com/api/v1/plai/chat`
- **iAsk AI (Text):** `POST https://ai-providers.drvotech.com/api/v1/iask/chat`
- **DeepAI (Text):** `POST https://ai-providers.drvotech.com/api/v1/deepai/chat`

---

## 1. Send Text (`application/json`)

```js
const res = await fetch('https://ai-providers.drvotech.com/api/v1/chat', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    provider: 'auto', // 'auto' | 'chatgpt' | 'zai' | 'deepseek'
    message: 'اكتب رسالتك هنا'
  })
});

const data = await res.json();
if (data.ok) {
  console.log(data.provider, data.reply);
} else {
  console.error(data.error);
}
```

---

## 2. Send Text + Image/File (`multipart/form-data`)

> **Important:** Do **not** set a `Content-Type` header manually when using `FormData` — the browser sets the multipart boundary automatically.

```js
const formData = new FormData();
formData.append('provider', 'auto'); // 'auto' | 'chatgpt' | 'zai' | 'deepseek'
formData.append('message', 'اشرحلي الصورة دي');
formData.append('image', file); // File object from <input type="file">

const res = await fetch('https://ai-providers.drvotech.com/api/v1/chat', {
  method: 'POST',
  body: formData
});

const data = await res.json();
console.log(data.provider, data.reply);
```

---

## 3. Send Image as Base64 (`application/json`)

```js
const res = await fetch('https://ai-providers.drvotech.com/api/v1/chat', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    provider: 'zai',
    message: 'What is in this image?',
    imageBase64: 'data:image/png;base64,...'
  })
});

const data = await res.json();
console.log(data.reply);
```

---

## Request Fields

| Field | Type | Required | Default | Description |
| :--- | :--- | :---: | :---: | :--- |
| `provider` | `string` | No | `"auto"` | `"auto"`, `"chatgpt"`, `"zai"`, `"deepseek"`, or `"deepai"` (on `/api/v1/chat`) |
| `message` | `string` | Conditional* | `""` | Prompt text |
| `image` | `File` | Conditional* | `null` | Image/file (when using `multipart/form-data`) |
| `imageBase64` | `string` | Conditional* | `null` | Base64 string or Data URI (`data:image/png;base64,...`) |
| `timeoutMs` | `number` | No | `45000` | Max wait time in ms |

*\*At least one of `message`, `image`, or `imageBase64` must be provided.*

---

## Response Format

### Success (`200 OK`)

```json
{
  "ok": true,
  "provider": "zai",
  "mode": "auto",
  "submitted": true,
  "attempts": [
    { "provider": "zai", "ok": true }
  ],
  "reply": "أهلاً! إزيك؟"
}
```

### Error (`400` / `401` / `502` / `503` / `500`)

```json
{
  "ok": false,
  "error": "Error description"
}
```

---

## Frontend Notes

- **Response Time:** Requests typically take **10–35 seconds** (especially with image uploads). Use a loading state and a client timeout of at least `90000ms`.
- **Concurrency:** All providers share a global server-side queue (`maxConcurrent: 3`).
