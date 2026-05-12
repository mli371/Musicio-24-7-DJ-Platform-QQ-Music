import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import { getRecommendations, searchSong } from './music/index.js';
import { getCachedPlaylistTracks, getPlaylistProfile } from './playlists.js';
import { getFeedbackStats, getRecentPlays } from './state.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const DEFAULT_RECOMMEND_LIMIT = 7;

const FAVORITE_ARTISTS = [
  '陈粒',
  '王菲',
  '椎名林檎',
  'Mac DeMarco',
  'Cigarettes After Sex',
  '久石让',
  '菅野よう子',
];

const CLASSIC_CN_ARTISTS = [
  '周华健',
  '李宗盛',
  '王菲',
  '张学友',
  '陈奕迅',
  '邓丽君',
  '齐秦',
  'Beyond',
  '罗大佑',
  '张国荣',
];

const SEEDS = {
  morning: ['陈粒 小半', '王菲 红豆', '久石让 Summer', '清晨 acoustic 中文'],
  focus: ['lofi 工作 学习', '久石让 钢琴', '坂本龙一 Merry Christmas', '菅野よう子'],
  noon: ['慵懒 中文 独立流行', 'Mac DeMarco', 'Cigarettes After Sex', '王菲 暧昧'],
  afternoon: ['City Pop', '山下达郎', '王菲', '椎名林檎'],
  evening: ['陈粒', '王菲', '中文 独立流行', '轻摇滚 中文'],
  night: ['Cigarettes After Sex', '王菲 暗涌', '陈粒 易燃易爆炸', '安静 吉他 中文'],
  lateNight: ['久石让 睡眠', 'ambient piano', '安静 纯音乐', 'lofi sleep'],
  classicCn: ['周华健 朋友', '李宗盛 山丘', '王菲 红豆', '张学友 吻别', '陈奕迅 十年', '邓丽君 月亮代表我的心'],
  bright: ['明亮 中文 独立流行', 'City Pop', '陈粒', '王菲'],
  tired: ['久石让', '纯音乐 舒缓', 'Cigarettes After Sex', 'lofi 放松'],
  nostalgic: ['华语 经典 老歌', '李宗盛', '周华健', '王菲 老歌'],
  default: ['陈粒', '王菲', 'City Pop', '久石让', '中文 独立流行'],
};

export async function recommendDecision(options = {}) {
  const tracks = await recommendTracks(options);
  const profile = buildRecommendationProfile(options.input ?? options.query ?? '', options.mode);
  const head = tracks[0];

  return {
    say: head ? buildSay(head, profile, options.reason) : '先留一点安静，等我找到更合适的歌。',
    play: tracks,
    reason: buildReason(tracks, profile, options.reason),
    segue: '',
    mode: profile.mode,
    trace: buildTrace(tracks, profile, options.reason),
  };
}

export async function fillDecisionQueue(decision, options = {}) {
  const target = options.limit ?? DEFAULT_RECOMMEND_LIMIT;
  const current = Array.isArray(decision?.play) ? decision.play : [];
  if (current.length >= target) return decision;

  const tail = await recommendTracks({
    input: options.input,
    limit: target - current.length + 2,
    excludeTracks: current,
  }).catch(e => {
    console.warn('[recommender] fill queue failed:', e.message);
    return [];
  });

  const merged = uniqueTracks([...current, ...tail]).slice(0, target);
  if (merged.length === current.length) return decision;

  return {
    ...decision,
    play: merged,
    reason: [decision.reason, '本地推荐补足播放队列'].filter(Boolean).join('；'),
  };
}

export async function recommendTracks(options = {}) {
  const limit = options.limit ?? DEFAULT_RECOMMEND_LIMIT;
  const playlistTracks = getCachedPlaylistTracks().map(track => ({ ...track, source: 'playlist-cache' }));
  const profile = buildRecommendationProfile(options.input ?? options.query ?? '', options.mode);
  const recent = getRecentPlays(80);
  const feedback = getFeedbackStats(400);
  const seeds = buildSearchSeeds(profile, options.seedTracks ?? []);
  const candidates = await gatherCandidates(profile, seeds, Math.max(limit * 5, 16), options.seedTracks ?? [], playlistTracks);
  const excluded = new Set((options.excludeTracks ?? []).map(trackKey).filter(Boolean));

  const scored = uniqueTracks(candidates)
    .filter(track => !excluded.has(trackKey(track)))
    .map((track, index) => ({
      track,
      score: scoreTrack(track, profile, recent, index, feedback),
    }))
    .sort((a, b) => b.score - a.score);

  return pickDiverse(scored, limit, profile);
}

function buildProfile(input = '', requestedMode = null) {
  const text = input.trim();
  const hour = new Date().getHours();
  const slot = timeSlot(hour);
  const mood = detectMood(text);
  const mode = normalizeMode(requestedMode) ?? detectMode(text, mood, slot);
  const cleaned = cleanupInput(text);

  return {
    input: text,
    query: cleaned,
    slot,
    mood,
    mode,
    wantsClassicCn: mode === 'classic' || /老歌|经典|怀旧|华语经典|老味道/i.test(text),
    wantsRandom: /随便|随机|不知道|来一首|来首|推荐|电台|换一首|再切|不要这首|切歌|下一首|换方向|换个方向|换一种|日推|每日推荐|猜你喜欢|雷达|夜晚慢听|夜晚|慢听|睡前|专注|不打扰/i.test(text),
    wantsSkip: /换一首|再切|不要这首|切歌|下一首/i.test(text),
    wantsDirectionShift: /换方向|换个方向|换一种|换个口味|换路子|不一样/i.test(text),
    wantsQQRecommend: ['daily', 'guess', 'random', 'skip', 'direction'].includes(mode) || /随便|随机|不知道|电台|换方向|换个方向|换一种|日推|每日推荐|猜你喜欢|雷达/i.test(text),
    tasteText: readUserFile('taste.md'),
  };
}

function buildSearchSeeds(profile, seedTracks = []) {
  const seeds = [];

  if (profile.query && !profile.wantsSkip) seeds.push(profile.query);
  for (const track of seedTracks) {
    if (track?.artist) seeds.push(track.artist);
    if (track?.name && track?.artist) seeds.push(`${track.artist} ${track.name} 相似`);
  }

  if (profile.mode === 'classic' || profile.wantsClassicCn || profile.mood === 'nostalgic') seeds.push(...SEEDS.classicCn);
  if (profile.mode === 'focus') seeds.push(...SEEDS.focus);
  if (profile.mode === 'night') seeds.push(...SEEDS.night, ...SEEDS.lateNight);
  if (profile.mood && SEEDS[profile.mood]) seeds.push(...SEEDS[profile.mood]);
  if (SEEDS[profile.slot]) seeds.push(...SEEDS[profile.slot]);
  seeds.push(...SEEDS.default);

  return [...new Set(seeds.filter(Boolean))].slice(0, 8);
}

async function gatherCandidates(profile, seeds, target, seedTracks = [], playlistTracks = []) {
  const recommendationBatches = [];
  const playlistCandidates = selectPlaylistCandidates(profile, playlistTracks, target, seedTracks);

  if (shouldUseQQRecommend(profile, seedTracks)) {
    const primary = profile.mode === 'guess' ? 'guess' : 'radar';
    const secondary = primary === 'guess' ? 'radar' : 'guess';
    recommendationBatches.push(
      getRecommendations({ type: primary, limit: target, seedTracks }).then(markSource(`qq-${primary}`)).catch(e => {
        console.warn(`[recommender] QQ ${primary} failed:`, e.message);
        return [];
      }),
      getRecommendations({ type: secondary, limit: Math.ceil(target / 2), seedTracks }).then(markSource(`qq-${secondary}`)).catch(e => {
        console.warn(`[recommender] QQ ${secondary} failed:`, e.message);
        return [];
      })
    );
  }

  const searchBatches = seeds.map(seed =>
    searchSong(seed, 8)
      .then(markSource('qq-search', { sourceQuery: seed }))
      .catch(e => {
        console.warn(`[recommender] search "${seed}" failed:`, e.message);
        return [];
      })
  );

  const batches = await Promise.all([
    ...recommendationBatches,
    ...searchBatches,
  ]);

  return blendCandidateSources(profile, playlistCandidates, batches.flat(), target * 3);
}

function shouldUseQQRecommend(profile, seedTracks) {
  if (profile.wantsSkip) return true;
  if (profile.wantsDirectionShift) return true;
  if (seedTracks.length) return true;
  if (['daily', 'guess', 'random'].includes(profile.mode)) return true;
  if (['night', 'focus', 'classic'].includes(profile.mode)) return false;
  if (!profile.query && profile.wantsRandom) return true;
  if (profile.wantsQQRecommend && !hasSpecificKeyword(profile.query)) return true;
  return false;
}

function hasSpecificKeyword(query = '') {
  return query.replace(/\s/g, '').length >= 3;
}

function scoreTrack(track, profile, recent, index, feedback) {
  let score = 120 - index;
  const name = track.name ?? '';
  const artist = track.artist ?? '';
  const haystack = `${name} ${artist}`.toLowerCase();
  const recentIds = new Set(recent.map(p => String(p.song_id)));
  const recentNames = new Set(recent.map(p => `${p.song_name}|${p.artist}`.toLowerCase()));

  if (recentIds.has(String(track.id))) score -= 180;
  if (recentNames.has(`${name}|${artist}`.toLowerCase())) score -= 160;
  if (recent.slice(0, 5).some(p => p.artist && artist.includes(p.artist))) score -= 20;
  if (/第\d+集|有声|小说|播客|评书|相声|课程|讲座|片花|影视原著|追番|#/.test(haystack)) score -= 220;
  if (track.duration && (track.duration < 75_000 || track.duration > 600_000)) score -= 120;

  const playlistAffinity = getPlaylistAffinity(track, profile.playlistProfile);
  if (playlistAffinity.sameTrack) score += 82;
  if (playlistAffinity.artistCount) score += Math.min(52, playlistAffinity.artistCount * 11);
  if (track.source === 'playlist-cache') {
    if (['daily', 'guess', 'random'].includes(profile.mode)) score += 42;
    if (profile.mode === 'classic' || profile.mood === 'nostalgic') score += 28;
    if (profile.mode === 'night') score += 18;
  }

  for (const fav of FAVORITE_ARTISTS) {
    if (artist.includes(fav)) score += 28;
  }

  if (profile.wantsClassicCn) {
    if (CLASSIC_CN_ARTISTS.some(a => artist.includes(a))) score += 45;
    if (/经典|老歌|怀旧/.test(haystack)) score += 10;
  }

  if (profile.mood === 'focus' && /纯音乐|piano|lofi|久石让|坂本|菅野/i.test(haystack)) score += 35;
  if (profile.mode === 'focus' && /纯音乐|piano|lofi|ambient|久石让|坂本|菅野|轻音乐|学习/i.test(haystack)) score += 45;
  if (profile.mood === 'tired' && /舒缓|安静|piano|lofi|久石让/i.test(haystack)) score += 25;
  if (profile.mood === 'night' && /安静|舒缓|慢|吉他|piano|lofi|ambient|王菲|cigarettes/i.test(haystack)) score += 28;
  if (profile.mode === 'night' && /安静|舒缓|慢|吉他|piano|lofi|ambient|王菲|cigarettes|睡眠/i.test(haystack)) score += 45;
  if (profile.mood === 'night' && /DJ|remix|舞曲|电音|加速|车载/i.test(haystack)) score -= 85;
  if (profile.slot === 'lateNight' && /DJ|remix|舞曲|电音/i.test(haystack)) score -= 70;
  if (/伴奏|karaoke|翻唱|cover|live|remix|片段|铃声|DJ版|3d|环绕|车载|加速|降调|纯享版/i.test(haystack)) score -= 95;

  if (profile.query) {
    for (const token of tokenize(profile.query)) {
      if (haystack.includes(token.toLowerCase())) score += 8;
    }
  }

  const fb = feedbackForTrack(track, feedback);
  score += (fb.complete ?? 0) * 18;
  score += (fb.like ?? 0) * 42;
  score -= (fb.skip ?? 0) * 34;
  score -= (fb.dislike ?? 0) * 90;
  score -= (fb.remove ?? 0) * 26;
  score -= (fb.replace ?? 0) * 24;
  score -= (fb.failed ?? 0) * 120;

  return score;
}

function selectPlaylistCandidates(profile, playlistTracks = [], target = 24, seedTracks = []) {
  if (!playlistTracks.length) return [];

  const scored = playlistTracks
    .map((track, index) => ({
      track,
      score: scorePlaylistCandidate(track, profile, index, seedTracks),
    }))
    .filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score);

  const count = ['daily', 'guess', 'random', 'classic'].includes(profile.mode)
    ? Math.max(target, 24)
    : Math.max(Math.ceil(target * 0.65), 12);

  return scored.slice(0, count).map(item => item.track);
}

function scorePlaylistCandidate(track, profile, index, seedTracks = []) {
  const haystack = `${track.name ?? ''} ${track.artist ?? ''} ${track.album ?? ''}`.toLowerCase();
  let score = 90 - index * 0.35;

  if (['daily', 'guess', 'random'].includes(profile.mode)) score += 55;
  if (profile.mode === 'classic' || profile.wantsClassicCn || profile.mood === 'nostalgic') score += 42;
  if (profile.mode === 'night' || profile.mood === 'night') score += /安静|舒缓|慢|冬天|秘密|梦|泪|海|吉他|piano|lofi|夜/i.test(haystack) ? 52 : 16;
  if (profile.mode === 'focus') score += /纯音乐|piano|lofi|ambient|钢琴|久石让|坂本|菅野|轻音乐|学习|工作/i.test(haystack) ? 68 : -95;
  if (profile.mood === 'tired') score += /舒缓|安静|梦|慢|piano|lofi/i.test(haystack) ? 38 : 0;

  if (profile.query) {
    for (const token of tokenize(profile.query)) {
      if (haystack.includes(token.toLowerCase())) score += 24;
    }
  }

  for (const seed of seedTracks) {
    if (seed?.artist && track.artist?.includes(seed.artist)) score += 36;
    if (seed?.name && haystack.includes(seed.name.toLowerCase())) score += 28;
  }

  if (/DJ|remix|舞曲|电音|加速|车载|片段|铃声|伴奏|karaoke|cover|翻唱/i.test(haystack)) score -= 120;
  if (track.duration && (track.duration < 75_000 || track.duration > 600_000)) score -= 90;

  return score;
}

function buildRecommendationProfile(input, mode) {
  return {
    ...buildProfile(input, mode),
    playlistProfile: getPlaylistProfile(),
  };
}

function blendCandidateSources(profile, playlistCandidates, remoteCandidates, maxCount) {
  if (!playlistCandidates.length) return remoteCandidates.slice(0, maxCount);
  if (!remoteCandidates.length) return playlistCandidates.slice(0, maxCount);

  const headCount = Math.min(playlistCandidates.length, Math.ceil(maxCount * 0.38));
  if (profile.wantsQQRecommend || profile.wantsSkip) {
    const remoteHead = Math.min(remoteCandidates.length, Math.ceil(maxCount * 0.28));
    return uniqueTracks([
      ...remoteCandidates.slice(0, remoteHead),
      ...playlistCandidates,
      ...remoteCandidates.slice(remoteHead),
    ]).slice(0, maxCount);
  }

  return uniqueTracks([
    ...playlistCandidates.slice(0, headCount),
    ...remoteCandidates,
    ...playlistCandidates.slice(headCount),
  ]).slice(0, maxCount);
}

function getPlaylistAffinity(track, playlistProfile = {}) {
  const signatures = playlistProfile.signatures ? new Set(playlistProfile.signatures) : new Set();
  const sameTrack = signatures.has(trackSignature(track));
  const artist = String(track?.artist ?? '');
  const artistCount = (playlistProfile.topArtists ?? []).reduce((total, item) => {
    if (!item?.name) return total;
    return artist.includes(item.name) || item.name.includes(artist)
      ? total + item.count
      : total;
  }, 0);

  return { sameTrack, artistCount };
}

function pickDiverse(scored, limit, profile = {}) {
  const picked = [];
  const artists = new Map();
  const remoteAvailable = scored.some(item => item.score >= -40 && item.track.source !== 'playlist-cache');
  const maxPlaylist = profile.wantsQQRecommend && remoteAvailable
    ? Math.max(2, Math.ceil(limit * 0.58))
    : Infinity;
  let playlistPicked = 0;

  for (const item of scored) {
    if (item.score < -40) continue;
    const artist = item.track.artist || 'unknown';
    if ((artists.get(artist) ?? 0) >= 2) continue;
    if (item.track.source === 'playlist-cache' && playlistPicked >= maxPlaylist) continue;

    picked.push(item.track);
    if (item.track.source === 'playlist-cache') playlistPicked += 1;
    artists.set(artist, (artists.get(artist) ?? 0) + 1);
    if (picked.length >= limit) break;
  }

  if (picked.length < limit) {
    const pickedKeys = new Set(picked.map(trackKey));
    for (const item of scored) {
      if (item.score < -40) continue;
      const key = trackKey(item.track);
      if (!key || pickedKeys.has(key)) continue;
      const artist = item.track.artist || 'unknown';
      if ((artists.get(artist) ?? 0) >= 2) continue;

      picked.push(item.track);
      pickedKeys.add(key);
      artists.set(artist, (artists.get(artist) ?? 0) + 1);
      if (picked.length >= limit) break;
    }
  }

  return picked;
}

function uniqueTracks(tracks) {
  const seen = new Set();
  const out = [];

  for (const track of tracks) {
    const key = trackKey(track);
    const signature = trackSignature(track);
    if (!key || seen.has(key) || seen.has(signature)) continue;
    seen.add(key);
    seen.add(signature);
    out.push(track);
  }

  return out;
}

function trackKey(track) {
  if (!track) return '';
  if (track.provider && track.id) return `${track.provider}:${track.id}`;
  return `${track.name ?? ''}|${track.artist ?? ''}`.toLowerCase();
}

function trackSignature(track) {
  const name = String(track?.name ?? '')
    .replace(/\s*[\(（\[].*?[\)）\]]\s*/g, '')
    .replace(/\s+/g, '')
    .toLowerCase();
  const artist = String(track?.artist ?? '').replace(/\s+/g, '').toLowerCase();
  return `${name}|${artist}`;
}

function buildSay(track, profile, reason) {
  if (!track) return '先留一点安静，等我找到更合适的歌。';
  if (reason === 'skip') {
    return pickLine(track, [
      `这首先放过，换到《${track.name}》。`,
      `收到，先越过它，接《${track.name}》。`,
    ]);
  }
  if (reason === 'direction-shift') {
    return pickLine(track, [
      `换个方向，先把《${track.name}》推上来。`,
      `频道转个弯，听《${track.name}》。`,
      `这次换条路，接《${track.name}》。`,
    ]);
  }
  const fromPlaylist = track.source === 'playlist-cache';
  const expanded = !fromPlaylist && profile.playlistProfile?.trackCount;

  if (profile.mode === 'daily') {
    return fromPlaylist
      ? pickLine(track, [
          `今天先从你的歌单里翻到《${track.name}》。`,
          `这首在你的歌单气味里，先放《${track.name}》。`,
        ])
      : pickLine(track, [
          `顺着你的歌单口味扩一首，《${track.name}》。`,
          `QQ 推荐里这首贴近你，放《${track.name}》。`,
        ]);
  }

  if (profile.mode === 'guess') {
    return fromPlaylist
      ? pickLine(track, [
          `按你的收藏脉络，先让《${track.name}》出来。`,
          `这首像是你会留住的歌，《${track.name}》。`,
        ])
      : pickLine(track, [
          `从相近口味里拎一首，《${track.name}》。`,
          `顺着最近的方向，接到《${track.name}》。`,
        ]);
  }

  if (profile.wantsClassicCn) return `回到老味道，先把《${track.name}》放上来。`;
  if (profile.mood === 'focus') return `这段不抢注意力，放《${track.name}》。`;
  if (profile.mood === 'night') {
    return fromPlaylist
      ? `夜里别太用力，先听《${track.name}》。`
      : `把房间放慢一点，接到《${track.name}》。`;
  }
  if (profile.slot === 'lateNight') return `夜深了，声音收轻，放《${track.name}》。`;
  if (expanded) return `顺着你的歌单往外走，听《${track.name}》。`;
  return `频道往前走，接一首《${track.name}》。`;
}

function pickLine(track, lines) {
  const seed = String(track.id ?? `${track.name}${track.artist}`);
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  return lines[hash % lines.length];
}

function buildReason(tracks, profile, reason) {
  const names = tracks.map(t => `《${t.name}》`).join('、') || '无';
  const sources = describeSourceCounts(tracks);
  const profileSource = profile.playlistProfile?.trackCount ? `歌单画像${profile.playlistProfile.trackCount}首` : '无歌单画像';
  const feedback = 'feedback参与扣分/加分';
  const trigger = reason ?? 'radio';
  return `来源=${sources || '本地过滤'}；${profileSource}；${feedback}；触发=${trigger}；mode=${profile.mode}；slot=${profile.slot}；mood=${profile.mood ?? 'none'}；tracks=${names}`;
}

function buildTrace(tracks, profile, reason) {
  return {
    trigger: reason ?? 'radio',
    mode: profile.mode,
    slot: profile.slot,
    mood: profile.mood ?? null,
    sources: countSources(tracks),
    head: tracks[0] ? `${tracks[0].name} - ${tracks[0].artist ?? ''}` : null,
    queueSize: tracks.length,
  };
}

function markSource(source, extra = {}) {
  return tracks => (tracks ?? []).map(track => ({
    ...track,
    ...extra,
    source: track.source ?? source,
  }));
}

function describeSourceCounts(tracks = []) {
  const counts = countSources(tracks);
  return Object.entries(counts)
    .map(([source, count]) => `${source}${count}`)
    .join('+');
}

function countSources(tracks = []) {
  return tracks.reduce((acc, track) => {
    const label = sourceLabel(track.source);
    acc[label] = (acc[label] ?? 0) + 1;
    return acc;
  }, {});
}

function sourceLabel(source = '') {
  if (source === 'playlist-cache') return '歌单缓存';
  if (/qq-(radar|guess)/i.test(source)) return 'QQ推荐';
  if (/qq-search/i.test(source)) return '关键词搜索';
  if (/mock/i.test(source)) return 'Mock';
  return '候选过滤';
}

function cleanupInput(input) {
  return input
    .replace(/^(播放|放一首|来一首|来首|搜索|找歌|推荐|随便|随机|换一首|切歌|下一首|再切|不要这首|夜晚慢听|夜晚|慢听|睡前|安静点|专注工作|专注|工作|play\s+)/i, '')
    .replace(/^(日推|每日推荐|猜你喜欢|雷达推荐)$/i, '')
    .replace(/(歌|音乐|一下|吧|呗|给我|帮我)/g, '')
    .trim();
}

function detectMood(text) {
  if (/夜晚慢听|夜晚|慢听|睡前|安静/i.test(text)) return 'night';
  if (/工作|专注|写代码|学习/i.test(text)) return 'focus';
  if (/累|困|疲惫|放松/i.test(text)) return 'tired';
  if (/开心|爽|好心情/i.test(text)) return 'bright';
  if (/难过|不开心|低落/i.test(text)) return 'tired';
  if (/想家|怀念|老歌|经典|怀旧/i.test(text)) return 'nostalgic';
  return null;
}

function normalizeMode(mode) {
  if (!mode) return null;
  const value = String(mode).toLowerCase();
  if (['daily', 'guess', 'night', 'focus', 'classic', 'random', 'skip', 'direction'].includes(value)) return value;
  return null;
}

function detectMode(text, mood, slot) {
  if (/换方向|换个方向|换一种|换个口味|换路子|不一样/i.test(text)) return 'direction';
  if (/换一首|再切|不要这首|切歌|下一首/i.test(text)) return 'skip';
  if (/日推|每日推荐|每日|今天推荐/i.test(text)) return 'daily';
  if (/猜你喜欢|雷达|猜我|懂我/i.test(text)) return 'guess';
  if (/华语经典|老歌|经典|怀旧|老味道/i.test(text)) return 'classic';
  if (/专注|工作|写代码|学习|不打扰/i.test(text)) return 'focus';
  if (/夜晚慢听|夜晚|慢听|睡前|安静/i.test(text) || mood === 'night') return 'night';
  if (/随便|随机|不知道|来一首|来首|推荐|电台/i.test(text)) return 'random';
  return slot;
}

function feedbackForTrack(track, feedback) {
  if (!track || !feedback) return {};
  const id = track.id != null ? String(track.id) : '';
  if (id && feedback.byId?.has(id)) return feedback.byId.get(id);
  const signature = trackSignature(track);
  return feedback.bySignature?.get(signature) ?? {};
}

function timeSlot(hour) {
  if (hour >= 7 && hour < 9) return 'morning';
  if (hour >= 9 && hour < 12) return 'focus';
  if (hour >= 12 && hour < 14) return 'noon';
  if (hour >= 14 && hour < 18) return 'afternoon';
  if (hour >= 18 && hour < 21) return 'evening';
  if (hour >= 21 && hour < 24) return 'night';
  return 'lateNight';
}

function tokenize(text) {
  return text.split(/[\s,，。/]+/).filter(t => t.length >= 2);
}

function readUserFile(file) {
  try {
    return fs.readFileSync(path.join(ROOT, 'user', file), 'utf-8');
  } catch {
    return '';
  }
}
