/**
 * CONTEXT.JS — 提示词组装
 * 每次触发把 6 片碎片拼成完整的 system prompt + messages
 *
 * 片段顺序:
 *  ① 系统提示词   prompts/dj-persona.md
 *  ② 用户语料     user/*.md
 *  ③ 环境注入     weather · calendar · now
 *  ④ 已检索记忆   state.db plays
 *  ⑤ 用户输入/工具结果  由调用方传入
 *  ⑥ 执行轨迹     scheduler · webhook (可选)
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { getRecentMessages, getRecentPlays, getPlan, getRecentFeedback } from './state.js';
import { getPlaylistProfile } from './playlists.js';
import { getCurrentWeather } from './weather.js';
import { getUpcomingEvents } from './calendar.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const DEFAULT_TIMEZONE = 'America/Los_Angeles';

// ── 读文件工具 ─────────────────────────────────────────────
function readFile(relPath, fallback = '') {
  try {
    return fs.readFileSync(path.join(ROOT, relPath), 'utf-8').trim();
  } catch {
    return fallback;
  }
}

// ── ① 系统人设 ─────────────────────────────────────────────
function getPersona() {
  return readFile('prompts/dj-persona.md', '你是 Musicio，一位个性鲜明的私人 AI 电台 DJ。');
}

// ── ② 用户语料 ─────────────────────────────────────────────
function getUserFlavor() {
  const files = ['user/taste.md', 'user/routines.md', 'user/mood-rules.md'];
  const parts = files.map(f => {
    const content = readFile(f);
    return content ? `### ${path.basename(f)}\n${content}` : '';
  }).filter(Boolean);
  return parts.length ? `## 用户画像\n${parts.join('\n\n')}` : '';
}

// ── ③ 环境注入 ─────────────────────────────────────────────
async function getEnvContext(weatherData = null, calendarEvents = []) {
  const now = new Date();
  const timezone = process.env.SCHEDULER_TIMEZONE || process.env.LOCAL_TIMEZONE || DEFAULT_TIMEZONE;
  const timeStr = now.toLocaleString('zh-CN', { timeZone: timezone });
  const hour = getZonedHour(now, timezone);
  const period = hour < 6 ? '深夜' : hour < 12 ? '上午' : hour < 18 ? '下午' : '晚上';

  const lines = [
    `## 当前环境`,
    `- 时间: ${timeStr} (${period})`,
    `- 时区: ${timezone}`,
    `- 星期: ${'日一二三四五六'[getZonedWeekday(now, timezone)]}`,
  ];

  const weather = weatherData ?? await getCurrentWeather({ allowStale: true }).catch(() => null);
  if (weather) lines.push(`- 天气: ${formatWeather(weather)}`);

  const events = calendarEvents?.length
    ? calendarEvents
    : await getUpcomingEvents({ allowStale: true }).catch(() => []);
  if (events.length) {
    lines.push(`- 日历: ${events.slice(0, 5).map(formatCalendarEvent).join('；')}`);
  }

  // 今日规划
  const dateKey = now.toISOString().slice(0, 10);
  const plan = getPlan(dateKey);
  if (plan) {
    lines.push(`\n## 今日声音规划\n${plan.content}`);
  }

  return lines.join('\n');
}

function formatWeather(weather = {}) {
  const city = weather.city ? `${weather.city} ` : '';
  const text = weather.text || '未知';
  const temp = weather.tempC ?? weather.temp ?? null;
  const tempText = temp != null
    ? `${temp}°C${weather.tempF != null ? `/${weather.tempF}°F` : ''}`
    : '?°C';
  const rain = weather.rainChance != null ? `, 降雨概率 ${weather.rainChance}%` : '';
  const wind = weather.windKmh != null ? `, 风速 ${weather.windKmh}km/h` : '';
  return `${city}${text}, ${tempText}${rain}${wind}`;
}

// ── ④ 记忆检索 ─────────────────────────────────────────────
function getMemoryContext() {
  const plays = getRecentPlays(15);
  const feedback = getFeedbackSummary();
  const playlist = getPlaylistContext();
  const sections = [];

  if (plays.length) {
    const list = plays.map(p => `- ${p.song_name} — ${p.artist}`).join('\n');
    sections.push(`### 最近播放 (避免短时重复)\n${list}`);
  }

  if (feedback) sections.push(feedback);
  if (playlist) sections.push(playlist);

  return sections.length ? `## 记忆与口味信号\n${sections.join('\n\n')}` : '';
}

// ── 组装完整 fragments ─────────────────────────────────────
export async function buildContext({
  userInput = '',
  weatherData = null,
  calendarEvents = [],
  nowPlaying = null,
  queue = [],
  musicResults = [],
  trace = '',
} = {}) {
  const fragments = [
    getPersona(),
    getUserFlavor(),
    await getEnvContext(weatherData, calendarEvents),
    getMemoryContext(),
    getRuntimeContext({ userInput, nowPlaying, queue }),
    getToolContext(musicResults),
  ].filter(Boolean);

  if (trace) fragments.push(`## 执行轨迹\n${trace}`);

  const systemPrompt = fragments.join('\n\n---\n\n');
  const history = getRecentMessages(20);

  return { systemPrompt, history };
}

function getRuntimeContext({ userInput = '', nowPlaying = null, queue = [] } = {}) {
  const lines = ['## 当前运行状态'];
  if (userInput) lines.push(`- 当前输入: ${userInput}`);
  if (nowPlaying) {
    lines.push(`- 正在播放: ${formatTrack(nowPlaying)}${nowPlaying.mode ? ` (${nowPlaying.mode})` : ''}`);
  } else {
    lines.push('- 正在播放: 无');
  }
  if (queue?.length) {
    lines.push('- 当前队列:');
    queue.slice(0, 8).forEach((track, index) => {
      lines.push(`  ${index + 1}. ${formatTrack(track)}${track.mode ? ` (${track.mode})` : ''}`);
    });
  } else {
    lines.push('- 当前队列: 空');
  }
  return lines.join('\n');
}

function getToolContext(musicResults = []) {
  if (!musicResults?.length) return '';
  const lines = ['## 用户输入 / 工具结果', '### QQ 候选歌曲'];
  musicResults.slice(0, 12).forEach((track, index) => {
    const id = [track.provider, track.id, track.mid || track.mediaMid].filter(Boolean).join(':');
    lines.push(`${index + 1}. ${formatTrack(track)}${id ? ` [${id}]` : ''}`);
  });
  return lines.join('\n');
}

function getPlaylistContext() {
  const profile = getPlaylistProfile();
  if (!profile.trackCount) return '';
  const artists = profile.topArtists
    .slice(0, 10)
    .map(item => `${item.name}(${item.count})`)
    .join('、');
  const keywords = profile.topKeywords
    .slice(0, 8)
    .map(item => item.name)
    .join('、');
  return [
    `### QQ 歌单画像`,
    `- 可播放缓存: ${profile.trackCount} 首`,
    artists ? `- 常见歌手: ${artists}` : '',
    keywords ? `- 高频关键词: ${keywords}` : '',
  ].filter(Boolean).join('\n');
}

function getFeedbackSummary() {
  const rows = getRecentFeedback(120);
  if (!rows.length) return '';
  const counts = rows.reduce((acc, row) => {
    acc[row.action] = (acc[row.action] ?? 0) + 1;
    return acc;
  }, {});
  const rejected = rows
    .filter(row => ['skip', 'dislike', 'remove', 'replace', 'failed'].includes(row.action))
    .slice(0, 8)
    .map(row => `${row.song_name || '未知'} — ${row.artist || ''} (${row.action})`);
  const liked = rows
    .filter(row => ['like', 'complete'].includes(row.action))
    .slice(0, 8)
    .map(row => `${row.song_name || '未知'} — ${row.artist || ''} (${row.action})`);

  return [
    '### 最近反馈',
    `- 统计: ${Object.entries(counts).map(([key, value]) => `${key}=${value}`).join('、')}`,
    liked.length ? `- 正向: ${liked.join('；')}` : '',
    rejected.length ? `- 避免: ${rejected.join('；')}` : '',
  ].filter(Boolean).join('\n');
}

function formatTrack(track = {}) {
  return `《${track.name || track.song_name || '未知歌曲'}》 — ${track.artist || '未知歌手'}`;
}

function formatCalendarEvent(event = {}) {
  const title = event.title || event.summary || event.name || '未命名事件';
  const time = event.time || event.start || '';
  return time ? `${time} ${title}` : title;
}

function getZonedHour(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    hour12: false,
  }).formatToParts(date);
  return Number(parts.find(part => part.type === 'hour')?.value ?? date.getHours());
}

function getZonedWeekday(date, timeZone) {
  const short = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
  }).format(date);
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(short);
}
