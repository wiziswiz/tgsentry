/**
 * config.js — tgsentry config at ~/.tgsentry/config.json (dir 0700, file 0600).
 *
 * ALL personal/user-specific values live in the config file, never in source:
 * identity (mention_patterns), folders, core_push list, credential paths.
 * `tgsentry init` scaffolds a documented example config.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const CONFIG_DIR = process.env.TGSENTRY_HOME || path.join(os.homedir(), '.tgsentry');
export const CONFIG_PATH = path.join(CONFIG_DIR, 'config.json');

/** Expand a leading ~ to the user's home directory. */
export function expandPath(p) {
  if (!p) return p;
  if (p === '~') return os.homedir();
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return p;
}

/**
 * Generic defaults — intentionally contain NO personal values.
 * A user must configure mention_patterns + folders before scanning.
 * `supabase_creds` is optional and absent by default (CRM enrichment skipped).
 */
export const DEFAULT_CONFIG = {
  mention_patterns: [],
  folders: [],
  stalenessHours: 12,
  dmWaitingHours: 4,
  messagesPerChat: 30,
  digestCap: 8,
  core_push: [],
  user_name: 'me',
  draft_voice: 'casual, direct, no corporate speak, 1-3 short sentences',
  session_path: '~/.tgsentry/telegram.session',
  telegram_api_creds: '~/.tgsentry/telegram-api.json',
};

/** Keys allowed in config (DEFAULT_CONFIG keys + optional ones). */
export const ALLOWED_KEYS = new Set([...Object.keys(DEFAULT_CONFIG), 'supabase_creds']);

/** Example config written by `tgsentry init` (placeholders, no real values). */
export const EXAMPLE_CONFIG = {
  mention_patterns: ['@your_username', 'YourFirstName'],
  folders: [
    { name: 'Work', topN: 20 },
  ],
  stalenessHours: 12,
  dmWaitingHours: 4,
  messagesPerChat: 30,
  digestCap: 8,
  core_push: ['Important Partner Co', 'Another Key Account'],
  user_name: 'me',
  draft_voice: 'casual, direct, no corporate speak, 1-3 short sentences',
  session_path: '~/.tgsentry/telegram.session',
  telegram_api_creds: '~/.tgsentry/telegram-api.json',
};

export function ensureDirs(baseDir = CONFIG_DIR) {
  fs.mkdirSync(baseDir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(baseDir, 0o700);
  } catch { /* best effort */ }
}

export function loadConfig(configPath = CONFIG_PATH) {
  try {
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    return { ...DEFAULT_CONFIG, ...raw };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export function saveConfig(cfg, configPath = CONFIG_PATH) {
  ensureDirs(path.dirname(configPath));
  fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });
  try {
    fs.chmodSync(configPath, 0o600);
  } catch { /* best effort */ }
}

/**
 * Scaffold a config file from EXAMPLE_CONFIG. Never overwrites an existing
 * config. Returns { created: boolean, path: string }.
 */
export function initConfig(configPath = CONFIG_PATH) {
  if (fs.existsSync(configPath)) {
    return { created: false, path: configPath };
  }
  saveConfig({ ...EXAMPLE_CONFIG }, configPath);
  return { created: true, path: configPath };
}

/**
 * Apply a `key=value` set expression to a config object (returns new object).
 * Supports numbers, booleans, and JSON arrays/objects for list keys.
 */
export function applyConfigSet(cfg, expr) {
  const eq = expr.indexOf('=');
  if (eq < 1) throw new Error(`invalid --set expression: ${expr}`);
  const key = expr.slice(0, eq).trim();
  const rawVal = expr.slice(eq + 1).trim();
  const next = structuredClone(cfg);
  let val;
  if (rawVal === 'true') val = true;
  else if (rawVal === 'false') val = false;
  else if (/^-?\d+(\.\d+)?$/.test(rawVal)) val = Number(rawVal);
  else if (rawVal.startsWith('[') || rawVal.startsWith('{')) val = JSON.parse(rawVal);
  else val = rawVal;
  if (!ALLOWED_KEYS.has(key)) throw new Error(`unknown config key: ${key}`);
  next[key] = val;
  return next;
}

/** Build the --folders spec string for scanner.py from config. */
export function folderSpec(cfg) {
  return cfg.folders.map((f) => `${f.name}:${f.topN}`).join(',');
}
