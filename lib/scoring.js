/**
 * scoring.js — pure scoring + core-push matching for tgsentry.
 */

export const SIGNAL_WEIGHTS = {
  unanswered_mention: 5,
  ball_with_wiz: 4,
  dm_waiting: 3,
  unanswered_question: 3,
  wiz_went_quiet: 1,
};

export const CORE_PUSH_BONUS = 5;
export const RECENCY_BOOST = 2;
export const RECENCY_HOURS = 24;

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Fuzzy match a chat title against the core-push list.
 * Match = core name appears as a substring of the normalized title (or
 * vice versa for multi-word names). Returns the matched core name or null.
 */
export function corePushMatch(title, corePush) {
  const t = norm(title);
  if (!t) return null;
  for (const name of corePush || []) {
    const n = norm(name);
    if (!n) continue;
    if (t.includes(n)) return name;
    // Multi-word title fully inside core name (e.g. chat "Initech Finance x Partner")
    if (n.includes(t) && t.length >= 4) return name;
  }
  return null;
}

/**
 * Score a flagged chat from scanner output.
 * @param {object} chat - {signals, title, hours_since_inbound}
 * @param {string[]} corePush
 * @returns {{score:number, corePush:string|null, breakdown:object}}
 */
export function scoreChat(chat, corePush) {
  let score = 0;
  const breakdown = {};
  for (const sig of chat.signals || []) {
    const w = SIGNAL_WEIGHTS[sig] || 0;
    score += w;
    breakdown[sig] = w;
  }
  const matched = corePushMatch(chat.title, corePush);
  if (matched) {
    score += CORE_PUSH_BONUS;
    breakdown.core_push = CORE_PUSH_BONUS;
  }
  if (
    chat.hours_since_inbound !== null &&
    chat.hours_since_inbound !== undefined &&
    chat.hours_since_inbound < RECENCY_HOURS
  ) {
    score += RECENCY_BOOST;
    breakdown.recency = RECENCY_BOOST;
  }
  return { score, corePush: matched, breakdown };
}

/**
 * Score + sort + cap a list of flagged chats.
 * @returns chats annotated with .score/.core_push, sorted desc, capped.
 */
export function rankChats(chats, corePush, cap = 8) {
  const ranked = (chats || []).map((c) => {
    const { score, corePush: matched, breakdown } = scoreChat(c, corePush);
    return { ...c, score, core_push: matched, score_breakdown: breakdown };
  });
  ranked.sort((a, b) => b.score - a.score || (b.top_msg_id || 0) - (a.top_msg_id || 0));
  return ranked.slice(0, cap);
}

/** Human label for the strongest signal on a chat. */
export function primarySignal(chat) {
  const order = Object.keys(SIGNAL_WEIGHTS);
  for (const sig of order) {
    if ((chat.signals || []).includes(sig)) return sig;
  }
  return (chat.signals || [])[0] || null;
}

export const SIGNAL_LABELS = {
  unanswered_mention: 'mentioned, no reply',
  ball_with_wiz: 'ball with wiz',
  dm_waiting: 'DM waiting',
  unanswered_question: 'unanswered question',
  wiz_went_quiet: 'wiz went quiet',
};
