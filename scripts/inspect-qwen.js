// Usage: node scripts/inspect-qwen.js [--headless] [--no-send]
process.argv.splice(2, 0, 'qwen', 'https://chat.qwen.ai/');
await import('./inspect-provider.js');
