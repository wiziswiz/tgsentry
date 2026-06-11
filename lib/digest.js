/**
 * digest.js — digest formatting (terminal + Telegram-safe HTML).
 * Telegram: BULLETS ONLY, NO TABLES; HTML-escape all chat-derived text.
 */
import { primarySignal, SIGNAL_LABELS } from './scoring.js';

export function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function hoursLabel(chat) {
  const h = chat.hours_since_inbound;
  if (h === null || h === undefined) return '';
  if (h < 1) return '<1h';
  if (h < 48) return `${Math.round(h)}h`;
  return `${Math.round(h / 24)}d`;
}

function lastInboundLine(chat) {
  const snip = [...(chat.snippets || [])].reverse().find((s) => !s.out);
  if (!snip) return null;
  const text = String(snip.text || '').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  const who = String(snip.sender || 'someone').split(' (@')[0];
  const t = text.length > 120 ? text.slice(0, 119) + '…' : text;
  return `${who}: ${t}`;
}

function scoreEmoji(score) {
  if (score >= 10) return '🔴';
  if (score >= 6) return '🟠';
  return '🟡';
}

/**
 * Telegram-safe digest (HTML parse mode, bullets only).
 * chats: ranked chats, each optionally with .draft string.
 */
export function formatTelegramDigest(chats, { generatedAt } = {}) {
  if (!chats || chats.length === 0) {
    return '✅ <b>tgsentry</b> — no chats need attention right now.';
  }
  const lines = [`👁 <b>tgsentry</b> — ${chats.length} chat${chats.length === 1 ? '' : 's'} need attention`];
  if (generatedAt) lines.push(`<i>${escapeHtml(generatedAt)}</i>`);
  lines.push('');
  for (const chat of chats) {
    const sig = primarySignal(chat);
    const label = SIGNAL_LABELS[sig] || sig || 'flagged';
    const core = chat.core_push ? ' ⭐' : '';
    lines.push(
      `${scoreEmoji(chat.score)} <b>${escapeHtml(chat.title)}</b>${core} — ${escapeHtml(label)} (${hoursLabel(chat)})`,
    );
    const last = lastInboundLine(chat);
    if (last) lines.push(`└ ${escapeHtml(last)}`);
    if (chat.draft) lines.push(`└ 💬 draft: "${escapeHtml(chat.draft)}"`);
    lines.push('');
  }
  return lines.join('\n').trimEnd();
}

/** Plain terminal digest. */
export function formatTerminalDigest(chats, { generatedAt } = {}) {
  if (!chats || chats.length === 0) {
    return '✅ no chats need attention right now.';
  }
  const lines = [`👁 tgsentry — ${chats.length} chat(s) need attention${generatedAt ? ` (${generatedAt})` : ''}`, ''];
  for (const chat of chats) {
    const sig = primarySignal(chat);
    const label = SIGNAL_LABELS[sig] || sig || 'flagged';
    const core = chat.core_push ? ' [core-push]' : '';
    const sigs = (chat.signals || []).join(',');
    lines.push(`${scoreEmoji(chat.score)} [${chat.score}] ${chat.title}${core} — ${label} (${hoursLabel(chat)})  signals: ${sigs}`);
    const last = lastInboundLine(chat);
    if (last) lines.push(`   └ ${last}`);
    if (chat.draft) lines.push(`   └ 💬 draft: "${chat.draft}"`);
    lines.push('');
  }
  return lines.join('\n').trimEnd();
}
