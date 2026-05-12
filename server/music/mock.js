import { normalizeTracks, normalizeTrack } from './normalize.js';

const DEMO_TRACKS = [
  { id: 'mock-night-drive', name: 'Night Drive Loop', artist: 'Musicio Demo', album: 'Local Demo', duration: 12000 },
  { id: 'mock-soft-signal', name: 'Soft Signal', artist: 'Musicio Demo', album: 'Local Demo', duration: 10000 },
  { id: 'mock-morning-pulse', name: 'Morning Pulse', artist: 'Musicio Demo', album: 'Local Demo', duration: 9000 },
  { id: 'mock-focus-line', name: 'Focus Line', artist: 'Musicio Demo', album: 'Local Demo', duration: 14000 },
];

export function getMockMusicStatus() {
  return {
    provider: 'mock',
    ok: true,
    mode: 'demo',
    message: 'Mock music is active. It returns generated local WAV URLs.',
  };
}

export async function searchMockSong(query = '', limit = 10) {
  const q = query.toLowerCase();
  const ranked = DEMO_TRACKS.filter(t =>
    !q || `${t.name} ${t.artist} ${t.album}`.toLowerCase().includes(q)
  );
  return normalizeTracks((ranked.length ? ranked : DEMO_TRACKS).slice(0, limit), 'mock');
}

export async function getMockSongUrl(trackOrId) {
  const id = typeof trackOrId === 'object' ? trackOrId.id : String(trackOrId);
  const base = DEMO_TRACKS.find(t => t.id === id) ?? DEMO_TRACKS[0];
  const track = normalizeTrack({ ...base, ...(typeof trackOrId === 'object' ? trackOrId : {}) }, 'mock');
  const audio = createToneBuffer(track.id);
  return {
    url: `/mock-audio/${encodeURIComponent(track.id)}.wav`,
    br: 705600,
    size: audio.byteLength,
    expiresAt: Date.now() + 60 * 60 * 1000,
  };
}

export async function getMockLyric(trackOrId) {
  const id = typeof trackOrId === 'object' ? trackOrId.id : String(trackOrId);
  return {
    lrc: `[00:00.00] Musicio demo track ${id}\n[00:03.00] Local provider is working`,
    tlyric: '',
  };
}

export async function getMockPlaylist() {
  return normalizeTracks(DEMO_TRACKS, 'mock');
}

export function getMockAudioBuffer(id = 'mock') {
  return createToneBuffer(id);
}

function createToneBuffer(seed = 'mock') {
  const sampleRate = 44100;
  const seconds = 8;
  const frames = sampleRate * seconds;
  const bytesPerSample = 2;
  const dataSize = frames * bytesPerSample;
  const buffer = Buffer.alloc(44 + dataSize);
  const freq = 220 + (hash(seed) % 220);

  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * bytesPerSample, 28);
  buffer.writeUInt16LE(bytesPerSample, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);

  for (let i = 0; i < frames; i += 1) {
    const fade = Math.min(1, i / 4000, (frames - i) / 4000);
    const sample = Math.sin((2 * Math.PI * freq * i) / sampleRate) * 0.18 * fade;
    buffer.writeInt16LE(Math.round(sample * 32767), 44 + i * bytesPerSample);
  }

  return buffer;
}

function hash(input) {
  return String(input).split('').reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) >>> 0, 0);
}
