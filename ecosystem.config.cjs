module.exports = {
  apps: [
    {
      name: 'drvo-ai-providers',
      script: 'bash',
      args: 'scripts/start-xvfb.sh',
      cwd: __dirname,
      exec_mode: 'fork',
      interpreter: 'none',
      instances: 1,
      autorestart: true,
      watch: false,
      max_memory_restart: '1500M',
      env: {
        NODE_ENV: 'production',
        PORT: 3055,
        HOST: '127.0.0.1',
        PLAYWRIGHT_HEADLESS: 'false',
        MAX_CONCURRENT_JOBS: 2,
        FALLBACK_ORDER: 'groq,gemini,cerebras,cloudflare,deepseek,gemini-web,chatgpt,qwen,deepai,grepkit,brave,talkai,zai,iask,lumo,openrouter,claude,mistral,grok'
      }
    }
  ]
};
