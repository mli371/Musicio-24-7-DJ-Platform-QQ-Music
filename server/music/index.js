import { getMockMusicStatus, searchMockSong, getMockSongUrl, getMockLyric, getMockPlaylist } from './mock.js';
import {
  getQQMusicStatus,
  searchQQSong,
  getQQSongUrl,
  getQQLyric,
  getQQPlaylist,
  getQQRecommendations,
  invalidateQQSongUrl,
} from './qq.js';
import { getNcmStatus, searchNcm, getNcmUrl, getNcmLyrics, getNcmList } from './ncm.js';

export function getMusicProviderName() {
  return process.env.MUSIC_PROVIDER ?? 'mock';
}

export function getMusicStatus() {
  const provider = getMusicProviderName();
  if (provider === 'mock') return getMockMusicStatus();
  if (provider === 'qq') return getQQMusicStatus();
  if (provider === 'ncm') return getNcmStatus();
  return {
    provider,
    ok: false,
    message: `Unknown MUSIC_PROVIDER "${provider}". Supported: mock, qq, ncm.`,
  };
}

export async function searchSong(query, limit = 10) {
  const provider = getMusicProviderName();
  if (provider === 'mock') return searchMockSong(query, limit);
  if (provider === 'qq') return searchQQSong(query, limit);
  if (provider === 'ncm') return searchNcm(query, limit);
  throw new Error(`Unknown MUSIC_PROVIDER "${provider}"`);
}

export async function getSongUrl(trackOrId) {
  const provider = typeof trackOrId === 'object' && trackOrId.provider
    ? trackOrId.provider
    : getMusicProviderName();

  if (provider === 'mock') return getMockSongUrl(trackOrId);
  if (provider === 'qq') return getQQSongUrl(trackOrId);
  if (provider === 'ncm') return getNcmUrl(trackOrId);
  throw new Error(`Unknown music provider "${provider}"`);
}

export function invalidateSongUrl(trackOrId) {
  const provider = typeof trackOrId === 'object' && trackOrId.provider
    ? trackOrId.provider
    : getMusicProviderName();

  if (provider === 'qq') return invalidateQQSongUrl(trackOrId);
  return undefined;
}

export async function getLyric(trackOrId) {
  const provider = typeof trackOrId === 'object' && trackOrId.provider
    ? trackOrId.provider
    : getMusicProviderName();

  if (provider === 'mock') return getMockLyric(trackOrId);
  if (provider === 'qq') return getQQLyric(trackOrId);
  if (provider === 'ncm') return getNcmLyrics(trackOrId);
  throw new Error(`Unknown music provider "${provider}"`);
}

export async function getPlaylist(id) {
  const provider = getMusicProviderName();
  if (provider === 'mock') return getMockPlaylist(id);
  if (provider === 'qq') return getQQPlaylist(id);
  if (provider === 'ncm') return getNcmList(id);
  throw new Error(`Unknown MUSIC_PROVIDER "${provider}"`);
}

export async function getRecommendations(options = {}) {
  const provider = getMusicProviderName();
  if (provider === 'qq') return getQQRecommendations(options);
  if (provider === 'mock') return searchMockSong(options.query ?? 'demo', options.limit ?? 10);
  if (provider === 'ncm') return [];
  throw new Error(`Unknown MUSIC_PROVIDER "${provider}"`);
}
