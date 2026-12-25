module.exports = {
  apps: [
    {
      name: 'drvo-ai-providers',
      script: 'xvfb-run',
      args: '--auto-servernum --server-args="-screen 0 1280x800x24" node src/server.js',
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
        MAX_CONCURRENT_JOBS: 2
      }
    }
  ]
};
