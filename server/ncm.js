/**
 * NCM.JS — NeteaseCloudMusicApi 封装
 * 歌曲搜索 · 直链获取 · 歌词 · 推荐
 *
 * 依赖: 本地运行 NeteaseCloudMusicApi (默认 http://localhost:3000)
 * 启动: npx NeteaseCloudMusicApi  (或 docker run ...)
 */

const NCM_BASE = process.env.NCM_BASE_URL ?? 'http://localhost:3000';

async function ncmGet(path, params = {}) {
  const url = new URL(NCM_BASE + path);
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
  const res = await fetch(url.toString(), { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`NCM ${path} → HTTP ${res.status}`);
  return res.json();
}

// ── 搜索歌曲 ──────────────────────────────────────────────
export async function searchSong(keywords, limit = 10) {
  const data = await ncmGet('/search', { keywords, limit, type: 1 });
  const songs = data?.result?.songs ?? [];
  return songs.map(s => ({
    id:      s.id,
    name:    s.name,
    artists: s.artists?.map(a => a.name).join(' / ') ?? '',
    album:   s.album?.name ?? '',
    duration: s.duration,
  }));
}

// ── 获取播放直链 ──────────────────────────────────────────
export async function getSongUrl(id) {
  const data = await ncmGet('/song/url', { id, br: 320000 });
  const item = data?.data?.[0];
  return item ? { url: item.url, br: item.br, size: item.size } : null;
}

// ── 获取歌词 ──────────────────────────────────────────────
export async function getLyric(id) {
  const data = await ncmGet('/lyric', { id });
  return {
    lrc:    data?.lrc?.lyric ?? '',
    tlyric: data?.tlyric?.lyric ?? '',  // 翻译歌词
  };
}

// ── 每日推荐 (需登录) ─────────────────────────────────────
export async function getRecommend() {
  const data = await ncmGet('/recommend/songs');
  const songs = data?.data?.dailySongs ?? [];
  return songs.map(s => ({
    id:      s.id,
    name:    s.name,
    artists: s.ar?.map(a => a.name).join(' / ') ?? '',
    album:   s.al?.name ?? '',
  }));
}

// ── 歌单详情 ─────────────────────────────────────────────
export async function getPlaylist(id) {
  const data = await ncmGet('/playlist/detail', { id });
  const tracks = data?.playlist?.tracks ?? [];
  return tracks.map(s => ({
    id:      s.id,
    name:    s.name,
    artists: s.ar?.map(a => a.name).join(' / ') ?? '',
  }));
}
