#!/usr/bin/env node
/**
 * tgsentry — Telegram folder attention monitor (draft-only v1).
 *
 * READ-ONLY against Telegram. Never sends messages anywhere; digest text is
 * printed to stdout for the main agent/cron to deliver.
 */
import { Command } from 'commander';
import fs from 'node:fs';
import path from 'node:path';

import {
  CONFIG_DIR, CONFIG_PATH, loadConfig, saveConfig, applyConfigSet, ensureDirs, initConfig,
} from './lib/config.js';
import { rankChats } from './lib/scoring.js';
import {
  openDb, shouldFlag, recordFlag, recordRun, listFlags, dismissFlag, runStats,
} from './lib/state.js';
import { runScan } from './lib/scanner-bridge.js';
import { generateDraft } from './lib/drafts.js';
import { fetchProjects, matchProject } from './lib/crm.js';
import { formatTelegramDigest, formatTerminalDigest } from './lib/digest.js';

const LATEST_PATH = path.join(CONFIG_DIR, 'latest.json');

const program = new Command();
program
  .name('tgsentry')
  .description('Telegram folder attention monitor — flags chats waiting on you (read-only, draft-only)')
  .version('1.0.0');

function requireConfigured(cfg) {
  const problems = [];
  if (!Array.isArray(cfg.folders) || cfg.folders.length === 0) problems.push('folders');
  if (!Array.isArray(cfg.mention_patterns) || cfg.mention_patterns.length === 0) problems.push('mention_patterns');
  if (problems.length > 0) {
    throw new Error(
      `config missing: ${problems.join(', ')} — run \`tgsentry init\` then edit ${CONFIG_PATH}`,
    );
  }
}

async function doScan({ json = false, dryRun = false }) {
  const cfg = loadConfig();
  requireConfigured(cfg);
  const started = Date.now();
  const raw = await runScan(cfg);

  const ranked = rankChats(raw.chats || [], cfg.core_push, cfg.digestCap);

  // Dedup against state (skipped entirely in dry-run; dry-run shows everything)
  let fresh = ranked;
  let db = null;
  if (!dryRun) {
    db = openDb();
    fresh = ranked.filter((c) => shouldFlag(db, c.chat_id, c.top_msg_id));
  }

  // CRM enrichment — optional: only when supabase_creds is configured
  // (one fetch per run, fail-soft)
  const projects = cfg.supabase_creds
    ? await fetchProjects({ credsPath: cfg.supabase_creds })
    : [];

  // Drafts (fail-soft per chat)
  for (const chat of fresh) {
    const crm = matchProject(chat.title, projects);
    if (crm) chat.crm = { name: crm.name, outreach_status: crm.outreach_status, priority: crm.priority };
    chat.draft = await generateDraft(chat, crm, { userName: cfg.user_name, voice: cfg.draft_voice });
  }

  const result = {
    generated_at: raw.generated_at,
    duration_ms: Date.now() - started,
    chats_scanned: raw.chats_scanned,
    folders: raw.folders,
    flagged: fresh.length,
    suppressed: ranked.length - fresh.length,
    chats: fresh,
    dry_run: dryRun,
  };

  if (!dryRun) {
    for (const chat of fresh) recordFlag(db, chat);
    recordRun(db, {
      chatsScanned: raw.chats_scanned,
      flagged: fresh.length,
      durationMs: result.duration_ms,
    });
    ensureDirs();
    fs.writeFileSync(LATEST_PATH, JSON.stringify(result, null, 2), { mode: 0o600 });
  }

  if (json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(formatTerminalDigest(fresh, { generatedAt: raw.generated_at }));
    if (!dryRun && result.suppressed > 0) {
      console.log(`\n(${result.suppressed} chat(s) suppressed — already flagged, no new messages)`);
    }
    if (dryRun) console.log('\n(dry-run: no state written)');
  }
}

program
  .command('init')
  .description('scaffold ~/.tgsentry/config.json from a documented example (never overwrites)')
  .action(() => {
    const { created, path: p } = initConfig();
    if (!created) {
      console.log(`config already exists at ${p} — not overwriting.`);
      return;
    }
    console.log(`wrote example config to ${p} (mode 0600)\n`);
    console.log('next steps:');
    console.log('  1. get api_id/api_hash from https://my.telegram.org → API development tools');
    console.log('  2. run `python3 session_setup.py` to create your read-only Telethon session');
    console.log(`  3. edit ${p}:`);
    console.log('     - mention_patterns: how people address YOU (e.g. ["@yourhandle","YourName"])');
    console.log('     - folders: your Telegram folder names + topN chats to scan');
    console.log('     - core_push: chat-title keywords that get priority weighting (optional)');
    console.log('  4. test with `tgsentry scan --dry-run`');
  });

program
  .command('scan')
  .description('full pipeline: scanner → score → dedup → digest')
  .option('--json', 'structured JSON output')
  .option('--dry-run', 'skip state writes (also skips dedup suppression)')
  .action(async (opts) => {
    try {
      await doScan({ json: !!opts.json, dryRun: !!opts.dryRun });
    } catch (e) {
      console.error(`tgsentry scan failed: ${e.message}`);
      process.exit(1);
    }
  });

program
  .command('digest')
  .description('format latest scan results')
  .option('--telegram', 'Telegram-safe HTML output')
  .action((opts) => {
    let latest;
    try {
      latest = JSON.parse(fs.readFileSync(LATEST_PATH, 'utf8'));
    } catch {
      console.error('no scan results yet — run `tgsentry scan` first');
      process.exit(1);
    }
    const out = opts.telegram
      ? formatTelegramDigest(latest.chats, { generatedAt: latest.generated_at })
      : formatTerminalDigest(latest.chats, { generatedAt: latest.generated_at });
    console.log(out);
  });

program
  .command('list')
  .description('currently flagged chats from state')
  .option('--json', 'JSON output')
  .action((opts) => {
    const db = openDb();
    const rows = listFlags(db);
    if (opts.json) {
      console.log(JSON.stringify(rows, null, 2));
      return;
    }
    if (rows.length === 0) {
      console.log('no active flags');
      return;
    }
    for (const r of rows) {
      console.log(`[${r.score}] ${r.title} — ${r.signal} (flagged ${r.last_flagged_at}, msg ${r.last_flagged_msg_id})`);
    }
  });

program
  .command('dismiss <chatSubstr>')
  .description('dismiss flag(s) matching title substring (re-flags only on new msg)')
  .action((chatSubstr) => {
    const db = openDb();
    const n = dismissFlag(db, chatSubstr);
    console.log(n > 0 ? `dismissed ${n} flag(s) matching "${chatSubstr}"` : `no active flags match "${chatSubstr}"`);
  });

program
  .command('config')
  .description('view or update config')
  .option('--set <keyEqValue>', 'set a config key, e.g. --set stalenessHours=8')
  .action((opts) => {
    let cfg = loadConfig();
    if (opts.set) {
      try {
        cfg = applyConfigSet(cfg, opts.set);
        saveConfig(cfg);
        console.log(`updated: ${opts.set}`);
      } catch (e) {
        console.error(e.message);
        process.exit(1);
      }
      return;
    }
    console.log(JSON.stringify(cfg, null, 2));
  });

program
  .command('stats')
  .description('run history')
  .option('--json', 'JSON output')
  .action((opts) => {
    const db = openDb();
    const rows = runStats(db);
    if (opts.json) {
      console.log(JSON.stringify(rows, null, 2));
      return;
    }
    if (rows.length === 0) {
      console.log('no runs recorded yet');
      return;
    }
    for (const r of rows) {
      console.log(`${r.ts}  scanned=${r.chats_scanned}  flagged=${r.flagged}  ${r.duration_ms}ms`);
    }
  });

program.parseAsync(process.argv);
