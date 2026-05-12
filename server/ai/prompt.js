export function buildAIPrompt(systemPrompt, history, userInput, musicResults = []) {
  const historyText = history.map(m => `[${m.role}]: ${m.content}`).join('\n');

  const musicBlock = musicResults.length
    ? `\n## 可选歌曲\n${musicResults.map((s, i) =>
        `${i + 1}. provider=${s.provider ?? 'unknown'} id=${s.id ?? ''} mid=${s.mid ?? ''} mediaMid=${s.mediaMid ?? ''} 《${s.name}》— ${s.artist ?? s.artists ?? ''}`
      ).join('\n')}`
    : '';

  return `${systemPrompt}

${historyText ? `## 对话历史\n${historyText}\n` : ''}
${musicBlock}

## 当前输入
${userInput}

---
请以严格 JSON 格式回复，不要有任何额外文字:
{
  "say": "你要播报的 DJ 话语（中文，自然口语，60字以内）",
  "play": [{"provider": "qq|mock|ncm", "id": "歌曲id", "mid": "QQ songmid，可为空", "mediaMid": "QQ media_mid，可为空", "name": "歌名", "artist": "歌手"}],
  "reason": "选歌理由（内部备忘，不播出）",
  "segue": "下一首前的过渡语（可为空字符串）"
}

规则:
- 如果上面没有“可选歌曲”，play 必须返回 []。
- 如果有“可选歌曲”，play 只能从可选歌曲中复制，不能编造或改写歌曲 id/mid/mediaMid/name/artist。`;
}

export function parseDecision(raw) {
  let text = String(raw ?? '').trim();

  try {
    const outer = JSON.parse(text);
    text = outer?.result ?? outer?.message ?? outer?.content ?? text;
  } catch {
    // raw 本身可能就是最终内容。
  }

  const fenceStripped = text.replace(/```(?:json)?/g, '').replace(/```/g, '');
  const match = fenceStripped.match(/\{[\s\S]*\}/);
  if (!match) {
    return { say: fenceStripped.trim(), play: [], reason: '', segue: '' };
  }

  const parsed = JSON.parse(match[0]);
  return normalizeDecision(parsed);
}

export function normalizeDecision(decision = {}) {
  return {
    say: typeof decision.say === 'string' ? decision.say : '',
    play: Array.isArray(decision.play)
      ? decision.play.map(normalizeTrackCandidate).filter(t => t.name || t.id || t.mid)
      : [],
    reason: typeof decision.reason === 'string' ? decision.reason : '',
    segue: typeof decision.segue === 'string' ? decision.segue : '',
  };
}

function normalizeTrackCandidate(track = {}) {
  return {
    provider: track.provider ? String(track.provider) : undefined,
    id: track.id != null ? String(track.id) : undefined,
    mid: track.mid != null ? String(track.mid) : undefined,
    mediaMid: track.mediaMid != null ? String(track.mediaMid) : '',
    name: track.name ? String(track.name) : '',
    artist: track.artist ?? track.artists ? String(track.artist ?? track.artists) : '',
  };
}
