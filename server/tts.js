/**
 * TTS.JS — 声音管道
 * Fish Audio TTS → cache/tts/<hash>.mp3
 * 已缓存则直接返回，避免重复合成
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { createFishError } from './voice/fish-error.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CACHE_DIR = path.join(__dirname, '..', 'cache', 'tts');
fs.mkdirSync(CACHE_DIR, { recursive: true });

const DEFAULT_FISH_API_BASE = 'https://api.fish.audio';
const DEFAULT_FISH_TTS_MODEL = 's2-pro';

/**
 * 合成 TTS，返回本地 mp3 路径（相对 /tts/<hash>.mp3）
 * @param {string} text
 * @returns {Promise<string>} 文件路径 (绝对)
 */
export async function synthesize(text, opts = {}) {
  if (!text?.trim()) throw new Error('TTS: empty text');

  const apiBase = process.env.FISH_API_BASE || DEFAULT_FISH_API_BASE;
  const apiKey = process.env.FISH_API_KEY || '';
  const ttsModel = opts.ttsModel || process.env.FISH_TTS_MODEL || DEFAULT_FISH_TTS_MODEL;
  const referenceId = opts.referenceId || process.env.FISH_MODEL_ID || '';

  // 用 hash 做缓存 key
  const hash = crypto.createHash('sha256').update(`${ttsModel}:${referenceId}:${text}`).digest('hex').slice(0, 16);
  const filePath = path.join(CACHE_DIR, `${hash}.mp3`);

  if (fs.existsSync(filePath)) {
    console.log(`[tts] cache hit: ${hash}.mp3`);
    return filePath;
  }

  if (!apiKey) {
    console.warn('[tts] FISH_API_KEY not set, skipping TTS synthesis');
    return null;
  }

  if (!referenceId) {
    console.warn('[tts] FISH_MODEL_ID not set, skipping TTS synthesis');
    return null;
  }

  console.log(`[tts] synthesizing "${text.slice(0, 40)}..."`);

  const res = await fetch(`${apiBase}/v1/tts`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type':  'application/json',
      'model': ttsModel,
    },
    body: JSON.stringify({
      text,
      reference_id: referenceId,
      format: 'mp3',
      mp3_bitrate: 128,
      normalize: true,
    }),
    signal: AbortSignal.timeout(30000),
  });

  if (!res.ok) {
    const err = await res.text();
    throw createFishError(res.status, err);
  }

  const buffer = await res.arrayBuffer();
  fs.writeFileSync(filePath, Buffer.from(buffer));
  console.log(`[tts] saved: ${hash}.mp3 (${buffer.byteLength} bytes)`);

  return filePath;
}

/**
 * 返回缓存文件的 URL 路径 (供前端请求)
 */
export function ttsUrl(absPath) {
  const filename = path.basename(absPath);
  return `/tts/${filename}`;
}
