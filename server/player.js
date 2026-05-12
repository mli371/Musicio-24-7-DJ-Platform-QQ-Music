/**
 * PLAYER.JS — 播放队列与解析
 * 负责把 AI 决策的 play[] 解析成带 url 的真实播放对象，
 * 维护全局 nowPlaying / queue 状态，并广播 WS 事件、记录 plays。
 *
 * 这里集中处理是为了让 router (聊天触发) 和 scheduler (定时触发)
 * 走同一条管道，不再各自拼一半。
 */

import { getSongUrl, invalidateSongUrl } from './music/index.js';
import { recordFeedback, recordPlay } from './state.js';
import { broadcast } from './events.js';

const state = {
  nowPlaying: null, // { id, name, artist, url, reason, startedAt }
  queue: [],        // [{ id, name, artist, url }]
};
const PUBLIC_QUEUE_LIMIT = 6;
const URL_REFRESH_WINDOW_MS = readIntEnv('PLAYER_URL_REFRESH_WINDOW_MS', 3 * 60 * 1000);
const URL_RECOVERY_COOLDOWN_MS = readIntEnv('PLAYER_URL_RECOVERY_COOLDOWN_MS', 30 * 1000);

/** 取一首歌的直链 (失败返回 null) */
async function resolveTrack(track, opts = {}) {
  try {
    const cleanTrack = stripInternalTrackFields(track);
    const data = await getSongUrl({ ...cleanTrack, forceRefresh: Boolean(opts.forceRefresh) });
    if (!data?.url) return null;
    return {
      ...cleanTrack,
      url: data.url,
      br: data.br,
      size: data.size,
      expiresAt: data.expiresAt,
      urlResolvedAt: Date.now(),
      urlFromCache: Boolean(data.fromCache),
    };
  } catch (e) {
    console.error(`[player] getSongUrl(${track?.id ?? track?.mid ?? track?.name ?? 'unknown'}) error:`, e.message);
    return null;
  }
}

function stripInternalTrackFields(track = {}) {
  const { forceRefresh, urlFromCache, urlRefreshCount, urlRefreshedAt, ...rest } = track;
  return rest;
}

export function getTrackUrlStatus(track) {
  if (!track?.url) {
    return { kind: 'missing-url', shouldRefresh: true, fresh: false, expiresInMs: null };
  }

  const expiresAt = Number(track.expiresAt ?? 0);
  if (!expiresAt) {
    return { kind: 'unknown-ttl', shouldRefresh: false, fresh: true, expiresInMs: null };
  }

  const expiresInMs = expiresAt - Date.now();
  if (expiresInMs <= 0) {
    return { kind: 'url-expired', shouldRefresh: true, fresh: false, expiresInMs };
  }
  if (expiresInMs <= URL_REFRESH_WINDOW_MS) {
    return { kind: 'url-near-expiry', shouldRefresh: true, fresh: false, expiresInMs };
  }
  return { kind: 'url-fresh', shouldRefresh: false, fresh: true, expiresInMs };
}

async function ensurePlayableTrack(track, opts = {}) {
  const status = getTrackUrlStatus(track);
  if (!opts.forceRefresh && !status.shouldRefresh) return track;

  const refreshed = await resolveTrack(track, { forceRefresh: true });
  if (!refreshed) return null;

  return {
    ...track,
    ...refreshed,
    reason: track.reason,
    mode: track.mode,
  };
}

function queueTrackKey(track) {
  if (!track) return '';
  if (track.provider && track.id) return `${track.provider}:${track.id}`;
  if (track.id) return String(track.id);
  return `${track.name ?? ''}|${track.artist ?? ''}`.toLowerCase();
}

function isAlreadyQueued(track) {
  const key = queueTrackKey(track);
  if (!key) return false;
  return [state.nowPlaying, ...state.queue].some(item => queueTrackKey(item) === key);
}

/**
 * 接收 AI 决策，解析全部曲目直链后，
 * 第一首入 nowPlaying 并广播 play 事件，其余入 queue。
 * @param {object} decision { say, play[], reason, segue }
 * @param {object} opts     { trigger, ttsUrl }
 */
export async function ingestDecision(decision, opts = {}) {
  if (!decision?.play?.length) {
    // 仅有 say 没有歌，直接广播一条 dj 消息
    broadcast({
      event:  opts.trigger ? 'scheduled' : 'dj',
      trigger: opts.trigger,
      say:    decision.say,
      ttsUrl: opts.ttsUrl ?? null,
      reason: decision.reason,
    });
    return { nowPlaying: state.nowPlaying, queue: state.queue, played: false };
  }

  // 并发解析所有 url
  const resolved = (await Promise.all(decision.play.map(resolveTrack))).filter(Boolean);
  if (!resolved.length) {
    console.warn('[player] 无可播放曲目 (全部解析失败)');
    broadcast({
      event:  opts.trigger ? 'scheduled' : 'dj',
      trigger: opts.trigger,
      say:    opts.failureSay ?? decision.say,
      ttsUrl: opts.ttsUrl ?? null,
      reason: decision.reason,
    });
    return { nowPlaying: state.nowPlaying, queue: state.queue, played: false };
  }

  const head = resolved[0];
  const tail = resolved.slice(1).map(track => ({ ...track, reason: decision.reason, mode: decision.mode }));

  state.nowPlaying = {
    ...head,
    reason: decision.reason,
    mode: decision.mode,
    startedAt: Date.now(),
    urlRefreshCount: 0,
    urlRefreshedAt: null,
  };
  // 新决策覆盖队列 (避免越堆越长)
  state.queue = tail;

  // 写入 plays 表 (只记 head, 队列里的等真正播放时再记)
  recordPlay({
    song_id:   String(head.id),
    song_name: head.name,
    artist:    head.artist,
    reason:    decision.reason,
  });

  broadcast({
    event:   opts.trigger ? 'scheduled' : 'play',
    trigger: opts.trigger,
    songId:  head.id,
    name:    head.name,
    artist:  head.artist,
    coverUrl: head.coverUrl,
    url:     head.url,
    expiresAt: head.expiresAt,
    say:     decision.say,
    segue:   decision.segue,
    ttsUrl:  opts.ttsUrl ?? null,
    reason:  decision.reason,
    mode:    decision.mode,
    queue:   getQueue(),
  });

  return { nowPlaying: state.nowPlaying, queue: state.queue, played: true };
}

/** 切下一首 (前端按 next / 当前曲播完时调用) */
export async function advance(opts = {}) {
  let next = state.queue.shift() ?? null;
  while (next) {
    const playable = await ensurePlayableTrack(next, { forceRefresh: opts.forceRefresh });
    if (playable) {
      next = playable;
      break;
    }

    recordFeedback({
      action: 'failed',
      track: next,
      mode: next.mode ?? null,
      meta: {
        kind: 'url-resolve-failed',
        source: opts.source ?? 'queue-advance',
        recovered: false,
        penalize: false,
      },
    });
    next = state.queue.shift() ?? null;
  }

  if (next) {
    state.nowPlaying = {
      ...next,
      reason: next.reason ?? 'queue/advance',
      mode: next.mode,
      startedAt: Date.now(),
      urlRefreshCount: 0,
      urlRefreshedAt: null,
    };
    recordPlay({
      song_id:   String(next.id),
      song_name: next.name,
      artist:    next.artist,
      reason:    state.nowPlaying.reason,
    });
    broadcast({
      event:  'play',
      songId: next.id,
      name:   next.name,
      artist: next.artist,
      coverUrl: next.coverUrl,
      url:    next.url,
      expiresAt: next.expiresAt,
      reason: state.nowPlaying.reason,
      mode:   state.nowPlaying.mode,
      queue:  getQueue(),
    });
  }
  return next;
}

export async function playQueueTrack(index) {
  let target = state.queue.splice(index, 1)[0] ?? null;
  if (!target) return null;

  const playable = await ensurePlayableTrack(target);
  if (!playable) {
    recordFeedback({
      action: 'failed',
      track: target,
      mode: target.mode ?? null,
      meta: {
        kind: 'url-resolve-failed',
        source: 'queue-manual-play',
        recovered: false,
        penalize: false,
      },
    });
    broadcast({ event: 'queue', queue: getQueue() });
    return null;
  }
  target = playable;

  state.nowPlaying = {
    ...target,
    reason: target.reason ?? 'queue/manual-select',
    mode: target.mode,
    startedAt: Date.now(),
    urlRefreshCount: 0,
    urlRefreshedAt: null,
  };
  recordPlay({
    song_id:   String(target.id),
    song_name: target.name,
    artist:    target.artist,
    reason:    state.nowPlaying.reason,
  });

  broadcast({
    event:  'play',
    songId: target.id,
    name:   target.name,
    artist: target.artist,
    coverUrl: target.coverUrl,
    url:    target.url,
    expiresAt: target.expiresAt,
    reason: state.nowPlaying.reason,
    mode:   state.nowPlaying.mode,
    queue:  getQueue(),
  });

  return state.nowPlaying;
}

export function removeQueueTrack(index) {
  const removed = state.queue.splice(index, 1)[0] ?? null;
  if (removed) broadcast({ event: 'queue', queue: getQueue() });
  return removed;
}

export async function appendToQueue(tracks = [], opts = {}) {
  const max = Number.isFinite(Number(opts.max)) ? Math.max(0, Number(opts.max)) : Infinity;
  if (!Array.isArray(tracks) || !tracks.length || max === 0) return [];

  const resolved = (await Promise.all(tracks.map(resolveTrack))).filter(Boolean);
  const appended = [];

  for (const track of resolved) {
    if (appended.length >= max) break;
    if (isAlreadyQueued(track)) continue;

    const queued = {
      ...track,
      reason: opts.reason ?? track.reason ?? 'queue/refill',
      mode: opts.mode ?? track.mode,
    };
    state.queue.push(queued);
    appended.push(queued);
  }

  if (appended.length) {
    broadcast({ event: 'queue', reason: opts.reason ?? 'queue/refill', queue: getQueue() });
  }

  return appended;
}

export async function replaceQueueTrack(index, track, reason = 'queue/replace') {
  if (!state.queue[index] || !track) return null;
  const resolved = await resolveTrack(track);
  if (!resolved) return null;
  const replacement = { ...resolved, reason, mode: track.mode ?? state.queue[index]?.mode };
  state.queue[index] = replacement;
  broadcast({ event: 'queue', queue: getQueue() });
  return replacement;
}

export async function refreshNowPlayingUrl(opts = {}) {
  const current = state.nowPlaying;
  if (!current) return null;

  const now = Date.now();
  const lastRefreshAt = Number(current.urlRefreshedAt ?? 0);
  if (lastRefreshAt && now - lastRefreshAt < URL_RECOVERY_COOLDOWN_MS) return null;

  invalidateSongUrl(current);
  const refreshed = await resolveTrack(current, { forceRefresh: true });
  if (!refreshed) return null;

  state.nowPlaying = {
    ...current,
    ...refreshed,
    reason: current.reason,
    mode: current.mode,
    startedAt: current.startedAt,
    urlRefreshCount: Number(current.urlRefreshCount ?? 0) + 1,
    urlRefreshedAt: now,
    lastFailureKind: opts.failureKind ?? null,
  };

  broadcast({
    event: 'sync',
    nowPlaying: state.nowPlaying,
    queue: getQueue(),
    recovered: true,
    failureKind: opts.failureKind ?? null,
  });

  return state.nowPlaying;
}

export function getNowPlaying()  { return state.nowPlaying; }
export function getQueue(n = PUBLIC_QUEUE_LIMIT)  { return state.queue.slice(0, n); }
export function peekNext()       { return state.queue[0] ?? null; }

function readIntEnv(name, fallback) {
  const value = Number(process.env[name]);
  if (!Number.isFinite(value) || value <= 0) return fallback;
  return Math.floor(value);
}
