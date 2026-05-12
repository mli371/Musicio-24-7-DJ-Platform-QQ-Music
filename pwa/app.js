/**
 * Musicio FM PWA
 * Single-card private radio interface.
 */

const SAME_ORIGIN = location.port === '3001' || location.port === '';
const SERVER = SAME_ORIGIN
  ? location.origin
  : `${location.protocol}//${location.hostname}:3001`;
const WS_PROTO = location.protocol === 'https:' ? 'wss:' : 'ws:';
const WS_URL = `${WS_PROTO}//${new URL(SERVER).host}/stream`;

const statusEl = document.getElementById('status');
const clockEl = document.getElementById('clock');
const signalTime = document.getElementById('signal-time');
const waveField = document.getElementById('wave-field');
const cover = document.getElementById('cover');
const coverImg = document.getElementById('cover-img');
const signalCover = document.getElementById('signal-cover');
const signalCoverImg = document.getElementById('signal-cover-img');
const trackName = document.getElementById('track-name');
const trackArtist = document.getElementById('track-artist');
const trackSource = document.getElementById('track-source');
const signalTrack = document.getElementById('signal-track');
const signalArtist = document.getElementById('signal-artist');
const signalQueue = document.getElementById('signal-queue');
const miniPlay = document.getElementById('mini-play');
const miniFill = document.getElementById('mini-fill');
const miniLine = document.querySelector('.mini-line');
const miniTime = document.getElementById('mini-time');
const player = document.getElementById('player');
const btnPlay = document.getElementById('btn-play');
const btnNext = document.getElementById('btn-next');
const btnMoreLike = document.getElementById('btn-more-like');
const btnLessLike = document.getElementById('btn-less-like');
const volSlider = document.getElementById('vol');
const progress = document.getElementById('progress');
const timeCur = document.getElementById('time-cur');
const playerBars = document.getElementById('player-bars');
const queueList = document.getElementById('queue-list');
const studioPanel = document.getElementById('studio-panel');
const studioToggle = document.getElementById('studio-toggle');
const studioClose = document.getElementById('studio-close');
const chatForm = document.getElementById('chat-form');
const chatInput = document.getElementById('chat-input');
const messages = document.getElementById('messages');
const lyricsPanel = document.getElementById('lyrics-panel');
const planContent = document.getElementById('plan-content');
const historyList = document.getElementById('history-list');
const railHistory = document.getElementById('rail-history');
const providerList = document.getElementById('provider-list');
const diagnosticsCard = document.getElementById('diagnostics-card');
const playlistStatus = document.getElementById('playlist-status');
const playlistForm = document.getElementById('playlist-form');
const playlistNameInput = document.getElementById('playlist-name-input');
const playlistInput = document.getElementById('playlist-input');
const playlistList = document.getElementById('playlist-list');
const voiceStatus = document.getElementById('voice-status');
const voiceBilling = document.getElementById('voice-billing');
const fishKeyForm = document.getElementById('fish-key-form');
const fishKeyInput = document.getElementById('fish-key-input');
const voiceSearchForm = document.getElementById('voice-search-form');
const voiceQuery = document.getElementById('voice-query');
const voiceList = document.getElementById('voice-list');

let ws;
let ttsQueue = [];
let ttsPlaying = false;
let currentPanel = 'radio';
let bars = [];
let currentTrackKey = '';
let currentTrack = null;
let currentMode = null;
let handlingPlayerError = false;
let seekingPointerId = null;
let playlistConfig = [];
let lyricLines = [];
let lyricRequestKey = '';
let activeLyricIndex = -1;

initVisuals();
bindUI();
connectWS();
loadNow();
loadRailHistory();
tickClock();
setInterval(tickClock, 1000);

function initVisuals() {
  for (let i = 0; i < 46; i += 1) {
    const span = document.createElement('span');
    span.style.height = `${24 + Math.round(Math.abs(Math.sin(i * 0.72)) * 94)}px`;
    span.style.animationDelay = `${(i % 12) * -0.11}s`;
    waveField.appendChild(span);
  }

  for (let i = 0; i < 54; i += 1) {
    const span = document.createElement('span');
    span.className = 'player-bar';
    span.style.height = `${6 + Math.round(Math.abs(Math.sin(i * 0.61)) * 22)}px`;
    playerBars.appendChild(span);
    bars.push(span);
  }
}

function bindUI() {
  document.querySelectorAll('.topnav-link').forEach(tab => {
    tab.addEventListener('click', () => switchPanel(tab.dataset.view));
  });

  document.querySelectorAll('[data-transcript-view]').forEach(tab => {
    tab.addEventListener('click', () => switchTranscriptPane(tab.dataset.transcriptView));
  });

  document.querySelectorAll('[data-command]').forEach(btn => {
    btn.addEventListener('click', () => sendChat(btn.dataset.command));
  });

  studioToggle.addEventListener('click', () => studioPanel.classList.toggle('collapsed'));
  studioClose.addEventListener('click', () => studioPanel.classList.add('collapsed'));

  miniPlay.addEventListener('click', togglePlay);
  btnPlay.addEventListener('click', togglePlay);
  btnNext.addEventListener('click', () => skipCurrentAndFetch());
  btnMoreLike?.addEventListener('click', () => sendCurrentFeedback('like'));
  btnLessLike?.addEventListener('click', () => dislikeAndSkip());
  queueList.addEventListener('click', handleQueueClick);

  bindSeekSurface(playerBars);
  bindSeekSurface(miniLine);

  volSlider.addEventListener('input', () => {
    player.volume = Number(volSlider.value);
  });

  chatForm.addEventListener('submit', event => {
    event.preventDefault();
    const text = chatInput.value.trim();
    if (!text) return;
    chatInput.value = '';
    sendChat(text);
  });

  playlistForm.addEventListener('submit', savePlaylist);
  playlistList.addEventListener('click', handlePlaylistAction);
  fishKeyForm.addEventListener('submit', saveFishKey);
  voiceSearchForm.addEventListener('submit', event => {
    event.preventDefault();
    loadVoiceModels();
  });
}

function switchPanel(panel) {
  currentPanel = panel;
  document.querySelectorAll('.topnav-link').forEach(tab => {
    tab.classList.toggle('active', tab.dataset.view === panel);
  });
  document.querySelectorAll('.studio-section').forEach(section => {
    section.hidden = section.dataset.panel !== panel;
  });
  studioPanel.classList.remove('collapsed');
  if (panel === 'setup') loadProfile();
}

function switchTranscriptPane(view) {
  document.querySelectorAll('[data-transcript-view]').forEach(tab => {
    tab.classList.toggle('active', tab.dataset.transcriptView === view);
  });
  document.querySelectorAll('[data-transcript-pane]').forEach(pane => {
    pane.hidden = pane.dataset.transcriptPane !== view;
  });
  if (view === 'lyrics') updateActiveLyric(player.currentTime);
}

function connectWS() {
  ws = new WebSocket(WS_URL);

  ws.onopen = () => {
    statusEl.innerHTML = '<span></span>Live';
  };

  ws.onclose = () => {
    statusEl.innerHTML = '<span></span>Offline';
    setTimeout(connectWS, 3000);
  };

  ws.onmessage = event => {
    const data = JSON.parse(event.data);
    handleWSEvent(data);
  };
}

function handleWSEvent(data) {
  switch (data.event) {
    case 'play':
    case 'scheduled':
      if (data.say) appendMsg('assistant', data.say);
      updateQueue(data.queue);
      if (data.ttsUrl) {
        playTTS(data.ttsUrl, () => {
          if (data.url) playIncomingTrack(eventTrack(data), { forceReload: Boolean(data.recovered) });
        });
      } else if (data.url) {
        playIncomingTrack(eventTrack(data), { forceReload: Boolean(data.recovered) });
      }
      break;
    case 'tts':
    case 'dj':
      if (data.say) appendMsg('assistant', data.say);
      if (data.ttsUrl) playTTS(data.ttsUrl);
      break;
    case 'sync':
      if (data.nowPlaying?.url) syncTrack(data.nowPlaying);
      updateQueue(data.queue);
      break;
    case 'queue':
      updateQueue(data.queue);
      break;
    case 'next':
      fetchNext();
      break;
    case 'plan':
      planContent.textContent = data.content;
      break;
  }
}

function eventTrack(data) {
  return {
    id: data.songId,
    name: data.name,
    artist: data.artist,
    url: data.url,
    expiresAt: data.expiresAt,
    coverUrl: data.coverUrl,
    reason: data.reason,
    mode: data.mode,
  };
}

function trackKey(track) {
  if (!track) return '';
  const id = track.id ?? track.songId ?? track.mid ?? track.mediaMid;
  if (id) return String(id);
  if (track.url) return String(track.url).split('?')[0];
  return `${track.name ?? ''}|${track.artist ?? ''}`.toLowerCase();
}

function isCurrentTrack(track) {
  const key = trackKey(track);
  return Boolean(key && currentTrackKey && key === currentTrackKey);
}

function updateTrackMeta(track) {
  currentTrack = { ...(currentTrack ?? {}), ...track };
  trackName.textContent = track.name || '未知歌曲';
  trackArtist.textContent = track.artist || '未知艺人';
  trackSource.textContent = sourceLabel(track.reason);
  if (signalTrack) signalTrack.textContent = track.name || '未知歌曲';
  if (signalArtist) signalArtist.textContent = track.artist || '未知艺人';
  updateCover(track.coverUrl);
  loadLyrics(track);
}

function syncTrack(track) {
  if (!track?.url) return;
  currentTrack = track;
  currentMode = track.mode ?? currentMode;
  if (isCurrentTrack(track)) {
    updateTrackMeta(track);
    return;
  }

  if (!currentTrackKey && !player.src) {
    playTrack(track);
    return;
  }

  updateTrackMeta(track);
}

function playIncomingTrack(track, options = {}) {
  if (!track?.url) return;
  if (isCurrentTrack(track) && !options.forceReload) {
    updateTrackMeta(track);
    return;
  }
  playTrack(track);
}

function togglePlay() {
  if (player.paused) {
    player.play();
    setPlayIcon(true);
  } else {
    player.pause();
    setPlayIcon(false);
  }
}

function setPlayIcon(isPlaying) {
  const icon = isPlaying ? '⏸' : '▶';
  btnPlay.textContent = icon;
  miniPlay.textContent = icon;
}

function playTTS(url, onEnd) {
  ttsQueue.push({ url, onEnd });
  if (!ttsPlaying) flushTTS();
}

function flushTTS() {
  if (!ttsQueue.length) {
    ttsPlaying = false;
    return;
  }

  ttsPlaying = true;
  const { url, onEnd } = ttsQueue.shift();
  const audio = new Audio(`${SERVER}${url}`);
  audio.volume = Number(volSlider.value);
  audio.onended = () => {
    onEnd?.();
    flushTTS();
  };
  audio.play().catch(() => flushTTS());
}

function playTrack(trackOrUrl, name = '', artist = '') {
  const track = typeof trackOrUrl === 'object'
    ? trackOrUrl
    : { url: trackOrUrl, name, artist };

  if (!track?.url) return;

  currentTrack = track;
  currentMode = track.mode ?? currentMode;
  currentTrackKey = trackKey(track);
  player.src = track.url;
  player.volume = Number(volSlider.value);
  player.play().catch(error => {
    if (error?.name !== 'AbortError') console.error(error);
  });
  player._prefetched = false;
  setPlayIcon(true);

  updateTrackMeta(track);
}

function updateCover(url) {
  if (url) {
    cover.classList.add('has-image');
    coverImg.src = url;
    signalCover?.classList.add('has-image');
    if (signalCoverImg) signalCoverImg.src = url;
    return;
  }

  cover.classList.remove('has-image');
  coverImg.removeAttribute('src');
  signalCover?.classList.remove('has-image');
  signalCoverImg?.removeAttribute('src');
}

function updateQueue(queue = []) {
  if (signalQueue) signalQueue.textContent = Array.isArray(queue) ? String(queue.length) : '0';

  if (!Array.isArray(queue) || !queue.length) {
    queueList.innerHTML = '<li class="empty">队列为空</li>';
    return;
  }

  queueList.innerHTML = '';
  queue.forEach((track, index) => {
    const li = document.createElement('li');
    li.dataset.index = String(index);
    li.innerHTML = `
      <span class="queue-index">${index + 1}</span>
      <button class="queue-main" type="button" data-queue-action="play" title="播放这首">
        <strong>${escapeHtml(track.name || '未知歌曲')}</strong>
        <span>${escapeHtml(track.artist || '')}</span>
        <em>${escapeHtml(sourceLabel(track.reason))}</em>
      </button>
      <span class="queue-actions">
        <button type="button" data-queue-action="replace" title="换一首">换</button>
        <button type="button" data-queue-action="remove" title="移除">×</button>
      </span>
    `;
    queueList.appendChild(li);
  });
}

async function handleQueueClick(event) {
  const button = event.target.closest('[data-queue-action]');
  if (!button) return;
  const li = button.closest('li[data-index]');
  const index = Number(li?.dataset.index);
  const action = button.dataset.queueAction;
  if (!Number.isInteger(index)) return;

  try {
    if (action === 'play') {
      const data = await postJSON('/api/queue/play', { index, mode: currentMode });
      updateQueue(data.queue);
      if (data.say) appendMsg('assistant', data.say);
      if (data.track?.url) playTrack(data.track);
      return;
    }

    if (action === 'remove') {
      const data = await postJSON('/api/queue/remove', { index, mode: currentMode });
      updateQueue(data.queue);
      appendMsg('assistant', `已从队列移除《${data.removed?.name ?? '这首歌'}》。`);
      return;
    }

    if (action === 'replace') {
      const data = await postJSON('/api/queue/replace', { index, mode: currentMode });
      updateQueue(data.queue);
      appendMsg('assistant', `已把《${data.replaced?.name ?? '这首歌'}》换成《${data.replacement?.name ?? '新歌'}》。`);
    }
  } catch (e) {
    console.error('[queue action]', e);
    appendMsg('assistant', '队列操作失败，稍后再试。');
  }
}

function sourceLabel(reason = '') {
  if (/QQ|radar|guess|日推|推荐流/i.test(reason)) return 'QQ REC';
  if (/本地/.test(reason)) return 'MUSICIO REC';
  if (/用户明确指定|点歌/.test(reason)) return 'REQUEST';
  return 'PRIVATE FM';
}

player.addEventListener('timeupdate', () => {
  if (!canSeek()) return;

  const pct = updatePlaybackProgress();
  updateActiveLyric(player.currentTime);

  if (player.duration - player.currentTime < 10 && !player._prefetched) {
    player._prefetched = true;
    fetchNext(true);
  }
});

player.addEventListener('ended', () => {
  player._prefetched = false;
  setPlayIcon(false);
  reportFeedback('complete');
  fetchNext();
});

player.addEventListener('error', () => {
  if (handlingPlayerError) return;
  handlingPlayerError = true;
  setPlayIcon(false);
  fetchNextAfterFailure({ code: player.error?.code ?? null }).finally(() => {
    handlingPlayerError = false;
  });
});

function updateBars(pct) {
  const played = Math.round(pct * bars.length);
  bars.forEach((bar, index) => bar.classList.toggle('played', index < played));
}

function bindSeekSurface(surface) {
  if (!surface) return;

  surface.addEventListener('pointerdown', event => {
    if (!canSeek()) return;
    seekingPointerId = event.pointerId;
    surface.setPointerCapture?.(event.pointerId);
    seekFromPointer(surface, event);
  });

  surface.addEventListener('pointermove', event => {
    if (seekingPointerId !== event.pointerId || !canSeek()) return;
    seekFromPointer(surface, event);
  });

  surface.addEventListener('pointerup', event => finishSeek(surface, event));
  surface.addEventListener('pointercancel', event => finishSeek(surface, event));
}

function finishSeek(surface, event) {
  if (seekingPointerId !== event.pointerId) return;
  if (canSeek()) seekFromPointer(surface, event);
  surface.releasePointerCapture?.(event.pointerId);
  seekingPointerId = null;
}

function seekFromPointer(surface, event) {
  event.preventDefault();
  const rect = surface.getBoundingClientRect();
  const pct = clamp((event.clientX - rect.left) / rect.width, 0, 1);
  player.currentTime = pct * player.duration;
  updatePlaybackProgress();
}

function updatePlaybackProgress() {
  const pct = canSeek() ? player.currentTime / player.duration : 0;
  progress.value = pct * 100;
  timeCur.textContent = fmt(player.currentTime);
  miniTime.textContent = `${fmt(player.currentTime)} / ${fmt(player.duration)}`;
  miniFill.style.width = `${pct * 100}%`;
  updateBars(pct);
  return pct;
}

async function loadLyrics(track) {
  const key = trackKey(track);
  if (!key || key === lyricRequestKey) return;
  lyricRequestKey = key;
  lyricLines = [];
  activeLyricIndex = -1;
  renderLyrics(null, '歌词加载中...');

  try {
    const params = new URLSearchParams();
    if (track.id) params.set('id', track.id);
    if (track.mid) params.set('mid', track.mid);
    if (track.mediaMid) params.set('mediaMid', track.mediaMid);
    if (track.provider) params.set('provider', track.provider);
    if (!track.id && !track.mid && track.name) params.set('q', `${track.name} ${track.artist ?? ''}`.trim());

    const res = await fetch(`${SERVER}/api/lyric?${params.toString()}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
    if (key !== lyricRequestKey) return;

    lyricLines = Array.isArray(data.lyric?.lines) ? data.lyric.lines : [];
    renderLyrics(lyricLines);
    updateActiveLyric(player.currentTime);
  } catch (e) {
    if (key !== lyricRequestKey) return;
    console.warn('[lyrics]', e.message);
    renderLyrics(null, '暂时没有歌词');
  }
}

function renderLyrics(lines, emptyText = '等待歌词') {
  if (!lyricsPanel) return;
  lyricsPanel.innerHTML = '';
  if (!Array.isArray(lines) || !lines.length) {
    const empty = document.createElement('div');
    empty.className = 'lyrics-empty';
    empty.textContent = emptyText;
    lyricsPanel.appendChild(empty);
    return;
  }

  const fragment = document.createDocumentFragment();
  lines.forEach((line, index) => {
    const div = document.createElement('div');
    div.className = 'lyrics-line';
    div.dataset.index = String(index);
    div.dataset.time = String(line.time ?? 0);
    div.textContent = line.text || '';
    fragment.appendChild(div);
  });
  lyricsPanel.appendChild(fragment);
}

function updateActiveLyric(currentTime = 0) {
  if (!lyricLines.length || !lyricsPanel || lyricsPanel.hidden) return;
  let nextIndex = -1;
  for (let i = 0; i < lyricLines.length; i += 1) {
    if (Number(lyricLines[i].time) <= currentTime + 0.25) nextIndex = i;
    else break;
  }
  if (nextIndex === activeLyricIndex) return;

  const previous = lyricsPanel.querySelector('.lyrics-line.active');
  previous?.classList.remove('active');
  const active = lyricsPanel.querySelector(`.lyrics-line[data-index="${nextIndex}"]`);
  active?.classList.add('active');
  scrollActiveLyricIntoPanel(active);
  activeLyricIndex = nextIndex;
}

function scrollActiveLyricIntoPanel(active) {
  if (!active || !lyricsPanel) return;

  const panelRect = lyricsPanel.getBoundingClientRect();
  const activeRect = active.getBoundingClientRect();
  const targetDelta = activeRect.top - panelRect.top - ((panelRect.height - activeRect.height) / 2);
  const targetTop = lyricsPanel.scrollTop + targetDelta;

  lyricsPanel.scrollTo({
    top: Math.max(0, targetTop),
    behavior: 'auto',
  });
}

function canSeek() {
  return Number.isFinite(player.duration) && player.duration > 0;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function fmt(seconds = 0) {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

function tickClock() {
  const now = new Date();
  const time = now.toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  clockEl.textContent = time;
  if (signalTime) signalTime.textContent = time;
}

async function fetchNext(prefetchOnly = false) {
  try {
    if (prefetchOnly) {
      const res = await fetch(`${SERVER}/api/now`);
      const { queue } = await res.json();
      const head = queue?.[0];
      if (head?.url) new Audio(head.url);
      updateQueue(queue);
      return;
    }

    const res = await fetch(`${SERVER}/api/next`, { method: 'POST' });
    if (!res.ok) throw new Error(`next failed: ${res.status}`);
    const { track, queue, say, sayTtsUrl } = await res.json();
    updateQueue(queue);

    if (say) appendMsg('assistant', say);

    if (sayTtsUrl) {
      playTTS(sayTtsUrl, () => {
        playIncomingTrack(track);
      });
      return;
    }

    playIncomingTrack(track);
  } catch (e) {
    console.error('[fetchNext]', e);
    appendMsg('assistant', '切歌失败，刷新页面后再试。');
  }
}

async function fetchNextAfterFailure(meta = null) {
  try {
    const data = await postJSON('/api/player/failed-next', {
      track: activeTrackPayload(),
      mode: currentMode,
      meta,
    });

    updateQueue(data.queue);
    if (data.say) appendMsg('assistant', data.say);

    if (data.sayTtsUrl) {
      playTTS(data.sayTtsUrl, () => playIncomingTrack(data.track, { forceReload: data.event === 'url-refreshed' }));
      return;
    }

    playIncomingTrack(data.track, { forceReload: data.event === 'url-refreshed' });
  } catch (e) {
    console.error('[fetchNextAfterFailure]', e);
    appendMsg('assistant', '这首音频加载失败，自动跳到下一首。');
    await reportFeedback('failed', meta);
    await fetchNext();
  }
}

async function skipCurrentAndFetch() {
  await reportFeedback('skip');
  return fetchNext();
}

async function sendChat(text) {
  const normalized = String(text ?? '').trim();
  if (!normalized) return;

  appendMsg('user', normalized);

  try {
    const res = await fetch(`${SERVER}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: normalized }),
    });
    if (!res.ok) throw new Error(`chat failed: ${res.status}`);
    const data = await res.json();

    currentMode = data.mode ?? currentMode;
    if (data.say) appendMsg('assistant', data.say);
    updateQueue(data.queue);

    if (data.sayTtsUrl) {
      playTTS(data.sayTtsUrl, () => {
        playChatResponseTrack(data);
      });
    } else {
      playChatResponseTrack(data);
    }
  } catch (e) {
    appendMsg('assistant', '出了点小问题，稍后再试。');
    console.error(e);
  }
}

function playChatResponseTrack(data) {
  const track = data.nowPlaying ?? data.track;
  if (!track?.url) return;

  const hasNewPlayback =
    data.event === 'next' ||
    (Array.isArray(data.play) && data.play.length > 0);

  if (!hasNewPlayback) return;
  if (isCurrentTrack(track)) {
    updateTrackMeta(track);
    return;
  }

  playTrack({ ...track, mode: data.mode ?? track.mode });
}

async function dislikeAndSkip() {
  await sendCurrentFeedback('dislike', { silent: true });
  appendMsg('assistant', '收到，后面少放这个方向，先换一首。');
  return fetchNext();
}

async function sendCurrentFeedback(action, options = {}) {
  await reportFeedback(action);
  if (!options.silent) {
    appendMsg('assistant', action === 'like'
      ? '收到，后面多往这个方向推荐。'
      : '收到，后面少放这个方向。');
  }
}

async function reportFeedback(action, meta = null) {
  try {
    const track = activeTrackPayload();
    await postJSON('/api/feedback', {
      action,
      ...(track ? { track } : {}),
      mode: currentMode,
      meta,
    });
  } catch (e) {
    console.warn('[feedback]', e.message);
  }
}

function activeTrackPayload() {
  if (currentTrack?.id || currentTrack?.name || currentTrack?.url) return currentTrack;
  const name = trackName.textContent?.trim();
  if (!name || name === '等待开播') return null;
  return {
    name,
    artist: trackArtist.textContent?.trim() || '',
    reason: trackSource.textContent?.trim() || '',
  };
}

async function postJSON(path, body = {}) {
  const res = await fetch(`${SERVER}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function appendMsg(role, text) {
  const normalized = String(text ?? '').trim();
  if (!normalized) return;

  const last = messages.lastElementChild;
  if (last?.dataset.role === role && last?.dataset.text === normalized) return;

  const article = document.createElement('article');
  article.className = `turn ${role}`;
  article.dataset.role = role;
  article.dataset.text = normalized;
  article.innerHTML = `
    <div class="turn-head"><span>${role === 'user' ? 'You' : 'Musicio'}</span> · ${clockEl.textContent || 'now'}</div>
    <div class="turn-body">${escapeHtml(normalized)}</div>
  `;
  messages.appendChild(article);
  messages.scrollTop = messages.scrollHeight;
}

async function loadNow() {
  try {
    const res = await fetch(`${SERVER}/api/now`);
    const data = await res.json();
    if (data.nowPlaying?.url) syncTrack(data.nowPlaying);
    updateQueue(data.queue);
  } catch (e) {
    console.error('[loadNow]', e);
  }
}

async function loadProfile() {
  await loadProviders();
  await loadDiagnostics();
  await loadPlaylists();
  const voice = await loadVoiceStatus();
  if (voice?.ok) {
    loadVoiceBilling();
    loadVoiceModels();
  } else {
    voiceBilling.textContent = '';
    voiceList.innerHTML = '<li class="empty">等待 Fish API Key</li>';
  }

  try {
    const res = await fetch(`${SERVER}/api/plan/today`);
    const { plan } = await res.json();
    planContent.textContent = plan ?? '今天还没有规划';
  } catch {
    planContent.textContent = '加载失败';
  }

  try {
    const res = await fetch(`${SERVER}/api/history`);
    const { plays } = await res.json();
    renderHistory(historyList, plays, 12);
    renderHistory(railHistory, plays, 5);
  } catch {
    historyList.innerHTML = '<li>加载失败</li>';
  }
}

async function loadRailHistory() {
  if (!railHistory) return;
  try {
    const res = await fetch(`${SERVER}/api/history`);
    const { plays } = await res.json();
    renderHistory(railHistory, plays, 5);
  } catch {
    railHistory.innerHTML = '<li>最近播放加载失败</li>';
  }
}

function renderHistory(target, plays = [], limit = 8) {
  if (!target) return;
  target.innerHTML = '';
  plays.slice(0, limit).forEach(play => {
    const li = document.createElement('li');
    li.innerHTML = `
      <strong>${escapeHtml(play.song_name || '未知歌曲')}</strong>
      <span>${escapeHtml(play.artist || '')}</span>
    `;
    target.appendChild(li);
  });
  if (!plays.length) target.innerHTML = '<li>还没有播放记录</li>';
}

async function loadProviders() {
  try {
    const res = await fetch(`${SERVER}/api/providers`);
    const data = await res.json();
    const rows = [
      ['AI', data.ai?.provider, data.ai?.ok],
      ['Music', data.music?.provider, data.music?.ok],
      ['TTS', data.tts?.provider, data.tts?.configured],
      ['Weather', data.weather?.provider, data.weather?.ok],
      ['Calendar', data.calendar?.provider, data.calendar?.ok],
    ];
    providerList.innerHTML = '';
    rows.forEach(([label, provider, ok]) => {
      const li = document.createElement('li');
      li.innerHTML = `<strong>${label}</strong><span class="${ok ? 'ok' : 'warn'}">${escapeHtml(provider ?? 'unknown')} · ${ok ? 'ready' : 'todo'}</span>`;
      providerList.appendChild(li);
    });
  } catch {
    providerList.innerHTML = '<li>系统状态加载失败</li>';
  }
}

async function loadDiagnostics() {
  if (!diagnosticsCard) return;
  diagnosticsCard.textContent = '加载中...';
  try {
    const [diagnosticsRes, contextRes] = await Promise.all([
      fetch(`${SERVER}/api/diagnostics`),
      fetch(`${SERVER}/api/context/debug?input=${encodeURIComponent('Setup diagnostics')}`),
    ]);
    const diagnostics = await diagnosticsRes.json();
    const context = await contextRes.json();
    if (!diagnosticsRes.ok || !diagnostics.ok) throw new Error(diagnostics.error || `HTTP ${diagnosticsRes.status}`);
    if (!contextRes.ok || !context.ok) throw new Error(context.error || `HTTP ${contextRes.status}`);
    renderDiagnostics(diagnostics, context);
  } catch (e) {
    diagnosticsCard.innerHTML = `<span class="warn">诊断加载失败：${escapeHtml(e.message)}</span>`;
  }
}

function renderDiagnostics(diagnostics, context) {
  const now = diagnostics.player?.nowPlaying;
  const queueSize = diagnostics.player?.queueSize ?? 0;
  const feedbackCounts = diagnostics.feedback?.counts ?? {};
  const warnings = diagnostics.health?.warnings ?? [];
  const topSources = countQueueSources(diagnostics.player?.queue ?? []);
  const prompt = context.prompt ?? {};
  const playlist = diagnostics.playlists ?? {};

  diagnosticsCard.innerHTML = `
    <div class="diag-grid">
      <div><span>Prompt</span><strong>${prompt.chars ?? 0}</strong><em>${prompt.fragmentCount ?? 0} fragments</em></div>
      <div><span>Queue</span><strong>${queueSize}</strong><em>${escapeHtml(topSources || 'empty')}</em></div>
      <div><span>Playlist</span><strong>${playlist.profile?.trackCount ?? 0}</strong><em>${playlist.count ?? 0} lists</em></div>
      <div><span>Feedback</span><strong>${diagnostics.feedback?.total ?? 0}</strong><em>${escapeHtml(formatFeedbackCounts(feedbackCounts))}</em></div>
    </div>
    <div class="diag-line">
      <span>Now</span>
      <strong>${now ? escapeHtml(`${now.name} - ${now.artist || '未知歌手'}`) : 'Idle'}</strong>
    </div>
    <div class="diag-line">
      <span>Health</span>
      <strong class="${diagnostics.health?.ready ? 'ok' : 'warn'}">${diagnostics.health?.ready ? 'ready' : 'attention'}</strong>
    </div>
    ${warnings.length ? `<ul class="diag-warnings">${warnings.slice(0, 4).map(item => `<li>${escapeHtml(item)}</li>`).join('')}</ul>` : ''}
    <details class="diag-context">
      <summary>Context fragments</summary>
      <ol>${(prompt.fragments ?? []).map(fragment => `
        <li>
          <strong>${escapeHtml(fragment.title)}</strong>
          <span>${fragment.chars} chars · ${fragment.lines} lines</span>
          <p>${escapeHtml(fragment.preview)}</p>
        </li>
      `).join('')}</ol>
    </details>
  `;
}

function countQueueSources(queue = []) {
  const counts = queue.reduce((acc, track) => {
    const source = track.source || 'unknown';
    acc[source] = (acc[source] ?? 0) + 1;
    return acc;
  }, {});
  return Object.entries(counts).map(([key, value]) => `${key}:${value}`).join(' · ');
}

function formatFeedbackCounts(counts = {}) {
  const text = Object.entries(counts).map(([key, value]) => `${key}:${value}`).join(' ');
  return text || 'none';
}

async function loadPlaylists() {
  playlistStatus.textContent = '加载中...';
  try {
    const res = await fetch(`${SERVER}/api/music/playlists`);
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
    renderPlaylists(data);
    return data;
  } catch (e) {
    playlistStatus.textContent = e.message;
    playlistList.innerHTML = '<li class="error">歌单状态加载失败</li>';
    return null;
  }
}

async function savePlaylist(event) {
  event.preventDefault();
  const rawId = playlistInput.value.trim();
  if (!rawId) return;

  playlistStatus.textContent = '保存中...';
  try {
    const next = [
      {
        id: rawId,
        name: playlistNameInput.value.trim() || 'QQ 歌单',
        description: 'Setup 页面添加',
        enabled: true,
      },
      ...playlistConfig,
    ];
    await postJSON('/api/music/playlists/config', { playlists: next });
    playlistInput.value = '';
    playlistNameInput.value = '';
    await loadPlaylists();
  } catch (e) {
    playlistStatus.textContent = e.message;
  }
}

async function handlePlaylistAction(event) {
  const button = event.target.closest('button[data-playlist-action]');
  if (!button) return;

  const id = button.dataset.id;
  const action = button.dataset.playlistAction;
  if (!id) return;

  if (action === 'refresh') {
    button.disabled = true;
    button.textContent = '检查中';
    playlistStatus.textContent = '正在刷新歌单并过滤不可播歌曲...';
    try {
      await postJSON('/api/music/playlists/refresh', { id });
      await loadPlaylists();
    } catch (e) {
      playlistStatus.textContent = e.message;
      button.disabled = false;
      button.textContent = '刷新';
    }
  }

  if (action === 'remove') {
    playlistStatus.textContent = '保存中...';
    try {
      await postJSON('/api/music/playlists/config', {
        playlists: playlistConfig.filter(item => item.id !== id),
      });
      await loadPlaylists();
    } catch (e) {
      playlistStatus.textContent = e.message;
    }
  }
}

function renderPlaylists(data) {
  const items = data.playlists ?? [];
  playlistConfig = items.map(item => ({
    id: item.id,
    name: item.name,
    description: item.description,
    enabled: item.enabled !== false,
  }));

  if (!items.length) {
    playlistStatus.textContent = '还没有配置 QQ 歌单';
    playlistList.innerHTML = '<li class="empty">粘贴 QQ 音乐歌单链接或 ID 后保存</li>';
    return;
  }

  playlistStatus.textContent = `${data.readyCount ?? 0}/${items.length} 个歌单已有可播缓存`;
  playlistList.innerHTML = '';
  items.forEach(item => {
    const cache = item.cache;
    const li = document.createElement('li');
    const cachedCount = cache?.cachedCount ?? cache?.playableCount ?? 0;
    li.className = cachedCount ? 'ready' : 'warn';
    const meta = cache
      ? playlistCacheMeta(cache, cachedCount)
      : '未刷新';
    const fetched = cache?.fetchedAt
      ? new Date(cache.fetchedAt).toLocaleString([], { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
      : '';
    li.innerHTML = `
      <div class="playlist-main">
        <strong>${escapeHtml(item.name || item.id)}</strong>
        <span>${escapeHtml(item.id)} · ${escapeHtml(meta)}</span>
        ${fetched ? `<em>${escapeHtml(fetched)}</em>` : ''}
      </div>
      <div class="playlist-actions">
        <button type="button" data-playlist-action="refresh" data-id="${escapeHtml(item.id)}">刷新</button>
        <button type="button" data-playlist-action="remove" data-id="${escapeHtml(item.id)}">删除</button>
      </div>
    `;
    playlistList.appendChild(li);
  });
}

function playlistCacheMeta(cache, cachedCount = 0) {
  const parts = [];
  if (cache.checkedCount) parts.push(`${cache.playableCount}/${cache.checkedCount} 可播`);
  if (cachedCount) parts.push(`缓存 ${cachedCount} 首`);
  if (cache.rawCount) parts.push(`原始 ${cache.rawCount} 首`);
  if (cache.unverifiedCount) parts.push(`${cache.unverifiedCount} 首未检查`);
  if (cache.probeStatus === 'rate-limited') parts.push('QQ 限流，稍后再验');
  return parts.join(' · ') || '未刷新';
}

async function saveFishKey(event) {
  event.preventDefault();
  const apiKey = fishKeyInput.value.trim();
  if (!apiKey) return;

  try {
    const res = await fetch(`${SERVER}/api/voice/api-key`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
    fishKeyInput.value = '';
    await loadProviders();
    await loadVoiceStatus();
    await loadVoiceBilling();
    await loadVoiceModels();
  } catch (e) {
    renderVoiceError(e.message);
  }
}

async function loadVoiceStatus() {
  try {
    const res = await fetch(`${SERVER}/api/voice/status`);
    const data = await res.json();
    voiceStatus.textContent = data.configured
      ? `已选声音 ${shortId(data.referenceId)} · ${data.model}`
      : data.ok
        ? `API Key 已保存 · ${data.model}`
        : '未配置 Fish API Key';
    return data;
  } catch {
    voiceStatus.textContent = 'Fish 状态加载失败';
    return null;
  }
}

async function loadVoiceBilling() {
  try {
    const res = await fetch(`${SERVER}/api/voice/billing`);
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
    const credit = data.billing?.credit;
    const pkg = data.billing?.package;
    const bits = [];
    if (credit) bits.push(`API credit ${credit.credit}`);
    if (pkg) {
      const expired = pkg.finishedAt && new Date(pkg.finishedAt).getTime() <= Date.now();
      bits.push(expired ? `${pkg.type || 'package'} 已过期` : `${pkg.type || 'package'} ${pkg.balance}/${pkg.total}`);
    }
    voiceBilling.textContent = bits.length ? bits.join(' · ') : '余额信息不可用';
  } catch (e) {
    voiceBilling.textContent = e.message;
  }
}

async function loadVoiceModels() {
  voiceList.innerHTML = '<li class="empty">加载中...</li>';
  try {
    const params = new URLSearchParams({
      query: voiceQuery.value.trim(),
      language: 'zh',
      pageSize: '12',
      sortBy: 'task_count',
    });
    const res = await fetch(`${SERVER}/api/voice/models?${params.toString()}`);
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
    renderVoiceModels(data.items ?? []);
  } catch (e) {
    renderVoiceError(e.message);
  }
}

function renderVoiceModels(models) {
  voiceList.innerHTML = '';
  if (!models.length) {
    voiceList.innerHTML = '<li class="empty">没有匹配声音</li>';
    return;
  }

  models.forEach(model => {
    const li = document.createElement('li');
    const title = document.createElement('div');
    title.className = 'voice-title';
    title.innerHTML = `<strong>${escapeHtml(model.title)}</strong><span>${model.taskCount ?? 0} 次</span>`;

    const meta = document.createElement('div');
    meta.className = 'voice-meta';
    const bits = [
      model.type || '',
      model.author ? `by ${model.author}` : '',
      model.languages?.length ? model.languages.join(', ') : '',
      model.tags?.slice(0, 4).join(', ') || '',
    ].filter(Boolean);
    meta.textContent = bits.join(' · ') || shortId(model.id);

    const actions = document.createElement('div');
    actions.className = 'voice-actions';

    const preview = document.createElement('button');
    preview.type = 'button';
    preview.textContent = '试听';
    preview.addEventListener('click', () => previewVoice(model.id));

    const select = document.createElement('button');
    select.type = 'button';
    select.className = 'primary';
    select.textContent = '选用';
    select.addEventListener('click', () => selectVoice(model));

    actions.append(preview, select);
    li.append(title, meta, actions);
    voiceList.appendChild(li);
  });
}

async function previewVoice(referenceId) {
  try {
    const res = await fetch(`${SERVER}/api/voice/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        referenceId,
        text: '这里是 Musicio，今晚我们慢慢听。',
      }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
    playTTS(data.ttsUrl);
  } catch (e) {
    renderVoiceError(e.message);
  }
}

async function selectVoice(model) {
  try {
    const res = await fetch(`${SERVER}/api/voice/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ referenceId: model.id, ttsModel: 's2-pro' }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
    await loadProviders();
    await loadVoiceStatus();
    appendMsg('assistant', `已选用 ${model.title}`);
  } catch (e) {
    renderVoiceError(e.message);
  }
}

function renderVoiceError(message) {
  voiceList.innerHTML = `<li class="error">${escapeHtml(message)}</li>`;
}

function shortId(id = '') {
  return id ? `${id.slice(0, 6)}...${id.slice(-4)}` : '';
}

function escapeHtml(text = '') {
  return String(text).replace(/[&<>"']/g, ch => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));
}

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}
