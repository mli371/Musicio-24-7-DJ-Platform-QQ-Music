import { spawn } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';
import { parseDecision } from './prompt.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA_PATH = path.join(__dirname, 'decision.schema.json');

export function getCodexCliStatus() {
  return {
    provider: 'codex_cli',
    ok: true,
    mode: 'local-only',
    bin: process.env.CODEX_CLI_BIN ?? 'codex',
    message: 'Codex CLI bridge is configured. It requires a locally logged-in Codex CLI.',
  };
}

export async function askCodexCli(prompt) {
  const bin = process.env.CODEX_CLI_BIN ?? 'codex';
  const timeoutMs = Number(process.env.AI_TIMEOUT_MS ?? 60_000);
  const args = [
    'exec',
    '--skip-git-repo-check',
    '--ephemeral',
    '--ignore-rules',
    '--sandbox',
    'read-only',
    '--output-schema',
    SCHEMA_PATH,
    '-',
  ];

  const raw = await run(bin, args, prompt, timeoutMs);
  return parseDecision(raw);
}

function run(bin, args, stdin, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      env: { ...process.env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const killTimer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error(`Codex CLI timeout (${timeoutMs}ms)`));
    }, timeoutMs);

    let stdout = '';
    let stderr = '';

    child.stdout.on('data', d => (stdout += d));
    child.stderr.on('data', d => (stderr += d));

    child.on('close', code => {
      clearTimeout(killTimer);
      if (code !== 0) {
        return reject(new Error(`Codex CLI exited with code ${code}: ${stderr.slice(0, 500)}`));
      }
      resolve(stdout);
    });

    child.on('error', err => {
      clearTimeout(killTimer);
      reject(new Error(`Failed to spawn Codex CLI: ${err.message}`));
    });

    child.stdin.write(stdin);
    child.stdin.end();
  });
}
