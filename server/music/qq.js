import { normalizeTracks } from './normalize.js';

const QQ_MUSICU_URL = 'https://u.y.qq.com/cgi-bin/musicu.fcg';
const QQ_LYRIC_URL = 'https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg';
const DEFAULT_SIP = 'https://dl.stream.qqmusic.qq.com/';
const trackCache = new Map();
const urlCache = new Map();
const URL_REFRESH_WINDOW_MS = readIntEnv('QQ_URL_REFRESH_WINDOW_MS', 5 * 60 * 1000);
const DEFAULT_PLAYLIST_LIMIT = readIntEnv('QQ_PLAYLIST_FETCH_LIMIT', 500);
const PLAYLIST_PAGE_SIZE = Math.min(100, readIntEnv('QQ_PLAYLIST_PAGE_SIZE', 100));

export function getQQMusicStatus() {
  const hasCookie = Boolean(process.env.QQ_MUSIC_COOKIE);
  return {
    provider: 'qq',
    ok: hasCookie,
    configured: hasCookie,
    mode: process.env.QQ_MUSIC_PROVIDER_MODE ?? 'local',
    message: hasCookie
      ? 'QQ provider credentials are present. Search and song URL probes are enabled.'
      : 'QQ provider needs QQ_MUSIC_COOKIE in .env.',
  };
}

export async function searchQQSong(query, limit = 10) {
  assertConfigured();
  const payload = basePayload({
    req_1: {
      module: 'music.search.SearchCgiService',
      method: 'DoSearchForQQMusicDesktop',
      param: {
        query,
        page_num: 1,
        page_size: limit,
        num_per_page: limit,
        search_type: 0,
      },
    },
  });

  const json = await qqMusicu(payload);
  const list = json.req_1?.data?.body?.song?.list ?? [];
  const tracks = normalizeTracks(list.map(songFromQQSearch), 'qq');
  cacheTracks(tracks);
  return tracks;
}

export async function getQQSongUrl(trackOrId) {
  assertConfigured();
  const track = resolveCachedTrack(typeof trackOrId === 'object' ? trackOrId : { mid: String(trackOrId) });
  const forceRefresh = Boolean(typeof trackOrId === 'object' && trackOrId.forceRefresh);
  const mid = track.mid || track.songmid;
  const mediaMid = track.mediaMid || mid;
  if (!mid) throw new Error('QQ song mid required to get playable URL');

  const cached = forceRefresh ? null : getCachedPlayableUrl(track);
  if (cached) return { ...cached, fromCache: true };

  const filenames = qualityFilenames(mediaMid);
  const payload = basePayload({
    req_0: {
      module: 'vkey.GetVkeyServer',
      method: 'CgiGetVkey',
      param: {
        guid: createGuid(),
        songmid: [mid],
        songtype: [0],
        uin: getQQMusicUin(),
        loginflag: 1,
        platform: '20',
        filename: filenames,
      },
    },
  });

  const json = await qqMusicu(payload);
  const data = json.req_0?.data;
  const playable = await findPlayableUrl(data);
  if (!playable) {
    const err = data?.midurlinfo?.map(item => `${item.filename}:${item.errtype || 'empty'}`).join(', ');
    throw new Error(`QQ music returned no playable URL${err ? ` (${err})` : ''}`);
  }

  const result = {
    url: playable.url,
    br: bitrateFromFilename(playable.filename),
    size: playable.size,
    expiresAt: Date.now() + 55 * 60 * 1000,
  };
  cachePlayableUrl(track, result);
  return result;
}

export function invalidateQQSongUrl(trackOrId) {
  const track = resolveCachedTrack(typeof trackOrId === 'object' ? trackOrId : { mid: String(trackOrId) });
  for (const key of playableUrlKeys(track)) {
    urlCache.delete(key);
  }
}

export async function getQQLyric(trackOrId) {
  assertConfigured();
  const track = resolveCachedTrack(typeof trackOrId === 'object' ? trackOrId : { mid: String(trackOrId) });
  const mid = track.mid || track.songmid;
  const id = track.id || track.songID || track.musicid;
  if (!mid && !id) throw new Error('QQ song mid or id required to get lyric');

  const params = new URLSearchParams({
    format: 'json',
    nobase64: '1',
    g_tk: '5381',
  });
  if (mid) params.set('songmid', mid);
  if (id) params.set('musicid', String(id));

  const res = await fetch(`${QQ_LYRIC_URL}?${params.toString()}`, {
    headers: qqHeaders(),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`QQ lyric HTTP ${res.status}`);

  const json = await res.json();
  if (json.code !== 0 || json.subcode !== 0) {
    throw new Error(`QQ lyric code ${json.code ?? 'unknown'} subcode ${json.subcode ?? 'unknown'}`);
  }

  const lrc = String(json.lyric ?? '');
  const tlyric = String(json.trans ?? '');
  return {
    provider: 'qq',
    track: publicLyricTrack(track),
    lrc,
    tlyric,
    lines: parseLrcLines(lrc),
  };
}

export async function getQQRecommendations(options = {}) {
  assertConfigured();
  const type = options.type || 'radar';
  const limit = Math.max(1, Math.min(30, Number(options.limit ?? 10)));
  const seedTracks = options.seedTracks ?? [];

  const payload = type === 'guess'
    ? buildGuessRecommendPayload(limit)
    : buildRadarRecommendPayload(limit, seedTracks);

  const json = await qqMusicu(payload);
  const data = json.req_0?.data ?? {};
  const list = type === 'guess'
    ? data.tracks ?? data.Tracks ?? []
    : (data.VecSongs ?? []).map(item => item.Track).filter(Boolean);

  const tracks = normalizeTracks(list.map(songFromQQSearch), 'qq').slice(0, limit);
  cacheTracks(tracks);
  return tracks;
}

export async function getQQPlaylist(id, limit = DEFAULT_PLAYLIST_LIMIT) {
  assertConfigured();
  const target = Math.max(1, Number(limit ?? DEFAULT_PLAYLIST_LIMIT));
  const tracks = [];
  let total = null;

  for (let begin = 0; begin < target; begin += PLAYLIST_PAGE_SIZE) {
    const page = await getQQPlaylistPage(id, begin, Math.min(PLAYLIST_PAGE_SIZE, target - begin));
    total = page.total ?? total;
    tracks.push(...page.tracks);

    if (!page.tracks.length) break;
    if (total != null && begin + page.tracks.length >= Math.min(total, target)) break;
    if (page.tracks.length < PLAYLIST_PAGE_SIZE) break;
  }

  const normalized = normalizeTracks(tracks.map(songFromQQSearch), 'qq').slice(0, target);
  cacheTracks(normalized);
  return normalized;
}

async function getQQPlaylistPage(id, begin, num) {
  const payload = basePayload({
    req_0: {
      module: 'music.srfDissInfo.aiDissInfo',
      method: 'uniform_get_Dissinfo',
      param: {
        disstid: Number(id),
        enc_host_uin: '',
        tag: 1,
        userinfo: 1,
        song_begin: begin,
        song_num: num,
      },
    },
  });

  const json = await qqMusicu(payload);
  const data = json.req_0?.data ?? {};
  const songlist = data.songlist ?? [];
  return {
    total: Number.isFinite(Number(data.total_song_num)) ? Number(data.total_song_num) : null,
    tracks: songlist.map(item => item.songInfo ?? item),
  };
}

function buildGuessRecommendPayload(limit) {
  return basePayload({
    req_0: {
      module: 'music.radioProxy.MbTrackRadioSvr',
      method: 'get_radio_track',
      param: {
        id: 99,
        num: limit,
        from: 0,
        scene: 0,
        song_ids: [],
      },
    },
  });
}

function buildRadarRecommendPayload(limit, seedTracks = []) {
  return basePayload({
    req_0: {
      module: 'music.recommend.TrackRelationServer',
      method: 'GetRadarSong',
      param: {
        Page: 1,
        ReqType: 0,
        FavSongs: [],
        EntranceSongs: seedTracks.map(track => Number(track.id)).filter(Number.isFinite).slice(0, 8),
        Num: limit,
      },
    },
  });
}

function assertConfigured() {
  if (!process.env.QQ_MUSIC_COOKIE) {
    throw new Error('QQ_MUSIC_COOKIE is required for MUSIC_PROVIDER=qq');
  }
}

function getQQMusicUin() {
  return process.env.QQ_MUSIC_UIN || readCookieValue('uin')?.replace(/^o/, '') || '0';
}

function readCookieValue(key) {
  const cookie = process.env.QQ_MUSIC_COOKIE || '';
  const match = cookie.match(new RegExp(`(?:^|; )${key}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : '';
}

function basePayload(requests) {
  const uin = getQQMusicUin();
  return {
    comm: {
      ct: 24,
      cv: 0,
      format: 'json',
      inCharset: 'utf-8',
      outCharset: 'utf-8',
      notice: 0,
      platform: 'yqq.json',
      needNewCode: 1,
      uin,
      g_tk_new_20200303: 5381,
      g_tk: 5381,
    },
    ...requests,
  };
}

async function qqMusicu(payload) {
  const url = `${QQ_MUSICU_URL}?format=json&data=${encodeURIComponent(JSON.stringify(payload))}`;
  const res = await fetch(url, {
    headers: qqHeaders(),
    signal: AbortSignal.timeout(10_000),
  });

  if (!res.ok) throw new Error(`QQ music HTTP ${res.status}`);
  const json = await res.json();
  if (json.code !== 0) throw new Error(`QQ music code ${json.code}`);

  for (const [key, value] of Object.entries(json)) {
    if (key.startsWith('req_') && value?.code && value.code !== 0) {
      throw new Error(`QQ music ${key} code ${value.code}`);
    }
  }

  return json;
}

function qqHeaders() {
  return {
    cookie: process.env.QQ_MUSIC_COOKIE,
    referer: 'https://y.qq.com/',
    origin: 'https://y.qq.com',
    'user-agent': 'Mozilla/5.0 Musicio/0.1',
  };
}

function songFromQQSearch(song) {
  return {
    provider: 'qq',
    id: song.id != null ? String(song.id) : '',
    mid: song.mid ?? '',
    mediaMid: song.file?.media_mid || song.mid || '',
    name: decodeHtml(song.title ?? song.name ?? ''),
    artist: (song.singer ?? []).map(s => decodeHtml(s.name)).filter(Boolean).join(' / '),
    album: decodeHtml(song.album?.name ?? ''),
    duration: Number(song.interval ?? 0) * 1000,
    coverUrl: song.album?.mid ? `https://y.qq.com/music/photo_new/T002R300x300M000${song.album.mid}.jpg` : '',
  };
}

function cacheTracks(tracks) {
  for (const track of tracks) {
    if (track.id) trackCache.set(`id:${track.id}`, track);
    if (track.mid) trackCache.set(`mid:${track.mid}`, track);
  }
}

function resolveCachedTrack(track) {
  const cached = track.id ? trackCache.get(`id:${track.id}`) : track.mid ? trackCache.get(`mid:${track.mid}`) : null;
  return { ...(cached ?? {}), ...track };
}

function getCachedPlayableUrl(track) {
  const now = Date.now();
  for (const key of playableUrlKeys(track)) {
    const cached = urlCache.get(key);
    if (!cached) continue;
    if (Number(cached.expiresAt ?? 0) - now > URL_REFRESH_WINDOW_MS) return cached;
    urlCache.delete(key);
  }
  return null;
}

function cachePlayableUrl(track, playable) {
  const keys = playableUrlKeys(track);
  if (!keys.length) return;
  const value = { ...playable, cachedAt: Date.now() };
  for (const key of keys) urlCache.set(key, value);
}

function playableUrlKeys(track) {
  return [
    track?.id ? `id:${track.id}` : '',
    track?.mid ? `mid:${track.mid}` : '',
    track?.mediaMid ? `media:${track.mediaMid}` : '',
    track?.name && track?.artist ? `sig:${normalizeKey(`${track.name}|${track.artist}`)}` : '',
  ].filter(Boolean);
}

function normalizeKey(value) {
  return String(value ?? '').normalize('NFKC').replace(/\s+/g, '').toLowerCase();
}

function qualityFilenames(mid) {
  return [
    `M800${mid}.mp3`,
    `M500${mid}.mp3`,
    `C400${mid}.m4a`,
  ];
}

function bitrateFromFilename(filename = '') {
  if (filename.startsWith('M800')) return 320000;
  if (filename.startsWith('M500')) return 128000;
  if (filename.startsWith('C400')) return 96000;
  return null;
}

async function findPlayableUrl(data) {
  const items = data?.midurlinfo?.filter(item => item?.purl) ?? [];
  const sips = [...(data?.sip ?? []), DEFAULT_SIP, 'https://dl.stream.qqmusic.qq.com/'];

  for (const item of items) {
    for (const sip of sips) {
      const url = new URL(item.purl, sip).toString();
      const probe = await probeAudioUrl(url);
      if (probe.ok) return { url, filename: item.filename, size: probe.size };
    }
  }

  return null;
}

async function probeAudioUrl(url) {
  try {
    const res = await fetch(url, {
      headers: {
        range: 'bytes=0-511',
        referer: 'https://y.qq.com/',
        'user-agent': 'Mozilla/5.0 Musicio/0.1',
      },
      signal: AbortSignal.timeout(8_000),
    });
    const bytes = Buffer.from(await res.arrayBuffer());
    const head = bytes.subarray(0, 4).toString('ascii');
    const looksLikeAudio = head === 'ID3\u0003' || head === 'ID3\u0004' || head === 'ftyp' || bytes[0] === 0xff;
    return {
      ok: (res.status === 200 || res.status === 206) && looksLikeAudio,
      size: Number(res.headers.get('content-range')?.match(/\/(\d+)$/)?.[1] ?? res.headers.get('content-length') ?? 0),
    };
  } catch {
    return { ok: false, size: 0 };
  }
}

function createGuid() {
  return String(Math.floor(1000000000 + Math.random() * 9000000000));
}

function decodeHtml(text = '') {
  return String(text)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function publicLyricTrack(track = {}) {
  return {
    provider: 'qq',
    id: track.id ? String(track.id) : '',
    mid: track.mid ?? '',
    mediaMid: track.mediaMid ?? '',
    name: track.name ?? '',
    artist: track.artist ?? '',
    album: track.album ?? '',
    coverUrl: track.coverUrl ?? '',
  };
}

function parseLrcLines(lrc = '') {
  const lines = [];
  const timeRe = /\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g;

  for (const rawLine of String(lrc).split(/\r?\n/)) {
    const matches = [...rawLine.matchAll(timeRe)];
    if (!matches.length) continue;

    const text = rawLine.replace(timeRe, '').trim();
    if (!text || /^[\[(（【].*[\])）】]$/.test(text)) continue;

    for (const match of matches) {
      const minutes = Number(match[1]);
      const seconds = Number(match[2]);
      const fraction = match[3] ?? '0';
      const ms = fraction.length === 3
        ? Number(fraction)
        : fraction.length === 2
          ? Number(fraction) * 10
          : Number(fraction) * 100;
      const time = minutes * 60 + seconds + ms / 1000;
      if (Number.isFinite(time)) lines.push({ time, text });
    }
  }

  return lines.sort((a, b) => a.time - b.time);
}

function readIntEnv(name, fallback) {
  const value = Number(process.env[name]);
  if (!Number.isFinite(value) || value <= 0) return fallback;
  return Math.floor(value);
}
