import fs from 'node:fs';
import path from 'node:path';

/**
 * Converts standard browser-exported cookies JSON (e.g. from Cookie-Editor "Export as JSON")
 * into Playwright storageState format: data/<provider>-session.json
 *
 * Usage:
 *   node scripts/import-cookies.js <provider> <exported-cookies.json>
 * Example:
 *   node scripts/import-cookies.js qwen data/qwen-raw.json
 */
const [, , providerArg, inputFileArg] = process.argv;

if (!providerArg || !inputFileArg) {
  console.error('Usage: node scripts/import-cookies.js <provider> <exported-cookies.json>');
  process.exit(1);
}

const provider = providerArg.trim().toLowerCase();
const inputPath = path.resolve(process.cwd(), inputFileArg);
const outputPath = path.resolve(process.cwd(), 'data', `${provider}-session.json`);

if (!fs.existsSync(inputPath)) {
  console.error(`Input file not found: ${inputPath}`);
  process.exit(1);
}

const raw = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
const rawCookies = Array.isArray(raw) ? raw : Array.isArray(raw.cookies) ? raw.cookies : [];

function normalizeSameSite(val) {
  const s = String(val || '').toLowerCase();
  if (s === 'strict') return 'Strict';
  if (s === 'none' || s === 'no_restriction') return 'None';
  return 'Lax';
}

const cookies = rawCookies
  .filter((c) => c && c.name && c.domain)
  .map((c) => ({
    name: String(c.name),
    value: String(c.value ?? ''),
    domain: String(c.domain),
    path: String(c.path || '/'),
    expires:
      typeof c.expirationDate === 'number'
        ? c.expirationDate
        : typeof c.expires === 'number'
          ? c.expires
          : -1,
    httpOnly: Boolean(c.httpOnly),
    secure: Boolean(c.secure),
    sameSite: normalizeSameSite(c.sameSite)
  }));

fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, JSON.stringify({ cookies, origins: [] }, null, 2));
console.log(`Converted ${cookies.length} cookies -> ${outputPath}`);
