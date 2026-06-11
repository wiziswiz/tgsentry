/**
 * scanner-bridge.js — execFile bridge to scanner.py.
 * ARG ARRAYS only (no shell strings) — chat titles, folder names, and any
 * user input can never reach a shell.
 */
import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expandPath } from './config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const SCANNER_PATH = path.join(__dirname, '..', 'scanner.py');

const SCAN_TIMEOUT_MS = 180000;

/**
 * Build the scanner argv (exported for injection-safety tests).
 */
export function buildScanArgs(cfg) {
  const spec = cfg.folders.map((f) => `${f.name}:${f.topN}`).join(',');
  return [
    SCANNER_PATH,
    'scan',
    '--folders', spec,
    '--session', expandPath(cfg.session_path),
    '--creds', expandPath(cfg.telegram_api_creds),
    '--mention-patterns', JSON.stringify(cfg.mention_patterns ?? []),
    '--messages', String(cfg.messagesPerChat ?? 30),
    '--staleness-hours', String(cfg.stalenessHours ?? 12),
    '--dm-waiting-hours', String(cfg.dmWaitingHours ?? 4),
  ];
}

/**
 * Run a live scan. Resolves the parsed JSON payload from scanner.py.
 */
export function runScan(cfg, { python = 'python3' } = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      python,
      buildScanArgs(cfg),
      { timeout: SCAN_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 },
      (err, stdout, stderr) => {
        // scanner exits non-zero on auth/folder errors but still prints JSON
        let parsed = null;
        try {
          parsed = JSON.parse(stdout);
        } catch { /* fallthrough */ }
        if (parsed && parsed.error) {
          return reject(new Error(`scanner error: ${parsed.error}${parsed.missing ? ` (${parsed.missing.join(', ')})` : ''}`));
        }
        if (err) {
          return reject(new Error(`scanner failed: ${err.message}\n${String(stderr).slice(0, 500)}`));
        }
        if (!parsed) {
          return reject(new Error(`scanner produced invalid JSON: ${String(stdout).slice(0, 200)}`));
        }
        resolve(parsed);
      },
    );
  });
}
