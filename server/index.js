/**
 * Musicio Server — 入口
 *
 * HTTP CONTRACT (PWA ↔ server):
 *   POST /api/chat          ← 用户消息 → DJ 响应
 *   GET  /api/now           ← 当前正在播放
 *   POST /api/next          ← 切下一首 (mutating, 不能用 GET)
 *   POST /api/queue/play    ← 播放队列指定位置
 *   POST /api/queue/remove  ← 移除队列指定位置
 *   POST /api/queue/replace ← 替换队列指定位置
 *   POST /api/feedback      ← 记录播放反馈
 *   GET  /api/taste         ← 用户语料快照
 *   GET  /api/plan/today    ← 今日声音规划
 *   GET  /api/scheduler/status  ← Scheduler 状态
 *   POST /api/scheduler/trigger ← 手动触发 scheduler
 *   GET  /api/history       ← 最近播放
 *   GET  /api/voice/models  ← Fish 公开声音搜索
 *   POST /api/voice/preview ← Fish 声音试听
 *   WS   /stream            ← 推送事件流
 *
 * 静态资源:
 *   /tts/<hash>.mp3         ← TTS 缓存文件
 *   /                       ← PWA
 */

import 'dotenv/config';
import express from 'express';
import { createServer } from 'http';
import { WebSocketServer } from 'ws';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

import { route } from './router.js';
import { broadcast, setBroadcastHandler } from './events.js';
import { getRecentPlays, getPlan, recordFeedback } from './state.js';
import { getSchedulerStatus, startScheduler, triggerScheduler } from './scheduler.js';
import { synthesize, ttsUrl } from './tts.js';
import { getCurrentWeather, getWeatherStatus } from './weather.js';
import { getCalendarStatus, getUpcomingEvents } from './calendar.js';
import { getContextDebug, getDiagnostics } from './diagnostics.js';
import {
  getNowPlaying,
  getTrackUrlStatus,
  getQueue,
  advance,
  ingestDecision,
  appendToQueue,
  refreshNowPlayingUrl,
  playQueueTrack,
  removeQueueTrack,
  replaceQueueTrack,
} from './player.js';
import { askAI, getAIStatus } from './ai/index.js';
import { searchSong, getSongUrl, getLyric, getPlaylist, getRecommendations, getMusicStatus } from './music/index.js';
import { getMockAudioBuffer } from './music/mock.js';
import {
  extractPlaylistId,
  getPlaylistsStatus,
  refreshConfiguredPlaylists,
  refreshPlaylistCache,
  savePlaylistConfig,
} from './playlists.js';
import { recommendDecision, recommendTracks } from './recommender.js';
import {
  getFishBillingStatus,
  getFishVoiceStatus,
  previewFishVoice,
  saveFishApiKey,
  saveFishVoice,
  searchFishVoices,
} from './voice/fish.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const RECOMMEND_LIMIT = 7;
const QUEUE_LOW_WATER = readIntEnv('QUEUE_LOW_WATER', 3);
const QUEUE_TARGET_SIZE = readIntEnv('QUEUE_TARGET_SIZE', 6);

const app = express();
const server = createServer(app);
const wss = new WebSocketServer({ server, path: '/stream' });

app.use(cors());
app.use(express.json());

// ── 静态资源 ──────────────────────────────────────────────
app.use('/tts', express.static(path.join(ROOT, 'cache', 'tts')));
app.use(express.static(path.join(ROOT, 'pwa')));

app.get('/mock-audio/:id.wav', (req, res) => {
  const buffer = getMockAudioBuffer(req.params.id);
  res.setHeader('Content-Type', 'audio/wav');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.send(buffer);
});

// ── WebSocket 广播 ────────────────────────────────────────
setBroadcastHandler(data => {
  const msg = JSON.stringify(data);
  wss.clients.forEach(client => {
    if (client.readyState === 1) client.send(msg);
  });
});

wss.on('connection', ws => {
  console.log('[ws] client connected');
  ws.send(JSON.stringify({ event: 'connected', message: '欢迎收听 Musicio 电台 🎙️' }));
  // 新连进来直接同步当前播放
  const np = getNowPlaying();
  if (np) ws.send(JSON.stringify({ event: 'sync', nowPlaying: np, queue: getQueue() }));
  ws.on('close', () => console.log('[ws] client disconnected'));
});

// ── POST /api/chat ────────────────────────────────────────
app.post('/api/chat', async (req, res) => {
  const { message, weatherData } = req.body ?? {};
  if (!message) return res.status(400).json({ error: 'message required' });

  try {
    const decision = await route(message, { weatherData });

    // TTS 合成 say (聊天触发的 TTS 通过 HTTP 响应回传, 同时也广播给其他 WS 客户端)
    let sayTtsUrl = null;
    if (decision.say) {
      try {
        const filePath = await synthesize(decision.say);
        if (filePath) sayTtsUrl = ttsUrl(filePath);
      } catch (e) {
        console.error('[/api/chat] TTS error:', e.message);
      }
    }

    if (sayTtsUrl) {
      broadcast({ event: 'tts', say: decision.say, ttsUrl: sayTtsUrl });
    }

    res.json({ ...decision, sayTtsUrl });
  } catch (e) {
    console.error('[/api/chat] error:', e);
    res.status(500).json({ error: e.message });
  }
});

// ── GET /api/now ──────────────────────────────────────────
app.get('/api/now', (req, res) => {
  res.json({ nowPlaying: getNowPlaying(), queue: getQueue() });
});

// ── POST /api/next ────────────────────────────────────────
// 注意: 切歌是 mutating, 用 POST. (老代码用的 GET 已修正)
app.post('/api/next', async (req, res) => {
  try {
    const next = await advance({ source: 'api-next' });
    if (next) {
      const refill = await refillQueueIfNeeded({
        reason: 'advance-low-water',
        input: `${next.artist ?? ''} ${next.name ?? ''} 相似`.trim(),
        mode: next.mode,
        seedTracks: [next],
      });
      return res.json({
        track: next,
        queue: refill.queue,
        generated: false,
        refilled: refill.refilled,
      });
    }

    const now = getNowPlaying();
    const query = req.body?.query
      ?? (now ? `${now.artist} ${now.name} 相似` : '适合现在听的中文流行');
    const normalized = await recommendDecision({
      input: query,
      seedTracks: now ? [now] : [],
      limit: RECOMMEND_LIMIT,
      reason: 'manual-next',
    });

    let sayTtsUrl = null;
    if (normalized.say) {
      try {
        const filePath = await synthesize(normalized.say);
        if (filePath) sayTtsUrl = ttsUrl(filePath);
      } catch (e) {
        console.error('[/api/next] TTS error:', e.message);
      }
    }

    const playback = await ingestDecision(normalized, { trigger: 'manual-next', ttsUrl: sayTtsUrl });
    const refill = await refillQueueIfNeeded({
      reason: 'generated-low-water',
      input: query,
      mode: normalized.mode,
      seedTracks: [playback.nowPlaying].filter(Boolean),
    });
    res.json({
      track: playback.nowPlaying,
      queue: refill.queue,
      generated: true,
      refilled: refill.refilled,
      say: normalized.say,
      sayTtsUrl,
    });
  } catch (e) {
    console.error('[/api/next] error:', e);
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/player/failed-next', requireLocalOrigin, async (req, res) => {
  try {
    const failedTrack = req.body?.track ?? getNowPlaying() ?? {};
    const mode = req.body?.mode ?? failedTrack?.mode ?? getNowPlaying()?.mode ?? null;
    const failure = classifyPlaybackFailure(failedTrack, req.body?.meta);

    if (failure.recoverable) {
      const refreshed = await refreshNowPlayingUrl({ failureKind: failure.kind });
      if (refreshed) {
        return res.json({
          ok: true,
          event: 'url-refreshed',
          recovered: true,
          failure,
          track: refreshed,
          queue: getQueue(),
          generated: false,
          refilled: false,
          say: recoverySay(failure.kind),
        });
      }
    }

    recordFeedback({
      action: 'failed',
      track: failedTrack,
      mode,
      meta: {
        ...(req.body?.meta && typeof req.body.meta === 'object' ? req.body.meta : {}),
        source: 'audio-error',
        kind: failure.kind,
        recoverable: failure.recoverable,
        recovered: false,
        penalize: failure.penalize,
      },
    });

    const next = await advance({ source: 'failed-next' });
    if (next) {
      const refill = await refillQueueIfNeeded({
        reason: 'failed-low-water',
        input: `${next.artist ?? ''} ${next.name ?? ''} 相似`.trim(),
        mode: next.mode ?? mode,
        seedTracks: [failedTrack, next].filter(Boolean),
      });
      return res.json({
        ok: true,
        event: 'failed-next',
        track: next,
        queue: refill.queue,
        generated: false,
        refilled: refill.refilled,
        say: `这首音频失效，换到《${next.name}》。`,
      });
    }

    const query = req.body?.query
      ?? (failedTrack?.name ? `${failedTrack.artist ?? ''} ${failedTrack.name} 相似` : '换一首适合现在听的歌');
    const normalized = await recommendDecision({
      input: query,
      mode,
      seedTracks: failedTrack?.name ? [failedTrack] : [],
      excludeTracks: failedTrack?.name ? [failedTrack] : [],
      limit: RECOMMEND_LIMIT,
      reason: 'playback-failed',
    });

    let sayTtsUrl = null;
    if (normalized.say) {
      try {
        const filePath = await synthesize(normalized.say);
        if (filePath) sayTtsUrl = ttsUrl(filePath);
      } catch (e) {
        console.error('[/api/player/failed-next] TTS error:', e.message);
      }
    }

    const playback = await ingestDecision(normalized, {
      trigger: 'playback-failed',
      ttsUrl: sayTtsUrl,
      failureSay: '这首音频失效，先换一个方向。',
    });

    const refill = await refillQueueIfNeeded({
      reason: 'failed-generated-low-water',
      input: query,
      mode: normalized.mode ?? mode,
      seedTracks: [playback.nowPlaying].filter(Boolean),
    });

    res.json({
      ok: true,
      event: 'failed-next',
      track: playback.nowPlaying,
      queue: refill.queue,
      generated: true,
      refilled: refill.refilled,
      say: normalized.say,
      sayTtsUrl,
    });
  } catch (e) {
    console.error('[/api/player/failed-next] error:', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ── Queue controls ───────────────────────────────────────
app.post('/api/queue/play', requireLocalOrigin, async (req, res) => {
  try {
    const index = parseQueueIndex(req.body?.index);
    if (index == null) return res.status(400).json({ ok: false, error: 'valid index required' });

    const track = await playQueueTrack(index);
    if (!track) return res.status(404).json({ ok: false, error: 'queue item not found or not playable' });

    res.json({
      ok: true,
      event: 'queue-play',
      say: `切到队列里的《${track.name}》。`,
      track,
      nowPlaying: track,
      queue: getQueue(),
    });
  } catch (e) {
    console.error('[/api/queue/play] error:', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.post('/api/queue/remove', requireLocalOrigin, (req, res) => {
  const index = parseQueueIndex(req.body?.index);
  if (index == null) return res.status(400).json({ ok: false, error: 'valid index required' });

  const removed = removeQueueTrack(index);
  if (!removed) return res.status(404).json({ ok: false, error: 'queue item not found' });
  recordFeedback({
    action: 'remove',
    track: removed,
    mode: req.body?.mode ?? null,
    meta: { source: 'queue', index },
  });

  res.json({ ok: true, event: 'queue-remove', removed, queue: getQueue() });
});

app.post('/api/queue/replace', requireLocalOrigin, async (req, res) => {
  try {
    const index = parseQueueIndex(req.body?.index);
    if (index == null) return res.status(400).json({ ok: false, error: 'valid index required' });

    const queue = getQueue(50);
    const target = queue[index];
    if (!target) return res.status(404).json({ ok: false, error: 'queue item not found' });

    recordFeedback({
      action: 'replace',
      track: target,
      mode: req.body?.mode ?? null,
      meta: { source: 'queue', index },
    });

    const now = getNowPlaying();
    const candidates = await recommendTracks({
      input: req.body?.input ?? '',
      mode: req.body?.mode,
      seedTracks: [now, target].filter(Boolean),
      excludeTracks: [now, ...queue].filter(Boolean),
      limit: 5,
    });

    let replacement = null;
    for (const candidate of candidates) {
      replacement = await replaceQueueTrack(index, { ...candidate, mode: req.body?.mode }, 'queue/replace');
      if (replacement) break;
    }

    if (!replacement) return res.status(404).json({ ok: false, error: 'no playable replacement found' });
    res.json({ ok: true, event: 'queue-replace', replaced: target, replacement, queue: getQueue() });
  } catch (e) {
    console.error('[/api/queue/replace] error:', e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.post('/api/feedback', requireLocalOrigin, (req, res) => {
  const allowed = new Set(['complete', 'skip', 'like', 'dislike', 'remove', 'replace', 'failed']);
  const action = req.body?.action;
  if (!allowed.has(action)) return res.status(400).json({ ok: false, error: 'unsupported feedback action' });

  recordFeedback({
    action,
    track: req.body?.track ?? getNowPlaying() ?? {},
    mode: req.body?.mode ?? null,
    meta: req.body?.meta ?? null,
  });
  res.json({ ok: true });
});

// ── GET /api/recommend/test ──────────────────────────────
app.get('/api/recommend/test', async (req, res) => {
  try {
    const input = req.query.input || '随便来首歌';
    const tracks = await recommendTracks({ input, limit: Number(req.query.limit ?? RECOMMEND_LIMIT) });
    res.json({ ok: true, input, count: tracks.length, tracks });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ── GET /api/taste ────────────────────────────────────────
app.get('/api/taste', (req, res) => {
  const tasteFile = path.join(ROOT, 'user', 'taste.md');
  const taste = fs.existsSync(tasteFile)
    ? fs.readFileSync(tasteFile, 'utf-8')
    : '(尚未设置口味偏好)';
  res.json({ taste });
});

// ── GET /api/plan/today ───────────────────────────────────
app.get('/api/plan/today', (req, res) => {
  const date = new Intl.DateTimeFormat('sv-SE', {
    timeZone: process.env.SCHEDULER_TIMEZONE || 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  const plan = getPlan(date);
  res.json({ date, plan: plan?.content ?? null });
});

app.get('/api/scheduler/status', requireLocalOrigin, (req, res) => {
  res.json({ ok: true, scheduler: getSchedulerStatus() });
});

app.post('/api/scheduler/trigger', requireLocalOrigin, async (req, res) => {
  try {
    const type = req.body?.type ?? 'hourly';
    const result = await triggerScheduler(type, {
      limit: req.body?.limit,
      trace: `api:scheduler:${type}`,
    });
    res.json(result);
  } catch (e) {
    res.status(400).json({ ok: false, error: e.message, scheduler: getSchedulerStatus() });
  }
});

// ── GET /api/history ─────────────────────────────────────
app.get('/api/history', (req, res) => {
  const plays = getRecentPlays(20);
  res.json({ plays });
});

// ── GET /api/providers ───────────────────────────────────
app.get('/api/providers', (req, res) => {
  res.json({
    ai: getAIStatus(),
    music: getMusicStatus(),
    tts: getFishVoiceStatus(),
    weather: getWeatherStatus(),
    calendar: getCalendarStatus(),
  });
});

app.get('/api/weather', requireLocalOrigin, async (req, res) => {
  try {
    const weather = await getCurrentWeather({ forceRefresh: req.query.refresh === 'true' });
    res.json({ ok: true, status: getWeatherStatus(), weather });
  } catch (e) {
    res.status(500).json({ ok: false, status: getWeatherStatus(), error: e.message });
  }
});

app.get('/api/calendar', requireLocalOrigin, async (req, res) => {
  try {
    const events = await getUpcomingEvents({
      forceRefresh: req.query.refresh === 'true',
      hours: req.query.hours,
      limit: req.query.limit,
    });
    res.json({ ok: true, status: getCalendarStatus(), events });
  } catch (e) {
    res.status(500).json({ ok: false, status: getCalendarStatus(), error: e.message });
  }
});

app.get('/api/context/debug', requireLocalOrigin, async (req, res) => {
  try {
    const debug = await getContextDebug({
      userInput: req.query.input,
      raw: req.query.raw === 'true',
    });
    res.json(debug);
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.get('/api/diagnostics', requireLocalOrigin, (req, res) => {
  try {
    res.json(getDiagnostics());
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.get('/api/lyric', requireLocalOrigin, async (req, res) => {
  try {
    let track = null;

    if (req.query.q) {
      const results = await searchSong(String(req.query.q), 1);
      track = results[0] ?? null;
    } else if (req.query.id || req.query.mid || req.query.mediaMid) {
      track = {
        provider: req.query.provider || getMusicStatus().provider,
        id: req.query.id ? String(req.query.id) : '',
        mid: req.query.mid ? String(req.query.mid) : '',
        mediaMid: req.query.mediaMid ? String(req.query.mediaMid) : '',
        name: req.query.name ? String(req.query.name) : '',
        artist: req.query.artist ? String(req.query.artist) : '',
      };
    } else {
      track = getNowPlaying();
    }

    if (!track) return res.status(404).json({ ok: false, error: 'track required' });

    const lyric = await getLyric(track);
    res.json({
      ok: true,
      track: summarizeTrack(track),
      lyric,
    });
  } catch (e) {
    res.status(500).json({ ok: false, provider: getMusicStatus(), error: e.message });
  }
});

// ── QQ playlist config / health ──────────────────────────
app.get('/api/music/playlists', requireLocalOrigin, (req, res) => {
  res.json({ ok: true, ...getPlaylistsStatus() });
});

app.post('/api/music/playlists/config', requireLocalOrigin, (req, res) => {
  try {
    const playlists = Array.isArray(req.body?.playlists) ? req.body.playlists : [];
    const config = savePlaylistConfig(playlists);
    res.json({ ok: true, ...getPlaylistsStatus(), config });
  } catch (e) {
    res.status(400).json({ ok: false, error: e.message });
  }
});

app.post('/api/music/playlists/refresh', requireLocalOrigin, async (req, res) => {
  try {
    const result = await refreshConfiguredPlaylists({
      id: req.body?.id,
      probeLimit: req.body?.probeLimit,
    });
    res.json(result);
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message, status: getPlaylistsStatus() });
  }
});

// ── Fish voice models ────────────────────────────────────
app.get('/api/voice/status', (req, res) => {
  res.json(getFishVoiceStatus());
});

app.get('/api/voice/billing', requireLocalOrigin, async (req, res) => {
  try {
    res.json({ ok: true, billing: await getFishBillingStatus() });
  } catch (e) {
    res.status(e.status || 500).json({ ok: false, error: e.message });
  }
});

app.get('/api/voice/models', requireLocalOrigin, async (req, res) => {
  try {
    const result = await searchFishVoices({
      query: req.query.query,
      language: req.query.language || 'zh',
      pageSize: req.query.pageSize || 12,
      pageNumber: req.query.pageNumber || 1,
      sortBy: req.query.sortBy || 'task_count',
      self: req.query.self === 'true' ? true : req.query.self === 'false' ? false : undefined,
    });
    res.json({ ok: true, ...result });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.post('/api/voice/api-key', requireLocalOrigin, (req, res) => {
  try {
    res.json({ ok: true, status: saveFishApiKey(req.body?.apiKey) });
  } catch (e) {
    res.status(400).json({ ok: false, error: e.message });
  }
});

app.post('/api/voice/config', requireLocalOrigin, (req, res) => {
  try {
    res.json({
      ok: true,
      status: saveFishVoice(req.body?.referenceId, { ttsModel: req.body?.ttsModel }),
    });
  } catch (e) {
    res.status(400).json({ ok: false, error: e.message });
  }
});

app.post('/api/voice/preview', requireLocalOrigin, async (req, res) => {
  try {
    const ttsUrl = await previewFishVoice(req.body?.referenceId, req.body?.text);
    res.json({ ok: true, ttsUrl });
  } catch (e) {
    res.status(e.status || 500).json({ ok: false, error: e.message });
  }
});

// ── POST /api/ai/test ────────────────────────────────────
app.post('/api/ai/test', async (req, res) => {
  try {
    const prompt = req.body?.message ?? '测试 Musicio AI provider，返回一段短 DJ 播报和一首 demo 歌。';
    const decision = await askAI(prompt, {
      trace: 'diagnostic:ai-test',
      musicResults: [{
        provider: 'mock',
        id: 'mock-night-drive',
        name: 'Night Drive Loop',
        artist: 'Musicio Demo',
      }],
    });
    res.json({ ok: true, provider: getAIStatus(), decision });
  } catch (e) {
    res.status(500).json({ ok: false, provider: getAIStatus(), error: e.message });
  }
});

// ── POST /api/music/test ─────────────────────────────────
app.post('/api/music/test', async (req, res) => {
  try {
    const query = req.body?.query ?? 'demo';
    const results = await searchSong(query, 5);
    const first = results[0] ?? null;
    const playable = first ? await getSongUrl(first) : null;
    res.json({
      ok: true,
      provider: getMusicStatus(),
      query,
      results,
      playable: playable ? summarizePlayable(playable) : null,
    });
  } catch (e) {
    res.status(500).json({ ok: false, provider: getMusicStatus(), error: e.message });
  }
});

// ── POST /api/music/playlist/test ────────────────────────
app.post('/api/music/playlist/test', async (req, res) => {
  try {
    const id = extractPlaylistId(req.body?.id ?? req.body?.url);
    if (!id) return res.status(400).json({ ok: false, error: 'playlist id required' });
    const tracks = await getPlaylist(id);
    res.json({
      ok: true,
      provider: getMusicStatus(),
      id,
      count: tracks.length,
      tracks: tracks.slice(0, 20),
    });
  } catch (e) {
    res.status(500).json({ ok: false, provider: getMusicStatus(), error: e.message });
  }
});

app.post('/api/music/playlist/health', requireLocalOrigin, async (req, res) => {
  try {
    const id = extractPlaylistId(req.body?.id ?? req.body?.url);
    if (!id) return res.status(400).json({ ok: false, error: 'playlist id required' });
    const summary = await refreshPlaylistCache({
      id,
      name: req.body?.name,
      description: req.body?.description,
    }, {
      probeLimit: req.body?.probeLimit,
    });
    res.json({ ok: summary.playableCount > 0, playlist: summary });
  } catch (e) {
    res.status(500).json({ ok: false, provider: getMusicStatus(), error: e.message });
  }
});

// ── GET /api/music/recommend/test ───────────────────────
app.get('/api/music/recommend/test', async (req, res) => {
  try {
    const type = req.query.type || 'radar';
    const limit = Number(req.query.limit ?? 10);
    const tracks = await getRecommendations({ type, limit });
    res.json({ ok: true, provider: getMusicStatus(), type, count: tracks.length, tracks });
  } catch (e) {
    res.status(500).json({ ok: false, provider: getMusicStatus(), error: e.message });
  }
});

function normalizeDecisionTracks(decision, candidates = []) {
  if (!decision?.play?.length) return decision;
  if (!candidates.length) return { ...decision, play: [] };

  const resolved = decision.play
    .map(track => findCandidate(track, candidates))
    .filter(Boolean);

  return { ...decision, play: resolved };
}

function requireLocalOrigin(req, res, next) {
  const origin = req.get('origin');
  if (!origin) return next();

  try {
    const originUrl = new URL(origin);
    if (originUrl.host === req.get('host')) return next();
  } catch {
    // fall through
  }

  res.status(403).json({ ok: false, error: 'local origin required' });
}

function parseQueueIndex(value) {
  const index = Number(value);
  if (!Number.isInteger(index) || index < 0) return null;
  return index;
}

function classifyPlaybackFailure(track, meta = null) {
  const status = getTrackUrlStatus(track);
  const code = Number(meta?.code ?? 0);

  if (['missing-url', 'url-expired', 'url-near-expiry'].includes(status.kind)) {
    return {
      kind: status.kind,
      code: Number.isFinite(code) && code > 0 ? code : null,
      recoverable: true,
      penalize: false,
      urlStatus: status,
    };
  }

  if (code === 1) return { kind: 'media-aborted', code, recoverable: false, penalize: false, urlStatus: status };
  if (code === 2) return { kind: 'media-network', code, recoverable: true, penalize: false, urlStatus: status };
  if (code === 3) return { kind: 'media-decode', code, recoverable: false, penalize: true, urlStatus: status };
  if (code === 4) return { kind: 'media-source-not-supported', code, recoverable: true, penalize: true, urlStatus: status };
  return { kind: 'media-unknown', code: null, recoverable: true, penalize: false, urlStatus: status };
}

function recoverySay(kind) {
  if (kind === 'url-expired' || kind === 'url-near-expiry') return '这首链接过期了，我重新接上。';
  if (kind === 'media-network') return '刚才网络断了一下，我重新接上这首。';
  return '这首音频刚才没接稳，我重新连一次。';
}

async function refillQueueIfNeeded(options = {}) {
  const queue = getQueue(50);
  if (queue.length >= QUEUE_LOW_WATER) {
    return { refilled: false, appended: [], queue: getQueue() };
  }

  const now = getNowPlaying();
  const needed = Math.max(0, QUEUE_TARGET_SIZE - queue.length);
  if (!needed) return { refilled: false, appended: [], queue: getQueue() };

  const candidates = await recommendTracks({
    input: options.input ?? '',
    mode: options.mode ?? now?.mode,
    seedTracks: [now, ...(options.seedTracks ?? [])].filter(Boolean),
    excludeTracks: [now, ...queue, ...(options.excludeTracks ?? [])].filter(Boolean),
    limit: Math.max(needed + 3, needed),
  });

  const appended = await appendToQueue(candidates, {
    reason: options.reason ?? 'queue/refill',
    mode: options.mode ?? now?.mode,
    max: needed,
  });

  return { refilled: appended.length > 0, appended, queue: getQueue() };
}

function readIntEnv(name, fallback) {
  const value = Number(process.env[name]);
  if (!Number.isFinite(value) || value < 0) return fallback;
  return Math.floor(value);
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

function ensureNextDecision(decision, candidates = []) {
  if (decision.play?.length) return decision;
  const fallback = candidates[0];
  if (!fallback) return decision;

  return {
    ...decision,
    say: decision.say || `接下来听《${fallback.name}》。`,
    play: [fallback],
    reason: decision.reason || '队列为空，使用 QQ 搜索结果第一首作为切歌兜底。',
  };
}

function summarizePlayable(playable) {
  const url = playable.url ?? '';
  return {
    hasUrl: Boolean(url),
    urlType: url.startsWith('/mock-audio/') ? 'local-mock-url' : url.startsWith('data:') ? 'data-url' : url ? 'http-url' : 'none',
    br: playable.br ?? null,
    size: playable.size ?? null,
    expiresAt: playable.expiresAt ?? null,
  };
}

function summarizeTrack(track = {}) {
  return {
    provider: track.provider ?? getMusicStatus().provider,
    id: track.id ? String(track.id) : '',
    mid: track.mid ?? '',
    mediaMid: track.mediaMid ?? '',
    name: track.name ?? '',
    artist: track.artist ?? '',
    album: track.album ?? '',
    coverUrl: track.coverUrl ?? '',
  };
}

// ── 启动 ──────────────────────────────────────────────────
const PORT = process.env.PORT ?? 3001;
const HOST = process.env.HOST ?? '127.0.0.1';
server.listen(PORT, HOST, () => {
  console.log(`\n🎙️  Musicio server running at http://${HOST}:${PORT}`);
  console.log(`📡  WebSocket: ws://${HOST}:${PORT}/stream`);
  console.log(`🧠  AI:        ${getAIStatus().provider}`);
  console.log(`🎵  Music:     ${getMusicStatus().provider}`);
  if (process.env.SCHEDULER_ENABLED === 'true') {
    startScheduler();
  } else {
    console.log('⏱️  Scheduler: disabled (set SCHEDULER_ENABLED=true to enable)');
  }
});
