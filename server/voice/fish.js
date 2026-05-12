import { synthesize, ttsUrl } from '../tts.js';
import { updateEnv } from '../env.js';
import { createFishError } from './fish-error.js';

const DEFAULT_API_BASE = 'https://api.fish.audio';
const DEFAULT_TTS_MODEL = 's2-pro';

export function getFishVoiceStatus() {
  const apiKey = getFishApiKey();
  const referenceId = getFishModelId();
  return {
    provider: 'fish',
    ok: Boolean(apiKey),
    configured: Boolean(apiKey && referenceId),
    model: getFishTtsModel(),
    referenceId: referenceId || null,
    message: apiKey
      ? referenceId
        ? 'Fish Audio is configured.'
        : 'Fish Audio API key is present; choose a voice model.'
      : 'Fish Audio API key is not configured.',
  };
}

export async function searchFishVoices(options = {}) {
  assertFishApiKey();
  const params = new URLSearchParams();
  params.set('page_size', clampInt(options.pageSize, 1, 30, 12));
  params.set('page_number', clampInt(options.pageNumber, 1, 1000, 1));
  params.set('sort_by', options.sortBy || 'task_count');

  if (options.query) params.set('title', options.query);
  if (options.language) params.append('language', options.language);
  if (options.self != null) params.set('self', options.self ? 'true' : 'false');

  const json = await fishRequest(`/model?${params.toString()}`);
  return {
    total: Number(json.total ?? 0),
    hasMore: Boolean(json.has_more),
    items: (json.items ?? []).map(normalizeVoiceModel),
  };
}

export async function previewFishVoice(referenceId, text) {
  assertFishApiKey();
  if (!referenceId) throw new Error('referenceId required');

  const filePath = await synthesize(text || '这里是 Musicio，今晚我们慢慢听。', {
    referenceId,
  });
  if (!filePath) throw new Error('Fish TTS did not return audio');

  return ttsUrl(filePath);
}

export async function getFishBillingStatus() {
  assertFishApiKey();

  const [credit, pkg] = await Promise.allSettled([
    fishRequest('/wallet/self/api-credit?check_free_credit=true'),
    fishRequest('/wallet/self/package'),
  ]);

  return {
    credit: credit.status === 'fulfilled' ? normalizeCredit(credit.value) : null,
    package: pkg.status === 'fulfilled' ? normalizePackage(pkg.value) : null,
    creditError: credit.status === 'rejected' ? credit.reason.message : null,
    packageError: pkg.status === 'rejected' ? pkg.reason.message : null,
  };
}

export function saveFishApiKey(apiKey) {
  const value = String(apiKey ?? '').trim();
  if (!value) throw new Error('apiKey required');
  updateEnv({ FISH_API_KEY: value });
  return getFishVoiceStatus();
}

export function saveFishVoice(referenceId, options = {}) {
  const value = String(referenceId ?? '').trim();
  if (!value) throw new Error('referenceId required');

  updateEnv({
    FISH_TTS_MODEL: options.ttsModel || getFishTtsModel(),
    FISH_MODEL_ID: value,
  });

  return getFishVoiceStatus();
}

async function fishRequest(pathname) {
  const res = await fetch(`${getFishApiBase()}${pathname}`, {
    headers: {
      Authorization: `Bearer ${getFishApiKey()}`,
      'user-agent': 'Musicio/0.1',
    },
    signal: AbortSignal.timeout(15_000),
  });

  if (!res.ok) {
    const body = await res.text();
    throw createFishError(res.status, body);
  }

  return res.json();
}

function normalizeCredit(data) {
  return {
    credit: data.credit ?? '0',
    hasFreeCredit: Boolean(data.has_free_credit),
    hasPhone: Boolean(data.has_phone_sha256),
    updatedAt: data.updated_at ?? null,
  };
}

function normalizePackage(data) {
  return {
    type: data.type ?? '',
    total: data.total ?? 0,
    balance: data.balance ?? 0,
    extraBalance: data.extra_balance ?? 0,
    finishedAt: data.finished_at ?? null,
  };
}

function normalizeVoiceModel(model) {
  return {
    id: model._id,
    title: model.title || 'Untitled voice',
    description: model.description || '',
    type: model.type || '',
    state: model.state || '',
    visibility: model.visibility || '',
    tags: model.tags ?? [],
    languages: model.languages ?? [],
    likeCount: model.like_count ?? 0,
    markCount: model.mark_count ?? 0,
    sharedCount: model.shared_count ?? 0,
    taskCount: model.task_count ?? 0,
    coverImage: model.cover_image || '',
    samples: model.samples ?? [],
    defaultText: model.default_text || '',
    author: model.author?.nickname || '',
  };
}

function assertFishApiKey() {
  if (!getFishApiKey()) throw new Error('FISH_API_KEY is required');
}

function getFishApiBase() {
  return process.env.FISH_API_BASE || DEFAULT_API_BASE;
}

function getFishApiKey() {
  return process.env.FISH_API_KEY || '';
}

function getFishTtsModel() {
  return process.env.FISH_TTS_MODEL || DEFAULT_TTS_MODEL;
}

function getFishModelId() {
  return process.env.FISH_MODEL_ID || '';
}

function clampInt(value, min, max, fallback) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return String(fallback);
  return String(Math.min(max, Math.max(min, parsed)));
}
