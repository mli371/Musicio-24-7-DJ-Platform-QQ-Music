/**
 * STATE.DB — 状态与记忆层
 * 持久化: messages, plays, plan, prefs
 * 跨重启保持上下文
 */

import Database from 'better-sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_PATH = path.join(__dirname, '..', 'state.db');

const db = new Database(DB_PATH);

// 初始化表结构
db.exec(`
  CREATE TABLE IF NOT EXISTS messages (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    role      TEXT    NOT NULL,          -- 'user' | 'assistant' | 'system'
    content   TEXT    NOT NULL,
    created_at INTEGER DEFAULT (strftime('%s','now'))
  );

  CREATE TABLE IF NOT EXISTS plays (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    song_id   TEXT    NOT NULL,
    song_name TEXT,
    artist    TEXT,
    reason    TEXT,                      -- AI/推荐策略的播放理由
    played_at INTEGER DEFAULT (strftime('%s','now'))
  );

  CREATE TABLE IF NOT EXISTS plan (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    date      TEXT    NOT NULL,          -- YYYY-MM-DD
    content   TEXT    NOT NULL,          -- AI/推荐策略生成的今日声音规划
    created_at INTEGER DEFAULT (strftime('%s','now'))
  );

  CREATE TABLE IF NOT EXISTS prefs (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS feedback (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    action     TEXT    NOT NULL,          -- complete | skip | like | dislike | remove | replace | failed
    song_id    TEXT,
    song_name  TEXT,
    artist     TEXT,
    mode       TEXT,
    meta       TEXT,
    created_at INTEGER DEFAULT (strftime('%s','now'))
  );
`);

// ── Messages ──────────────────────────────────────────────
export function addMessage(role, content) {
  db.prepare('INSERT INTO messages (role, content) VALUES (?, ?)').run(role, content);
}

/** 取最近 N 条对话，用于拼入 context */
export function getRecentMessages(limit = 20) {
  return db.prepare(
    'SELECT role, content FROM messages ORDER BY id DESC LIMIT ?'
  ).all(limit).reverse();
}

// ── Plays ─────────────────────────────────────────────────
export function recordPlay({ song_id, song_name, artist, reason }) {
  db.prepare(
    'INSERT INTO plays (song_id, song_name, artist, reason) VALUES (?, ?, ?, ?)'
  ).run(song_id, song_name, artist, reason ?? null);
}

/** 取最近播放的歌曲列表，注入 context 避免重复 */
export function getRecentPlays(limit = 30) {
  return db.prepare(
    'SELECT song_id, song_name, artist, reason, played_at FROM plays ORDER BY id DESC LIMIT ?'
  ).all(limit);
}

// ── Feedback ──────────────────────────────────────────────
export function recordFeedback({ action, track = {}, mode = null, meta = null }) {
  db.prepare(
    'INSERT INTO feedback (action, song_id, song_name, artist, mode, meta) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(
    action,
    track?.id != null ? String(track.id) : null,
    track?.name ?? null,
    track?.artist ?? null,
    mode,
    meta ? JSON.stringify(meta) : null
  );
}

export function getRecentFeedback(limit = 200) {
  return db.prepare(
    'SELECT action, song_id, song_name, artist, mode, meta, created_at FROM feedback ORDER BY id DESC LIMIT ?'
  ).all(limit);
}

export function getFeedbackStats(limit = 300) {
  const rows = getRecentFeedback(limit);
  const byId = new Map();
  const bySignature = new Map();

  for (const row of rows) {
    const meta = parseFeedbackMeta(row.meta);
    if (row.action === 'failed' && meta?.penalize === false) continue;

    const payload = {
      complete: 0,
      skip: 0,
      like: 0,
      dislike: 0,
      remove: 0,
      replace: 0,
      failed: 0,
    };
    const apply = target => {
      const stats = target.get(row.song_id || signatureFromRow(row)) ?? { ...payload };
      if (row.action in stats) stats[row.action] += 1;
      target.set(row.song_id || signatureFromRow(row), stats);
    };

    if (row.song_id) apply(byId);

    const signature = signatureFromRow(row);
    if (signature) {
      const stats = bySignature.get(signature) ?? { ...payload };
      if (row.action in stats) stats[row.action] += 1;
      bySignature.set(signature, stats);
    }
  }

  return { byId, bySignature };
}

function parseFeedbackMeta(value) {
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function signatureFromRow(row) {
  const name = String(row.song_name ?? '').replace(/\s+/g, '').toLowerCase();
  const artist = String(row.artist ?? '').replace(/\s+/g, '').toLowerCase();
  return name || artist ? `${name}|${artist}` : '';
}

// ── Plan ──────────────────────────────────────────────────
export function savePlan(date, content) {
  db.prepare(
    'INSERT OR REPLACE INTO plan (date, content) VALUES (?, ?)'
  ).run(date, content);
}

export function getPlan(date) {
  return db.prepare('SELECT content FROM plan WHERE date = ?').get(date);
}

// ── Prefs ─────────────────────────────────────────────────
export function setPref(key, value) {
  db.prepare('INSERT OR REPLACE INTO prefs (key, value) VALUES (?, ?)').run(key, JSON.stringify(value));
}

export function getPref(key, defaultValue = null) {
  const row = db.prepare('SELECT value FROM prefs WHERE key = ?').get(key);
  return row ? JSON.parse(row.value) : defaultValue;
}

export default db;
