# Official Playwright image on Ubuntu 24.04 (noble) with Chromium + Xvfb preinstalled
FROM mcr.microsoft.com/playwright:v1.52.0-noble

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY . .

ENV NODE_ENV=production
ENV PORT=3000
ENV HOST=0.0.0.0
ENV PLAYWRIGHT_HEADLESS=false

EXPOSE 3000

CMD ["xvfb-run", "--auto-servernum", "--server-args=-screen 0 1280x800x24", "node", "src/server.js"]
