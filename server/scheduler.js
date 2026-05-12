/**
 * SCHEDULER.JS — 电台节律调度
 *
 * 自动任务默认关闭，由 SCHEDULER_ENABLED=true 开启。
 * 手动触发接口可用于本机 debug：
 *   plan    -> 生成今日声音规划，不切歌
 *   morning -> 早安开台，走推荐算法并播放
 *   hourly  -> 时段过渡，走推荐算法并播放
 */

import cron from 'node-cron';

import { askAI } from './ai/index.js';
import { broadcast } from './events.js';
import { savePlan, addMessage } from './state.js';
import { synthesize, ttsUrl } from './tts.js';
import { ingestDecision, getNowPlaying, getQueue } from './player.js';
import { recommendDecision } from './recommender.js';

const TIMEZONE = process.env.SCHEDULER_TIMEZONE || 'America/Los_Angeles';
const JOBS = [
  { id: 'plan', cron: '0 7 * * *', label: '今日声音规划' },
  { id: 'morning', cron: '0 9 * * *', label: '早安开台' },
  { id: 'hourly', cron: '0 */3 * * *', label: '时段过渡' },
];

let schedulerStarted = false;
let scheduledTasks = [];

export function getSchedulerStatus() {
  return {
    enabled: process.env.SCHEDULER_ENABLED === 'true',
    started: schedulerStarted,
    timezone: TIMEZONE,
    jobs: JOBS,
    nowPlaying: summarizeTrack(getNowPlaying()),
    queue: getQueue().map(summarizeTrack),
  };
}

export function startScheduler() {
  if (schedulerStarted) return getSchedulerStatus();
  schedulerStarted = true;

  scheduledTasks = [
    cron.schedule(JOBS[0].cron, () => safeRun('plan'), { timezone: TIMEZONE }),
    cron.schedule(JOBS[1].cron, () => safeRun('morning'), { timezone: TIMEZONE }),
    cron.schedule(JOBS[2].cron, () => {
      const hour = getZonedHour();
      if (hour < 7 || hour >= 23) return;
      return safeRun('hourly');
    }, { timezone: TIMEZONE }),
  ];

  console.log(`[scheduler] 已启动 (${TIMEZONE})`);
  return getSchedulerStatus();
}

export function stopScheduler() {
  for (const task of scheduledTasks) task.stop();
  scheduledTasks = [];
  schedulerStarted = false;
  return getSchedulerStatus();
}

export async function triggerScheduler(type = 'hourly', opts = {}) {
  const normalized = normalizeTriggerType(type);
  if (normalized === 'plan') return createDailyPlan(opts);
  if (normalized === 'morning') return dispatchRecommended('morning', buildMorningInput(), opts);
  if (normalized === 'hourly') return dispatchRecommended(`hourly-${getZonedHour()}`, buildHourlyInput(), opts);
  throw new Error(`Unsupported scheduler trigger "${type}". Supported: plan, morning, hourly.`);
}

/** 兼容旧调用：传入任意 prompt 时仍可手动调度一段 AI 决策。 */
export async function triggerNow(prompt = 'hourly', trace = 'manual') {
  if (/^(plan|daily-plan|morning|hourly)$/i.test(prompt)) {
    return triggerScheduler(prompt, { trace });
  }

  const decision = await askAI(prompt, {
    trace,
    nowPlaying: getNowPlaying(),
    queue: getQueue(),
  });
  const playback = await dispatch(decision, trace);
  return { ok: true, type: 'manual-ai', decision, playback };
}

async function safeRun(type) {
  try {
    return await triggerScheduler(type, { trace: `scheduler:${type}` });
  } catch (e) {
    console.error(`[scheduler] ${type} failed:`, e.message);
    return null;
  }
}

async function createDailyPlan(opts = {}) {
  const prompt = [
    '请为今天制定一个私人电台声音规划。',
    '按上午、下午、晚上三段写，每段说明适合的情绪、曲风和听歌方向。',
    '只写 say 字段，play 必须为空数组。',
  ].join('\n');

  const decision = await askAI(prompt, {
    trace: opts.trace || 'scheduler:plan',
    nowPlaying: getNowPlaying(),
    queue: getQueue(),
  });
  const content = decision.say || fallbackPlan();
  const date = getZonedDateKey();

  savePlan(date, content);
  broadcast({ event: 'plan', date, content });
  addMessage('assistant', `[plan] ${content}`);

  return {
    ok: true,
    type: 'plan',
    date,
    plan: content,
    status: getSchedulerStatus(),
  };
}

async function dispatchRecommended(trigger, input, opts = {}) {
  const decision = await recommendDecision({
    input,
    limit: Number(opts.limit ?? 7),
    reason: `scheduler:${trigger}`,
  });
  const playback = await dispatch(decision, trigger);

  return {
    ok: true,
    type: trigger,
    input,
    decision,
    nowPlaying: playback.nowPlaying,
    queue: playback.queue,
    status: getSchedulerStatus(),
  };
}

/** 调度触发: TTS 合成 -> player 主管道 */
async function dispatch(decision, trigger) {
  let sayTtsUrl = null;
  if (decision.say) {
    try {
      const filePath = await synthesize(decision.say);
      if (filePath) sayTtsUrl = ttsUrl(filePath);
    } catch (e) {
      console.error('[scheduler] TTS error:', e.message);
    }
  }

  const playback = await ingestDecision(decision, { trigger, ttsUrl: sayTtsUrl });
  addMessage('assistant', `[${trigger}] ${decision.say ?? ''}`);
  return playback;
}

function normalizeTriggerType(type) {
  const value = String(type || '').toLowerCase();
  if (value === 'daily-plan') return 'plan';
  if (['plan', 'morning', 'hourly'].includes(value)) return value;
  return value;
}

function buildMorningInput() {
  return '早安开台，从我的歌单口味和今天状态里挑一组适合上午开始的歌。';
}

function buildHourlyInput() {
  const hour = getZonedHour();
  if (hour >= 21 || hour < 7) return '夜晚慢听，留一点安静，别太用力。';
  if (hour >= 9 && hour < 18) return '专注工作，来点不打扰的歌。';
  if (hour >= 18 && hour < 21) return '傍晚过渡，放松一点但不要太吵。';
  return '随便来首歌，保持电台往前走。';
}

function fallbackPlan() {
  return '上午保持清爽和专注，下午留一点轻快，晚上把声音放慢，回到更安静的歌。';
}

function getZonedHour() {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TIMEZONE,
    hour: 'numeric',
    hour12: false,
  }).formatToParts(new Date());
  return Number(parts.find(part => part.type === 'hour')?.value ?? new Date().getHours());
}

function getZonedDateKey() {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function summarizeTrack(track) {
  if (!track) return null;
  return {
    provider: track.provider,
    id: track.id,
    name: track.name,
    artist: track.artist,
    mode: track.mode,
    reason: track.reason,
    startedAt: track.startedAt,
  };
}
