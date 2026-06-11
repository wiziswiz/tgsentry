/**
 * state.js — SQLite state at ~/.tgsentry/state.db (dir 0700, file 0600).
 * Dedup rule: a chat re-flags only if a NEWER message arrived since last flag.
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { CONFIG_DIR, ensureDirs } from './config.js';

export const DB_PATH = path.join(CONFIG_DIR, 'state.db');

export function openDb(dbPath = DB_PATH) {
  ensureDirs(path.dirname(dbPath));
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS flags (
      chat_id INTEGER PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '',
      last_flagged_msg_id INTEGER NOT NULL,
      last_flagged_at TEXT NOT NULL,
      signal TEXT NOT NULL,
      score INTEGER NOT NULL DEFAULT 0,
      dismissed INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts TEXT NOT NULL,
      chats_scanned INTEGER NOT NULL,
      flagged INTEGER NOT NULL,
      duration_ms INTEGER NOT NULL
    );
  `);
  try {
    fs.chmodSync(dbPath, 0o600);
  } catch { /* best effort */ }
  return db;
}

/**
 * Should this chat be flagged given prior state?
 * Suppressed when we already flagged it for the same (or newer) top message,
 * including dismissed flags — dismissal holds until a NEW message arrives.
 */
export function shouldFlag(db, chatId, topMsgId) {
  const row = db
    .prepare('SELECT last_flagged_msg_id FROM flags WHERE chat_id = ?')
    .get(chatId);
  if (!row) return true;
  return topMsgId > row.last_flagged_msg_id;
}

export function recordFlag(db, chat) {
  db.prepare(`
    INSERT INTO flags (chat_id, title, last_flagged_msg_id, last_flagged_at, signal, score, dismissed)
    VALUES (?, ?, ?, ?, ?, ?, 0)
    ON CONFLICT(chat_id) DO UPDATE SET
      title = excluded.title,
      last_flagged_msg_id = excluded.last_flagged_msg_id,
      last_flagged_at = excluded.last_flagged_at,
      signal = excluded.signal,
      score = excluded.score,
      dismissed = 0
  `).run(
    chat.chat_id,
    chat.title || '',
    chat.top_msg_id || 0,
    new Date().toISOString(),
    (chat.signals || []).join(','),
    chat.score || 0,
  );
}

export function listFlags(db, { includeDismissed = false } = {}) {
  const sql = includeDismissed
    ? 'SELECT * FROM flags ORDER BY last_flagged_at DESC'
    : 'SELECT * FROM flags WHERE dismissed = 0 ORDER BY score DESC, last_flagged_at DESC';
  return db.prepare(sql).all();
}

/** Dismiss flags whose title contains substr (case-insensitive). Returns count. */
export function dismissFlag(db, substr) {
  const rows = db
    .prepare('SELECT chat_id, title FROM flags WHERE dismissed = 0')
    .all();
  const needle = String(substr).toLowerCase();
  let n = 0;
  const upd = db.prepare('UPDATE flags SET dismissed = 1 WHERE chat_id = ?');
  for (const r of rows) {
    if (String(r.title).toLowerCase().includes(needle)) {
      upd.run(r.chat_id);
      n++;
    }
  }
  return n;
}

export function recordRun(db, { chatsScanned, flagged, durationMs }) {
  db.prepare('INSERT INTO runs (ts, chats_scanned, flagged, duration_ms) VALUES (?, ?, ?, ?)')
    .run(new Date().toISOString(), chatsScanned, flagged, durationMs);
}

export function runStats(db, limit = 20) {
  return db
    .prepare('SELECT * FROM runs ORDER BY id DESC LIMIT ?')
    .all(limit);
}
