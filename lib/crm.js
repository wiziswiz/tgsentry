/**
 * crm.js — read-only Supabase move_projects lookup for draft context.
 * OPTIONAL: enabled only when `supabase_creds` is set in config. Absent key
 * → enrichment silently skipped. Fail-soft: any error → null/empty
 * (drafts ship without CRM context).
 */
import fs from 'node:fs';
import { expandPath } from './config.js';

const TIMEOUT_MS = 8000;

export function loadCreds(credsPath) {
  if (!credsPath) return null;
  try {
    const c = JSON.parse(fs.readFileSync(expandPath(credsPath), 'utf8'));
    if (!c.projectUrl || !c.serviceRoleKey) return null;
    return c;
  } catch {
    return null;
  }
}

/**
 * Fetch all (non-deleted) projects once per run.
 * Returns [] when supabase_creds is unset (enrichment disabled) or on failure.
 */
export async function fetchProjects({ fetchImpl = fetch, credsPath = null } = {}) {
  const creds = loadCreds(credsPath);
  if (!creds) return [];
  const url = creds.projectUrl.replace(/\/$/, '')
    + '/rest/v1/move_projects?select=name,outreach_status,priority&is_deleted=eq.false&limit=1000';
  try {
    const res = await fetchImpl(url, {
      headers: {
        apikey: creds.serviceRoleKey,
        Authorization: `Bearer ${creds.serviceRoleKey}`,
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return [];
    const rows = await res.json();
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Fuzzy-match a chat title to a project. Longest matching project name wins
 * (so "Initech Finance" beats "Initech"). Returns project row or null.
 */
export function matchProject(title, projects) {
  const t = norm(title);
  if (!t) return null;
  let best = null;
  for (const p of projects || []) {
    const n = norm(p.name);
    if (!n || n.length < 3) continue;
    if (t.includes(n)) {
      if (!best || n.length > norm(best.name).length) best = p;
    }
  }
  return best;
}
