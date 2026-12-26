# DRVO AI Providers — Frontend Guide

**Base URL:** `https://ai-providers.drvotech.com`  
**CORS:** Enabled (`*`)  
**Auth:** None required  
**Max Upload Size:** `20 MB` (`multipart/form-data`) / `25 MB` (JSON Base64)

## Available Chat Endpoints

- **ChatGPT:** `POST https://ai-providers.drvotech.com/api/v1/chatgpt/chat`
- **DeepSeek:** `POST https://ai-providers.drvotech.com/api/v1/deepseek/chat`

Both providers share the **exact same request & response format** below.

---

## 1. Send Text Only (`application/json`)

```js
// Replace "chatgpt" with "deepseek" to use DeepSeek
const res = await fetch('https://ai-providers.drvotech.com/api/v1/deepseek/chat', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    message: 'اكتب رسالتك هنا'
  })
});

const data = await res.json();
if (data.ok) {
  console.log(data.reply);
} else {
  console.error(data.error);
}
```

---

## 2. Send Text + Image/File (`multipart/form-data`)

> **Important:** Do **not** set a `Content-Type` header manually when using `FormData` — the browser sets the multipart boundary automatically.

```js
const formData = new FormData();
formData.append('message', 'اشرحلي الصورة دي'); // Optional if sending image only
formData.append('image', file); // File object from <input type="file">

const res = await fetch('https://ai-providers.drvotech.com/api/v1/chatgpt/chat', {
  method: 'POST',
  body: formData
});

const data = await res.json();
if (data.ok) {
  console.log(data.reply);
} else {
  console.error(data.error);
}
```

---

## 3. Send Image as Base64 (`application/json`)

```js
const res = await fetch('https://ai-providers.drvotech.com/api/v1/deepseek/chat', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    message: 'What is in this image?',
    imageBase64: 'data:image/png;base64,...'
  })
});

const data = await res.json();
console.log(data.reply);
```

---

## Request Fields

| Field | Type | Required | Description |
| :--- | :--- | :---: | :--- |
| `message` | `string` | Conditional* | Prompt text |
| `image` | `File` | Conditional* | Image/file (when using `multipart/form-data`) |
| `imageBase64` | `string` | Conditional* | Base64 string or Data URI (`data:image/png;base64,...`) |
| `timeoutMs` | `number` | No | Max wait time in ms (default: `45000`) |

*\*At least one of `message`, `image`, or `imageBase64` must be provided.*

---

## Response Format

### Success (`200 OK`)

```json
{
  "ok": true,
  "provider": "deepseek",
  "submitted": true,
  "steps": [
    { "action": "navigate", "target": "https://chat.deepseek.com/" },
    { "action": "click", "selector": "textarea[placeholder=\"Message DeepSeek\"]" },
    { "action": "type", "selector": "textarea[placeholder=\"Message DeepSeek\"]", "value": "Hello" },
    { "action": "click", "selector": "div[role=\"button\"].ds-button--primary.ds-button--circle" },
    { "action": "read_reply", "selector": "div.ds-markdown.ds-assistant-message-main-content" }
  ],
  "reply": "أهلاً وسهلاً!"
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

- **Response Time:** Requests typically take **10–35 seconds** (especially with image uploads). Show a loading state and avoid short client-side timeouts (use at least `90000ms` if using Axios).
- **Concurrency:** Requests are queued server-side (`maxConcurrent: 2` per provider) to keep the server stable.
