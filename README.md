# DRVO_AI_Providers

Backend API service wrapping AI web providers via Playwright browser automation — starting with **ChatGPT (logged-out text + image upload)**.

Built with an extensible multi-provider architecture (`src/providers/<provider>`) and ready for deployment on **Hostinger Ubuntu 24.04 VPS** (CloudPanel Reverse Proxy + PM2/Xvfb or Docker).

---

## Project Structure

```text
DRVO_AI_Providers/
├── src/
│   ├── server.js                         # HTTP server entry point + graceful shutdown
│   ├── app.js                            # Express app (CORS, Morgan logging, routes, error handler)
│   ├── config/env.js                     # Environment configuration
│   ├── middleware/
│   │   ├── upload.js                     # Multer multipart upload + imagePath/imageBase64 resolver
│   │   └── errorHandler.js               # Centralized JSON error responses
│   ├── utils/queue.js                    # Concurrency queue to protect VPS memory
│   ├── providers/chatgpt/
│   │   ├── selectors.js                  # Verified ChatGPT DOM selectors
│   │   └── chatgpt.service.js            # Playwright automation + CAPTCHA guard
│   └── routes/
│       ├── health.routes.js              # GET / and GET /health
│       └── chatgpt.routes.js             # /api/v1/chatgpt/* (and /api/* aliases)
├── scripts/setup-ubuntu.sh               # Ubuntu 24.04 VPS setup (Node 22, Xvfb, Chromium, PM2)
├── ecosystem.config.cjs                  # PM2 config running under xvfb-run
├── Dockerfile                            # Ubuntu 24.04 Playwright + Xvfb container
├── docker-compose.yml                    # Production Docker Compose setup
└── .env.example
```

---

## API Endpoints

- `GET /` — Service info & available providers
- `GET /health` — Health status, uptime, and queue stats
- `GET /api/v1/chatgpt/selectors` — Active ChatGPT DOM selectors
- `POST /api/v1/chatgpt/chat` *(alias: `POST /api/chat`)* — Send text and/or an image and receive ChatGPT's reply

### 1. Text Prompt (`application/json`)

```bash
curl -X POST https://your-domain.com/api/v1/chatgpt/chat \
  -H "Content-Type: application/json" \
  -d '{"message": "Say hello in Egyptian Arabic in one short sentence"}'
```

### 2. Text + Image Upload (`multipart/form-data`)

```bash
curl -X POST https://your-domain.com/api/v1/chatgpt/chat \
  -F "message=What is in this image?" \
  -F "image=@photo.png"
```

### 3. Text + Image via JSON (`imageBase64`)

```bash
curl -X POST https://your-domain.com/api/v1/chatgpt/chat \
  -H "Content-Type: application/json" \
  -d '{"message": "Describe this image", "imageBase64": "data:image/png;base64,..."}'
```

---

## Deploy on Hostinger Ubuntu 24.04 VPS (with CloudPanel)

### Option A: PM2 + Xvfb (Recommended for CloudPanel VPS)

```bash
ssh root@YOUR_VPS_IP
cd /opt
git clone https://github.com/tarek-saad-dev/DRVO_AI_Providers.git
cd DRVO_AI_Providers
bash scripts/setup-ubuntu.sh
```

Then in **CloudPanel**:
1. Click **Add Site** → **Create a Reverse Proxy**.
2. Enter your domain name (e.g. `ai.yourdomain.com`).
3. Set **Reverse Proxy URL** to `http://127.0.0.1:3000`.
4. Issue a free **Let's Encrypt SSL certificate** in CloudPanel.

> **Tip:** In CloudPanel's Nginx vhost config for this site, set `proxy_read_timeout 120s;` so longer ChatGPT replies don't time out at Nginx.

### Option B: Docker Compose

```bash
cp .env.example .env
docker compose up -d --build
```

Then point CloudPanel Reverse Proxy to `http://127.0.0.1:3000`.

---

## Local Development

```bash
cp .env.example .env
npm install
npx playwright install chromium
npm run dev
```
