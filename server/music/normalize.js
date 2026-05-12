export function normalizeTrack(track = {}, provider = 'unknown') {
  const artist = track.artist ?? track.artists ?? '';
  return {
    provider: track.provider ?? provider,
    id: track.id != null ? String(track.id) : '',
    mid: track.mid != null ? String(track.mid) : '',
    mediaMid: track.mediaMid != null ? String(track.mediaMid) : '',
    name: track.name ? String(track.name) : '',
    artist: Array.isArray(artist) ? artist.join(' / ') : String(artist),
    album: track.album ? String(track.album) : '',
    duration: Number(track.duration ?? 0),
    coverUrl: track.coverUrl ?? '',
    playableUrl: track.playableUrl ?? track.url ?? '',
    expiresAt: Number(track.expiresAt ?? 0),
  };
}

export function normalizeTracks(tracks = [], provider = 'unknown') {
  return tracks.map(t => normalizeTrack(t, provider)).filter(t => t.name || t.id || t.mid);
}
