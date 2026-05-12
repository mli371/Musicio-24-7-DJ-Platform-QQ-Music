import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const ENV_FILE = path.join(ROOT, '.env');

export function updateEnv(values) {
  const current = fs.existsSync(ENV_FILE) ? fs.readFileSync(ENV_FILE, 'utf-8') : '';
  const lines = current.split(/\r?\n/);
  const seen = new Set();

  const next = lines.map(line => {
    const match = line.match(/^([A-Z0-9_]+)=/);
    if (!match) return line;

    const key = match[1];
    if (!Object.hasOwn(values, key)) return line;

    seen.add(key);
    const value = formatEnvValue(values[key]);
    process.env[key] = String(values[key]);
    return `${key}=${value}`;
  });

  for (const [key, raw] of Object.entries(values)) {
    if (seen.has(key)) continue;
    const value = formatEnvValue(raw);
    process.env[key] = String(raw);
    next.push(`${key}=${value}`);
  }

  fs.writeFileSync(ENV_FILE, `${trimTrailingBlankLines(next).join('\n')}\n`);
}

function formatEnvValue(value) {
  const text = String(value ?? '');
  if (!text || /^[A-Za-z0-9_.:/@+-]+$/.test(text)) return text;
  return JSON.stringify(text);
}

function trimTrailingBlankLines(lines) {
  const next = [...lines];
  while (next.length && next[next.length - 1] === '') next.pop();
  return next;
}
