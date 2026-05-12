import { buildContext } from './context.js';
import { getAIStatus } from './ai/index.js';
import { getMusicStatus } from './music/index.js';
import { getFishVoiceStatus } from './voice/fish.js';
import { getWeatherStatus } from './weather.js';
import { getCalendarStatus } from './calendar.js';
import { getSchedulerStatus } from './scheduler.js';
import { getNowPlaying, getQueue, getTrackUrlStatus } from './player.js';
import { getPlaylistProfile, getPlaylistsStatus } from './playlists.js';
import { getRecentFeedback, getRecentPlays } from './state.js';

const PROMPT_SEPARATOR = '\n\n---\n\n';

export async function getContextDebug(options = {}) {
  const userInput = String(options.userInput ?? '诊断 Context Window').trim();
  const raw = Boolean(options.raw);
  const nowPlaying = getNowPlaying();
  const queue = getQueue(8);
  const context = await buildContext({
    userInput,
    nowPlaying,
    queue,
    trace: 'diagnostic:context-debug',
  });
  const fragments = context.systemPrompt.split(PROMPT_SEPARATOR);

  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    userInput,
    prompt: {
      chars: context.systemPrompt.length,
      lines: countLines(context.systemPrompt),
      fragmentCount: fragments.length,
      fragments: fragments.map((text, index) => summarizeFragment(text, index)),
      systemPrompt: raw ? context.systemPrompt : undefined,
    },
    history: {
      count: context.history.length,
      recent: context.history.slice(-8).map(message => ({
        role: message.role,
        preview: preview(message.content, 120),
      })),
    },
    runtime: {
      nowPlaying: summarizeTrack(nowPlaying),
      queue: queue.map(summarizeTrack),
    },
  };
}

export function getDiagnostics() {
  const providers = {
    ai: getAIStatus(),
    music: getMusicStatus(),
    tts: getFishVoiceStatus(),
    weather: getWeatherStatus(),
    calendar: getCalendarStatus(),
  };
  const nowPlaying = getNowPlaying();
  const queue = getQueue(12);
  const feedback = summarizeFeedback(getRecentFeedback(120));
  const playlists = getPlaylistsStatus();
  const playlistProfile = getPlaylistProfile();

  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    runtime: {
      uptimeSec: Math.round(process.uptime()),
      node: process.version,
      timezone: process.env.SCHEDULER_TIMEZONE || process.env.LOCAL_TIMEZONE || 'America/Los_Angeles',
      env: {
        host: process.env.HOST || '127.0.0.1',
        port: Number(process.env.PORT || 3001),
        schedulerEnabled: process.env.SCHEDULER_ENABLED === 'true',
      },
    },
    providers,
    health: summarizeHealth(providers, playlists),
    scheduler: getSchedulerStatus(),
    player: {
      nowPlaying: summarizeTrack(nowPlaying),
      queue: queue.map(summarizeTrack),
      queueSize: queue.length,
    },
    playlists: {
      ready: playlists.ready,
      configured: playlists.configured,
      count: playlists.playlists?.length ?? 0,
      items: playlists.playlists?.map(item => ({
        id: item.id,
        name: item.name,
        enabled: item.enabled,
        ready: item.ready,
        cachedTracks: item.cachedTracks,
        playableTracks: item.playableTracks,
        unverifiedTracks: item.unverifiedTracks,
        lastCheckedAt: item.lastCheckedAt,
        error: item.error || null,
      })) ?? [],
      profile: {
        trackCount: playlistProfile.trackCount,
        topArtists: playlistProfile.topArtists?.slice(0, 8) ?? [],
        topKeywords: playlistProfile.topKeywords?.slice(0, 8) ?? [],
      },
    },
    feedback,
    recentPlays: getRecentPlays(8).map(play => ({
      name: play.song_name,
      artist: play.artist,
      reason: play.reason,
      playedAt: unixToIso(play.played_at),
    })),
  };
}

function summarizeFragment(text, index) {
  const title = detectTitle(text) || `Fragment ${index + 1}`;
  return {
    index: index + 1,
    title,
    chars: text.length,
    lines: countLines(text),
    preview: preview(text, 360),
  };
}

function detectTitle(text = '') {
  const line = text.split('\n').find(item => item.trim());
  if (!line) return '';
  return line
    .replace(/^#+\s*/, '')
    .replace(/\*\*/g, '')
    .trim()
    .slice(0, 80);
}

function summarizeTrack(track = null) {
  if (!track) return null;
  const status = getTrackUrlStatus(track);
  return {
    provider: track.provider ?? '',
    id: track.id != null ? String(track.id) : '',
    mid: track.mid ?? '',
    mediaMid: track.mediaMid ?? '',
    name: track.name ?? track.song_name ?? '',
    artist: track.artist ?? '',
    mode: track.mode ?? '',
    source: sourceLabel(track.reason, track.source),
    reason: track.reason ?? '',
    hasUrl: Boolean(track.url),
    urlStatus: status.kind,
    expiresInSec: status.expiresInMs == null ? null : Math.round(status.expiresInMs / 1000),
    expiresAt: track.expiresAt ?? null,
  };
}

function sourceLabel(reason = '', source = '') {
  const text = `${source} ${reason}`;
  if (/playlist-cache|歌单缓存|歌单画像/i.test(text)) return 'playlist';
  if (/qq[-_ ]?(radar|guess|recommend)|QQ推荐|推荐流/i.test(text)) return 'qq-recommend';
  if (/qq[-_ ]?search|关键词|搜索/i.test(text)) return 'qq-search';
  if (/用户明确点歌|明确点歌|specific-request|request/i.test(text)) return 'request';
  if (/direction-shift|换方向/i.test(text)) return 'direction';
  if (/queue\/|low-water|refill/i.test(text)) return 'queue';
  return reason || source ? 'local' : 'unknown';
}

function summarizeFeedback(rows = []) {
  const counts = rows.reduce((acc, row) => {
    acc[row.action] = (acc[row.action] ?? 0) + 1;
    return acc;
  }, {});

  return {
    total: rows.length,
    counts,
    recent: rows.slice(0, 10).map(row => ({
      action: row.action,
      name: row.song_name || '',
      artist: row.artist || '',
      mode: row.mode || '',
      createdAt: unixToIso(row.created_at),
      meta: safeJson(row.meta),
    })),
  };
}

function summarizeHealth(providers, playlists) {
  const warnings = [];
  if (!providers.ai?.ok) warnings.push('AI provider not ready');
  if (!providers.music?.ok) warnings.push('Music provider not ready');
  if (!playlists.ready) warnings.push('QQ playlist cache not ready');
  if (!providers.tts?.configured) warnings.push('TTS not configured');
  if (providers.calendar?.provider === 'none') warnings.push('Calendar disabled');

  return {
    ready: Boolean(providers.ai?.ok && providers.music?.ok),
    warnings,
  };
}

function preview(text = '', max = 160) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim();
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function countLines(text = '') {
  if (!text) return 0;
  return String(text).split('\n').length;
}

function unixToIso(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return null;
  return new Date(number * 1000).toISOString();
}

function safeJson(value) {
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}
