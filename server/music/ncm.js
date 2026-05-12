import {
  searchSong as searchNcmSong,
  getSongUrl as getNcmSongUrl,
  getLyric as getNcmLyric,
  getPlaylist as getNcmPlaylist,
} from '../ncm.js';
import { normalizeTracks } from './normalize.js';

export function getNcmStatus() {
  return {
    provider: 'ncm',
    ok: true,
    mode: 'legacy',
    baseUrl: process.env.NCM_BASE_URL ?? 'http://localhost:3000',
    message: 'Legacy NeteaseCloudMusicApi adapter is available as an optional fallback.',
  };
}

export async function searchNcm(query, limit) {
  return normalizeTracks(await searchNcmSong(query, limit), 'ncm');
}

export async function getNcmUrl(trackOrId) {
  const id = typeof trackOrId === 'object' ? trackOrId.id : trackOrId;
  return getNcmSongUrl(id);
}

export async function getNcmLyrics(trackOrId) {
  const id = typeof trackOrId === 'object' ? trackOrId.id : trackOrId;
  return getNcmLyric(id);
}

export async function getNcmList(id) {
  return normalizeTracks(await getNcmPlaylist(id), 'ncm');
}
