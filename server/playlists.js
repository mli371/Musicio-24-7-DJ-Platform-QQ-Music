import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import { getPlaylist, getSongUrl } from './music/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const CONFIG_FILE = path.join(ROOT, 'user', 'playlists.json');
const CACHE_DIR = path.join(ROOT, 'cache', 'playlists');
const DEFAULT_PROBE_LIMIT = clampNumber(process.env.QQ_PLAYLIST_PROBE_LIMIT, 120, 0, 1000);
const DEFAULT_CONCURRENCY = clampNumber(process.env.QQ_PLAYLIST_PROBE_CONCURRENCY, 4, 1, 8);

export function extractPlaylistId(value) {
  const text = String(value ?? '').trim();
  if (!text) return '';

  const decoded = safeDecode(text);
  const patterns = [
    /playlist\/(\d+)/i,
    /(?:[?&](?:id|disstid)=)(\d+)/i,
    /^(\d{5,})$/,
    /(\d{5,})/,
  ];

  for (const pattern of patterns) {
    const match = decoded.match(pattern);
    if (match?.[1]) return match[1];
  }

  return '';
}

export function getPlaylistConfig() {
  const raw = readConfigFile();
  return normalizeConfig(raw);
}

export function savePlaylistConfig(playlists = []) {
  const normalized = normalizePlaylists(playlists);
  const current = readConfigFile();
  const next = {
    comment: current.comment ?? '你的常用歌单 ID（来自 QQ 音乐），Musicio 会从这里取歌推荐',
    playlists: normalized,
    note: '可在 Setup 页面粘贴 QQ 音乐歌单链接或 ID；刷新后会缓存可播放歌曲。',
  };
  fs.writeFileSync(CONFIG_FILE, `${JSON.stringify(next, null, 2)}\n`);
  return normalizeConfig(next);
}

export function getPlaylistsStatus() {
  const config = getPlaylistConfig();
  const playlists = config.playlists.map(playlist => ({
    ...playlist,
    cache: summarizeCache(readPlaylistCache(playlist.id)),
  }));
  const readyCount = playlists.filter(item => (item.cache?.cachedCount ?? item.cache?.playableCount ?? 0) > 0).length;
  const allReady = playlists.length > 0 && readyCount === playlists.length;

  return {
    configured: playlists.length > 0,
    ready: allReady,
    allReady,
    needsRefresh: playlists.some(item => !(item.cache?.cachedCount ?? item.cache?.playableCount ?? 0)),
    readyCount,
    playlists,
  };
}

export async function refreshConfiguredPlaylists(options = {}) {
  const config = getPlaylistConfig();
  const targetId = options.id ? extractPlaylistId(options.id) : '';
  const targets = targetId
    ? config.playlists.filter(playlist => playlist.id === targetId)
    : config.playlists;

  if (targetId && !targets.length) {
    throw new Error(`playlist ${targetId} is not configured`);
  }

  const refreshed = [];
  for (const playlist of targets) {
    refreshed.push(await refreshPlaylistCache(playlist, options));
  }

  return {
    ok: true,
    ready: refreshed.every(item => item.playableCount > 0),
    refreshed,
    status: getPlaylistsStatus(),
  };
}

export async function refreshPlaylistCache(playlistInput, options = {}) {
  const id = extractPlaylistId(playlistInput?.id ?? playlistInput?.url ?? playlistInput);
  if (!id) throw new Error('valid QQ playlist id or URL required');

  const playlist = {
    id,
    name: playlistInput?.name || `QQ 歌单 ${id}`,
    description: playlistInput?.description ?? '',
    enabled: playlistInput?.enabled !== false,
  };
  const rawTracks = await getPlaylist(id);
  const basicTracks = uniqueTracks(rawTracks.map(publicTrack).filter(hasBasicTrack));
  const probeLimit = clampNumber(options.probeLimit, DEFAULT_PROBE_LIMIT, 0, 1000);
  const checkedTracks = basicTracks.slice(0, probeLimit);
  const checks = await mapLimit(checkedTracks, DEFAULT_CONCURRENCY, checkPlayableTrack);
  const playableTracks = checks.filter(item => item.ok).map(item => item.track);
  const rateLimited = checks.length > 0
    && playableTracks.length === 0
    && checks.some(item => isQQRateLimitError(item.error));
  const uncheckedTracks = rateLimited
    ? basicTracks.map(track => ({ ...track, playableVerified: false }))
    : basicTracks.slice(probeLimit).map(track => ({ ...track, playableVerified: false }));
  const cachedTracks = uniqueTracks([
    ...playableTracks.map(track => ({ ...track, playableVerified: true })),
    ...uncheckedTracks,
  ]);
  const failed = [
    ...rawTracks
      .map(publicTrack)
      .filter(track => !hasBasicTrack(track))
      .map(track => ({ track, error: 'missing basic track metadata' })),
    ...checks.filter(item => !item.ok).map(item => ({ track: item.track, error: item.error })),
  ];

  const cache = {
    id,
    name: playlist.name,
    description: playlist.description,
    enabled: playlist.enabled,
    provider: cachedTracks[0]?.provider ?? rawTracks[0]?.provider ?? 'qq',
    fetchedAt: new Date().toISOString(),
    rawCount: rawTracks.length,
    candidateCount: basicTracks.length,
    checkedCount: checkedTracks.length,
    playableCount: playableTracks.length,
    cachedCount: cachedTracks.length,
    failedCount: failed.length,
    unverifiedCount: Math.max(0, basicTracks.length - checkedTracks.length),
    probeStatus: rateLimited ? 'rate-limited' : 'ok',
    tracks: cachedTracks,
    failures: failed.slice(0, 12).map(item => ({
      name: item.track?.name ?? '',
      artist: item.track?.artist ?? '',
      error: item.error,
    })),
  };

  ensureCacheDir();
  fs.writeFileSync(cachePath(id), `${JSON.stringify(cache, null, 2)}\n`);
  return summarizeCache(cache);
}

export function getCachedPlaylistTracks(ids = []) {
  const config = getPlaylistConfig();
  const requested = ids.length ? new Set(ids.map(extractPlaylistId).filter(Boolean)) : null;
  const tracks = [];

  for (const playlist of config.playlists) {
    if (playlist.enabled === false) continue;
    if (requested && !requested.has(playlist.id)) continue;
    const cache = readPlaylistCache(playlist.id);
    if (cache?.tracks?.length) tracks.push(...cache.tracks);
  }

  return uniqueTracks(tracks);
}

export function getPlaylistProfile(ids = []) {
  const tracks = getCachedPlaylistTracks(ids);
  const artistCounts = new Map();
  const keywordCounts = new Map();
  const signatures = new Set();

  for (const track of tracks) {
    signatures.add(trackSignature(track));
    for (const artist of splitArtists(track.artist)) {
      artistCounts.set(artist, (artistCounts.get(artist) ?? 0) + 1);
    }
    for (const token of tokenizeTrack(track)) {
      keywordCounts.set(token, (keywordCounts.get(token) ?? 0) + 1);
    }
  }

  return {
    trackCount: tracks.length,
    topArtists: topCounts(artistCounts, 16),
    topKeywords: topCounts(keywordCounts, 16),
    signatures: [...signatures].filter(Boolean),
  };
}

function readConfigFile() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8'));
  } catch {
    return { playlists: [] };
  }
}

function normalizeConfig(raw) {
  return {
    comment: raw.comment ?? '',
    playlists: normalizePlaylists(raw.playlists ?? []),
    note: raw.note ?? '',
  };
}

function normalizePlaylists(playlists) {
  const seen = new Set();
  const out = [];

  for (const item of playlists ?? []) {
    const id = extractPlaylistId(item?.id ?? item?.url ?? item);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      name: String(item?.name || `QQ 歌单 ${id}`).trim(),
      description: String(item?.description ?? '').trim(),
      enabled: item?.enabled !== false,
    });
  }

  return out;
}

async function checkPlayableTrack(track) {
  try {
    await getSongUrl(track);
    return { ok: true, track };
  } catch (e) {
    return { ok: false, track, error: e.message };
  }
}

function hasBasicTrack(track) {
  return Boolean(track?.id && track?.name && track?.artist && (track.mid || track.mediaMid));
}

function publicTrack(track) {
  return {
    provider: track.provider ?? 'qq',
    id: String(track.id ?? ''),
    mid: track.mid ?? '',
    mediaMid: track.mediaMid ?? '',
    name: track.name ?? '',
    artist: track.artist ?? '',
    album: track.album ?? '',
    duration: Number(track.duration ?? 0),
    coverUrl: track.coverUrl ?? '',
  };
}

function uniqueTracks(tracks) {
  const seen = new Set();
  const out = [];
  for (const track of tracks) {
    const key = track.provider && track.id
      ? `${track.provider}:${track.id}`
      : `${track.name}|${track.artist}`.toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(track);
  }
  return out;
}

function splitArtists(artist = '') {
  return String(artist)
    .split(/\s*(?:\/|、|,|，|&| feat\.?| ft\.?|with )\s*/i)
    .map(item => item.trim())
    .filter(Boolean);
}

function tokenizeTrack(track) {
  return `${track.name ?? ''} ${track.artist ?? ''} ${track.album ?? ''}`
    .replace(/[《》「」【】()[\]（）]/g, ' ')
    .split(/[\s,，。/]+/)
    .map(token => token.trim())
    .filter(token => token.length >= 2 && !/^\d+$/.test(token));
}

function topCounts(counts, limit) {
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-Hans-CN'))
    .slice(0, limit)
    .map(([name, count]) => ({ name, count }));
}

function trackSignature(track) {
  const name = String(track?.name ?? '')
    .replace(/\s*[\(（\[].*?[\)）\]]\s*/g, '')
    .replace(/\s+/g, '')
    .toLowerCase();
  const artist = String(track?.artist ?? '').replace(/\s+/g, '').toLowerCase();
  return name || artist ? `${name}|${artist}` : '';
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await fn(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

function readPlaylistCache(id) {
  try {
    return JSON.parse(fs.readFileSync(cachePath(id), 'utf-8'));
  } catch {
    return null;
  }
}

function summarizeCache(cache) {
  if (!cache) return null;
  return {
    id: cache.id,
    name: cache.name,
    fetchedAt: cache.fetchedAt,
    rawCount: cache.rawCount ?? 0,
    candidateCount: cache.candidateCount ?? 0,
    checkedCount: cache.checkedCount ?? 0,
    playableCount: cache.playableCount ?? 0,
    cachedCount: cache.cachedCount ?? cache.tracks?.length ?? cache.playableCount ?? 0,
    failedCount: cache.failedCount ?? 0,
    unverifiedCount: cache.unverifiedCount ?? 0,
    probeStatus: cache.probeStatus ?? 'unknown',
    failures: cache.failures ?? [],
  };
}

function isQQRateLimitError(error = '') {
  return /104009|rate|limit|too many/i.test(String(error));
}

function ensureCacheDir() {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
}

function cachePath(id) {
  return path.join(CACHE_DIR, `${extractPlaylistId(id)}.json`);
}

function clampNumber(value, fallback, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, Math.round(number)));
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
