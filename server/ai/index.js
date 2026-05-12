import { buildContext } from '../context.js';
import { buildAIPrompt, normalizeDecision } from './prompt.js';
import { askMockAI, getMockAIStatus } from './mock.js';
import { askCodexCli, getCodexCliStatus } from './codex-cli.js';

export function getAIProviderName() {
  return process.env.AI_PROVIDER ?? 'mock';
}

export function getAIStatus() {
  const provider = getAIProviderName();
  if (provider === 'codex_cli') return getCodexCliStatus();
  if (provider === 'mock') return getMockAIStatus();
  return {
    provider,
    ok: false,
    message: `Unknown AI_PROVIDER "${provider}". Supported: mock, codex_cli.`,
  };
}

export async function askAI(userInput, opts = {}) {
  const musicResults = opts.musicResults ?? opts.ncmResults ?? [];
  const { systemPrompt, history } = await buildContext({ ...opts, userInput, musicResults });
  const prompt = buildAIPrompt(systemPrompt, history, userInput, musicResults);
  const provider = getAIProviderName();

  if (provider === 'codex_cli') {
    return normalizeDecision(await askCodexCli(prompt));
  }

  if (provider === 'mock') {
    return normalizeDecision(await askMockAI({ userInput, musicResults, prompt }));
  }

  throw new Error(`Unknown AI_PROVIDER "${provider}"`);
}
