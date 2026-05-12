/**
 * ROUTER.JS — 意图分流
 * 简单指令 → 直连处理
 * 音乐指令 → 走 music provider 搜索 → AI 选歌
 * 自然语言 → 走 AI provider
 */

import { searchSong } from './music/index.js';
import { askAI } from './ai/index.js';
import { addMessage, recordFeedback } from './state.js';
import { broadcast } from './events.js';
import { ingestDecision, advance, getNowPlaying, getQueue } from './player.js';
import { fillDecisionQueue, recommendDecision } from './recommender.js';

const RECOMMEND_LIMIT = 7;

// 简单指令关键词
const SIMPLE_CMDS = {
  next:    /^(下一首|next|skip)$/i,
  pause:   /^(暂停|pause|stop)$/i,
  resume:  /^(继续|resume|play)$/i,
  volume:  /^(音量|volume)\s*(\d+)$/i,
  nowplay: /^(现在播什么|现在播放什么|现在在播什么|当前播放|当前在播|正在播放|正在播|播什么|现在听什么|now playing)$/i,
};

// 音乐搜索意图
const MUSIC_INTENT = /播放|放一首|搜索|找歌|来一首|play\s+/i;
const RECOMMEND_INTENT = /随便|随机|推荐|不知道听什么|来点|来首|来一首歌|日推|每日推荐|猜你喜欢|雷达|换一首|再切|不要这首|切歌|下一首|换方向|换个方向|换一种|夜晚慢听|夜晚|慢听|睡前|专注|不打扰|华语经典|老歌/i;
const REQUEST_PREFIX = /^(?:请|麻烦)?(?:帮我|给我)?\s*(?:播放|放一首|来一首|来首|来点|点歌|想听|想要听|要听|要|听|搜索|找歌|play\s+)\s*/i;
const GENERIC_REQUEST_START = /^(?:随便|随机|推荐|不知道听什么|日推|每日推荐|猜你喜欢|雷达|换一首|再切|不要这首|切歌|下一首|夜晚慢听|夜晚|慢听|睡前|专注|不打扰)$/i;
const BAD_VARIANT_RE = /伴奏|karaoke|翻唱|cover|remix|片段|铃声|DJ版|3d|环绕|车载|加速|降调|纯享版|live|现场|演唱会/i;
const WHY_INTENT = /为什么|为啥|为何|推荐理由|这首.*理由|为什么.*播|怎么.*推荐/i;
const QUEUE_INTENT = /(后面|接下来|之后|队列|下一首).*(播|听|什么|有啥|有哪些)|^(后面播什么|接下来播什么|队列)$/i;
const DIRECTION_SHIFT_INTENT = /换方向|换个方向|换一种|换个口味|换路子|别放这种|不要这种|少来这种/i;
const MORE_LIKE_INTENT = /更多这种|多来这种|类似这种|继续这个方向|就这个方向/i;

/**
 * 主路由入口
 * @param {string} input  用户输入
 * @param {object} ctx    { weatherData, trace }
 * @returns {Promise<object>} 响应对象 (供 /api/chat 直接 res.json)
 */
export async function route(input, ctx = {}) {
  const trimmed = input.trim();

  // ── 简单指令直连 ───────────────────────────────────────
  for (const [cmd, re] of Object.entries(SIMPLE_CMDS)) {
    if (re.test(trimmed)) {
      return handleSimpleCmd(cmd, trimmed);
    }
  }

  // ── 电台状态问答 / 反馈 ────────────────────────────────
  if (WHY_INTENT.test(trimmed) || QUEUE_INTENT.test(trimmed) || MORE_LIKE_INTENT.test(trimmed)) {
    return handleRadioStateIntent(trimmed);
  }

  if (DIRECTION_SHIFT_INTENT.test(trimmed)) {
    return handleDirectionShift(trimmed);
  }

  // ── 明确点歌 / 指定歌手 ────────────────────────────────
  const specificRequest = parseSpecificMusicRequest(trimmed);
  if (specificRequest) {
    return handleSpecificMusicRequest(specificRequest, trimmed);
  }

  // ── 电台推荐 / 换歌 ────────────────────────────────────
  if (RECOMMEND_INTENT.test(trimmed)) {
    addMessage('user', trimmed);
    const isSkip = /换一首|再切|不要这首|切歌|下一首/i.test(trimmed);
    if (isSkip) {
      const next = await advance({ source: 'router-skip' });
      if (next) {
        const say = `这首先放过，换到《${next.name}》。`;
        addMessage('assistant', say);
        return { type: 'cmd', event: 'next', say, track: next, nowPlaying: next, queue: getQueue() };
      }
    }

    const decision = await recommendDecision({
      input: isSkip ? '' : trimmed,
      seedTracks: isSkip && getNowPlaying() ? [getNowPlaying()] : [],
      excludeTracks: isSkip ? [getNowPlaying()].filter(Boolean) : [],
      limit: RECOMMEND_LIMIT,
      reason: isSkip ? 'skip' : 'radio',
    });
    const playback = await ingestDecision(decision);
    addMessage('assistant', decision.say);
    return { type: 'dj', ...decision, nowPlaying: playback.nowPlaying, queue: playback.queue };
  }

  // ── 音乐搜索意图 ───────────────────────────────────────
  if (MUSIC_INTENT.test(trimmed)) {
    const query = trimmed.replace(MUSIC_INTENT, '').trim() || trimmed;
    const musicResults = await searchSong(query, 5).catch(e => {
      console.warn('[router] music search failed:', e.message);
      return [];
    });
    addMessage('user', trimmed);
    const selected = normalizeDecisionTracks(await askAI(trimmed, {
      ...ctx,
      musicResults,
      nowPlaying: getNowPlaying(),
      queue: getQueue(),
      trace: [ctx.trace, 'router:music-search'].filter(Boolean).join('\n'),
    }), musicResults);
    const decision = await fillDecisionQueue(selected, { input: query, limit: RECOMMEND_LIMIT });
    const playback = await ingestDecision(decision);
    addMessage('assistant', decision.say);
    return { type: 'dj', ...decision, nowPlaying: playback.nowPlaying, queue: playback.queue };
  }

  // ── 自然语言 → AI provider ─────────────────────────────
  addMessage('user', trimmed);
  const decision = normalizeDecisionTracks(await askAI(trimmed, {
    ...ctx,
    nowPlaying: getNowPlaying(),
    queue: getQueue(),
    trace: [ctx.trace, 'router:natural-language'].filter(Boolean).join('\n'),
  }), []);
  const playback = await ingestDecision(decision);
  addMessage('assistant', decision.say);
  return { type: 'dj', ...decision, nowPlaying: playback.nowPlaying, queue: playback.queue };
}

async function handleRadioStateIntent(input) {
  addMessage('user', input);

  const now = getNowPlaying();
  const queue = getQueue();
  let say = '';

  if (MORE_LIKE_INTENT.test(input)) {
    if (now) {
      recordFeedback({ action: 'like', track: now, mode: now.mode ?? null, meta: { source: 'chat-more-like' } });
      say = `收到，后面会多靠近《${now.name}》这个方向。`;
    } else {
      say = '收到，等频道开播后我会记住你喜欢的方向。';
    }
  } else if (QUEUE_INTENT.test(input)) {
    say = describeQueue(now, queue);
  } else {
    say = describeCurrentReason(now, queue);
  }

  addMessage('assistant', say);
  return {
    type: 'cmd',
    event: 'radio-state',
    say,
    play: [],
    reason: now?.reason ?? '',
    nowPlaying: now,
    queue,
  };
}

async function handleDirectionShift(input) {
  addMessage('user', input);

  const now = getNowPlaying();
  const currentQueue = getQueue(50);
  if (now) {
    recordFeedback({
      action: 'replace',
      track: now,
      mode: now.mode ?? null,
      meta: { source: 'chat-direction-shift' },
    });
  }

  const decision = await recommendDecision({
    input: '换个方向，来一首不一样的歌',
    excludeTracks: [now, ...currentQueue].filter(Boolean),
    limit: RECOMMEND_LIMIT,
    reason: 'direction-shift',
  });
  const playback = await ingestDecision(decision);
  addMessage('assistant', decision.say);
  return { type: 'dj', ...decision, nowPlaying: playback.nowPlaying, queue: playback.queue };
}

function describeCurrentReason(now, queue = []) {
  if (!now) return '现在还没开播。点日推、猜你喜欢或直接点歌，我再告诉你为什么选它。';

  const source = describeReasonSources(now.reason, now);
  const mode = modeLabel(now.mode);
  const next = queue.length
    ? `后面接着 ${queue.slice(0, 2).map(formatTrackShort).join('、')}。`
    : '队列暂时空着，我会按这个方向继续补。';

  return `这首《${now.name}》来自${source}${mode ? `，偏${mode}` : ''}；也避开了最近重复。${next}`;
}

function describeQueue(now, queue = []) {
  if (!queue.length) {
    return now
      ? `现在先听《${now.name}》。后面队列还空，我会按当前方向继续补。`
      : '后面还没排歌。先点日推、猜你喜欢或随便来首，频道会自动补队列。';
  }

  const items = queue.slice(0, 5).map((track, index) => `${index + 1}. ${formatTrackShort(track)}`).join('；');
  return `后面先排了 ${items}。`;
}

function describeReasonSources(reason = '', track = {}) {
  const text = `${reason} ${track.source ?? ''}`;
  const sources = [];
  if (/qq[-_ ]?(radar|guess|recommend)|QQ推荐|推荐流/i.test(text)) sources.push('QQ 推荐流');
  if (/playlist-cache|歌单画像|歌单缓存/i.test(text)) sources.push('你的 QQ 歌单');
  if (/qq[-_ ]?search|关键词|搜索/i.test(text)) sources.push('关键词搜索');
  if (/feedback|反馈|like|skip|dislike|replace/i.test(text)) sources.push('最近反馈');
  if (/direction-shift|换方向/i.test(text)) sources.push('换方向策略');
  if (!sources.length && /本地过滤|local/i.test(text)) sources.push('本地过滤');
  if (!sources.length) sources.push('当前电台策略');
  return uniqueStrings(sources).join(' + ');
}

function modeLabel(mode = '') {
  const labels = {
    daily: '日推',
    guess: '猜你喜欢',
    random: '随机电台',
    skip: '换歌',
    direction: '换方向',
    night: '夜晚慢听',
    focus: '专注',
    classic: '华语经典',
    request: '点歌',
    morning: '早间',
    noon: '午间',
    afternoon: '下午',
    evening: '晚上',
    lateNight: '深夜',
  };
  return labels[mode] ?? '';
}

function formatTrackShort(track = {}) {
  const name = track.name || track.song_name || '未知歌曲';
  return `《${name}》${track.artist ? ` — ${track.artist}` : ''}`;
}

function parseSpecificMusicRequest(input) {
  const text = input.trim();
  if (!text || GENERIC_REQUEST_START.test(text)) return null;

  const hasPrefix = REQUEST_PREFIX.test(text);
  const singerOnly = text.match(/^(.{1,28}?)(?:本人)?(?:演唱|唱)(?:的|得)?(?:歌|歌曲|音乐|作品)?(?:吧|一下)?$/u);
  if (!hasPrefix && !singerOnly) return null;

  const body = cleanupRequestBody(hasPrefix ? text.replace(REQUEST_PREFIX, '') : text);
  if (!body) return null;

  const artist = extractRequestedArtist(body);
  if (artist && isGenericArtistName(artist)) return null;

  const style = detectRequestStyle(body);
  const query = buildSpecificQuery(body, artist, style);
  if (!artist && isGenericMusicQuery(query)) return null;

  return {
    raw: input,
    body,
    query,
    artist,
    style,
    wantsLive: /live|现场|演唱会/i.test(input),
  };
}

async function handleSpecificMusicRequest(request, raw) {
  addMessage('user', raw);

  const candidates = await searchSpecificCandidates(request);
  const label = request.artist ? `${request.artist}的歌` : `「${request.query}」`;

  if (!candidates.length) {
    const say = `我在 QQ 音乐里没找到可确认的${label}，换个歌名或歌手再试。`;
    addMessage('assistant', say);
    return { type: 'dj', say, play: [], reason: `specific-request/no-candidates: ${request.query}`, segue: '', mode: 'request', nowPlaying: getNowPlaying(), queue: getQueue() };
  }

  const head = candidates[0];
  const decision = {
    say: request.artist
      ? `找到${request.artist}的歌，先听《${head.name}》。`
      : `找到《${head.name}》，先听这首。`,
    play: candidates.slice(0, RECOMMEND_LIMIT),
    reason: `用户明确点歌: query=${request.query}${request.artist ? `, artist=${request.artist}` : ''}`,
    segue: '',
    mode: 'request',
  };
  const noPlayableSay = `找到了${label}，但这批候选暂时拿不到可播放音源，我先不硬切。`;
  const playback = await ingestDecision(decision, { failureSay: noPlayableSay });
  const finalDecision = playback.played ? decision : { ...decision, say: noPlayableSay, play: [] };

  addMessage('assistant', finalDecision.say);
  return { type: 'dj', ...finalDecision, nowPlaying: playback.nowPlaying, queue: playback.queue };
}

async function searchSpecificCandidates(request) {
  const queries = buildSpecificSearchQueries(request);
  const batches = await Promise.all(queries.map(query => searchSong(query, 12).catch(e => {
    console.warn(`[router] specific search "${query}" failed:`, e.message);
    return [];
  })));

  const tracks = uniqueTracks(batches.flat());
  const filtered = request.artist
    ? tracks.filter(track => artistMatches(track.artist, request.artist))
    : tracks;

  return rankSpecificTracks(filtered, request).slice(0, RECOMMEND_LIMIT * 2);
}

function buildSpecificSearchQueries(request) {
  const queries = [];
  if (request.artist) {
    if (request.style) queries.push(`${request.artist} ${request.style} 歌曲`);
    queries.push(cleanSearchQuery(request.body));
    queries.push(request.query);
    queries.push(request.artist);
  } else {
    queries.push(request.query);
    queries.push(cleanSearchQuery(request.body));
  }

  return uniqueStrings(queries)
    .map(query => query.trim())
    .filter(Boolean)
    .slice(0, 5);
}

function cleanupRequestBody(text) {
  return text
    .replace(/^[\s，,。.!！?？]+|[\s，,。.!！?？]+$/g, '')
    .replace(/^(?:一首|一曲|首|曲)\s*/u, '')
    .replace(/(?:吧|一下|可以吗|好吗|好嘛|谢谢|谢了)$/u, '')
    .replace(/[，,。.!！?？]+$/g, '')
    .trim();
}

function extractRequestedArtist(body) {
  const cleaned = cleanupRequestBody(body);
  const singer = cleaned.match(/^(.{1,28}?)(?:本人)?(?:演唱|唱)(?:的|得)?(?:歌|歌曲|音乐|作品)?$/u);
  const possessive = cleaned.match(/^(.{1,28}?)(?:的)(?:.+)?(?:歌|歌曲|音乐|作品)?$/u);
  const raw = singer?.[1] ?? possessive?.[1] ?? '';
  return cleanupArtistName(raw);
}

function cleanupArtistName(raw) {
  const name = String(raw ?? '')
    .replace(/^(?:想听|想要听|要听|要|听)\s*/u, '')
    .replace(/(?:本人)$/u, '')
    .trim();
  if (!name || name.length > 28 || /[，,。.!！?？]/.test(name)) return '';
  return name;
}

function detectRequestStyle(text) {
  if (/小众|冷门|不火|非热门/i.test(text)) return '小众';
  if (/经典|老歌|怀旧/i.test(text)) return '经典';
  if (/安静|舒缓|温柔|慢听|睡前/i.test(text)) return '安静';
  return '';
}

function buildSpecificQuery(body, artist, style) {
  if (artist) return [artist, style].filter(Boolean).join(' ');
  return cleanSearchQuery(body);
}

function cleanSearchQuery(text) {
  return cleanupRequestBody(text)
    .replace(/(?:本人)?(?:演唱|唱)(?:的|得)?/gu, ' ')
    .replace(/(?:歌曲|音乐|作品|的歌|的)$/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isGenericMusicQuery(query) {
  const compact = String(query ?? '').replace(/[\s的了吧啊呀呢嘛,，。.!！?？]/g, '');
  if (!compact) return true;
  return /^(?:歌|歌曲|音乐|华语|中文|国语|粤语|英文|日语|韩语|小众|冷门|经典|老歌|新歌|热门|安静|舒缓|温柔|夜晚|慢听|睡前|专注|工作|不打扰|随便|随机|日推|每日推荐|猜你喜欢|雷达|来点|来首)+$/i.test(compact);
}

function isGenericArtistName(name) {
  const compact = String(name ?? '').replace(/\s/g, '');
  return !compact || /^(?:我|你|他|她|它|我们|你们|他们|歌手|华语|中文|国语|粤语|英文|日语|韩语|小众|冷门|经典|老歌|新歌|热门|安静|舒缓|温柔|夜晚|慢听|睡前|专注|工作|随机|随便|日推|每日推荐|猜你喜欢|雷达|这首|那首)$/i.test(compact);
}

function artistMatches(trackArtist = '', requestedArtist = '') {
  const artist = normalizeLoose(trackArtist);
  const requested = normalizeLoose(requestedArtist);
  if (!artist || !requested) return false;
  return artist.includes(requested) || requested.includes(artist);
}

function rankSpecificTracks(tracks, request) {
  const tokens = tokenizeRequest([request.query, request.artist, request.style].filter(Boolean).join(' '));
  return tracks
    .map((track, index) => {
      const haystack = normalizeLoose(`${track.name ?? ''} ${track.artist ?? ''} ${track.album ?? ''}`);
      let score = 200 - index;
      if (request.artist && artistMatches(track.artist, request.artist)) score += 140;
      for (const token of tokens) {
        if (haystack.includes(normalizeLoose(token))) score += 18;
      }
      if (!request.wantsLive && BAD_VARIANT_RE.test(`${track.name ?? ''} ${track.artist ?? ''} ${track.album ?? ''}`)) score -= 80;
      if (track.duration && (track.duration < 70_000 || track.duration > 600_000)) score -= 60;
      return { track, score };
    })
    .sort((a, b) => b.score - a.score)
    .map(item => item.track);
}

function tokenizeRequest(text) {
  return String(text ?? '')
    .split(/[^\p{L}\p{N}]+/u)
    .map(token => token.trim())
    .filter(token => token.length >= 2);
}

function uniqueTracks(tracks) {
  const seen = new Set();
  const out = [];
  for (const track of tracks) {
    const key = trackKey(track);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(track);
  }
  return out;
}

function trackKey(track) {
  if (!track) return '';
  if (track.provider && track.id) return `${track.provider}:${track.id}`;
  return normalizeLoose(`${track.name ?? ''}|${track.artist ?? ''}`);
}

function uniqueStrings(items) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    const normalized = String(item ?? '').trim();
    const key = normalizeLoose(normalized);
    if (!normalized || seen.has(key)) continue;
    seen.add(key);
    out.push(normalized);
  }
  return out;
}

function normalizeLoose(text) {
  return String(text ?? '')
    .normalize('NFKC')
    .replace(/\s+/g, '')
    .toLowerCase();
}

function normalizeDecisionTracks(decision, candidates = []) {
  if (!decision?.play?.length) return decision;

  if (!candidates.length) {
    return { ...decision, play: [] };
  }

  const resolved = decision.play
    .map(track => findCandidate(track, candidates))
    .filter(Boolean);

  return { ...decision, play: resolved };
}

function findCandidate(track, candidates) {
  const same = (a, b) => a && b && String(a) === String(b);
  return candidates.find(c =>
    same(c.id, track.id) ||
    same(c.mid, track.mid) ||
    same(c.mediaMid, track.mediaMid) ||
    (c.name && track.name && c.artist && track.artist && c.name === track.name && c.artist === track.artist)
  ) ?? null;
}

// ── 简单指令处理 ──────────────────────────────────────────
async function handleSimpleCmd(cmd, raw) {
  if (cmd === 'next') {
    const next = await advance({ source: 'simple-next' });
    if (!next) {
      const decision = await recommendDecision({ input: raw, limit: RECOMMEND_LIMIT, reason: 'skip' });
      const playback = await ingestDecision(decision);
      return { type: 'dj', ...decision, nowPlaying: playback.nowPlaying, queue: playback.queue };
    }

    return {
      type:  'cmd',
      event: 'next',
      say:   next ? `好，切到《${next.name}》。` : '队列空了，让我想想下一首。',
      track: next,
      nowPlaying: next,
      queue: getQueue(),
    };
  }

  if (cmd === 'nowplay') {
    const now = getNowPlaying();
    const say = now
      ? `现在播的是《${now.name}》${now.artist ? ` - ${now.artist}` : ''}。`
      : '现在还没有在播歌。';
    return { type: 'cmd', event: 'nowplay', say, nowPlaying: now, queue: getQueue() };
  }

  broadcast({ event: cmd, raw });
  const replies = {
    pause:   { type: 'cmd', event: 'pause',  say: '已暂停。' },
    resume:  { type: 'cmd', event: 'resume', say: '继续播放。' },
    volume:  { type: 'cmd', event: 'volume', say: '音量调整中。' },
  };
  return replies[cmd] ?? { type: 'cmd', event: cmd };
}
