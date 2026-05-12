import { normalizeDecision } from './prompt.js';

export function getMockAIStatus() {
  return {
    provider: 'mock',
    ok: true,
    mode: 'demo',
    message: 'Mock AI is active. Set AI_PROVIDER=codex_cli to use local Codex CLI.',
  };
}

export async function askMockAI({ userInput, musicResults = [] }) {
  const picks = musicResults.length ? musicResults.slice(0, 2) : [
    { provider: 'mock', id: 'mock-night-drive', mid: '', mediaMid: '', name: 'Night Drive Loop', artist: 'Musicio Demo' },
    { provider: 'mock', id: 'mock-soft-signal', mid: '', mediaMid: '', name: 'Soft Signal', artist: 'Musicio Demo' },
  ];

  const mood = inferMood(userInput);
  return normalizeDecision({
    say: `${mood}，先用这两首把频道调顺。`,
    play: picks.map(t => ({
      provider: t.provider ?? 'mock',
      id: t.id,
      mid: t.mid ?? '',
      mediaMid: t.mediaMid ?? '',
      name: t.name,
      artist: t.artist ?? t.artists ?? 'Musicio Demo',
    })),
    reason: `demo mock 根据输入 "${userInput}" 选择前 ${picks.length} 首候选歌。`,
    segue: picks[1] ? `下一首接《${picks[1].name}》。` : '',
  });
}

function inferMood(input = '') {
  if (/早|morning|起床/i.test(input)) return '早上好';
  if (/夜|晚|深夜|sleep|chill/i.test(input)) return '夜色正好';
  if (/工作|专注|focus/i.test(input)) return '进入专注模式';
  if (/开心|快乐|high|party/i.test(input)) return '把气氛抬起来';
  return '收到';
}
