# tgsentry — Telegram Folder Attention Monitor

Scans your chosen Telegram folders, flags chats that are **waiting on you**
(unanswered mentions, open questions, DMs sitting idle, "ball in your court"
asks), scores them, and optionally drafts suggested replies in your voice.

Built for BD / partnerships people whose important conversations live in
Telegram folders and silently go stale.

**Hard guarantees:**
- **READ-ONLY against Telegram.** The scanner never sends, edits, or deletes
  anything — this is grep-asserted in the test suite (no `send_message`,
  `edit_message`, `delete_messages`, `send_file`, `forward_messages` anywhere
  in the scanner). Output is text on stdout only.
- **Draft-only.** Suggested replies are printed in the digest. Nothing is ever
  auto-sent, to anyone, under any circumstances.

## How it works

- `scanner.py` (Python / Telethon) — pulls the top-N most-recent chats per
  configured folder (Telegram dialogs are recency-sorted; filtered against
  each folder's include list), reads the last ~30 messages per chat, and
  computes deterministic attention signals. No LLM calls. Emits JSON.
- `tgsentry.js` + `lib/` (Node CLI) — scoring, SQLite dedup state, digest
  formatting, optional CRM enrichment, optional LLM reply drafts. Calls the
  scanner via `execFile` with argument arrays (no shell strings — chat titles
  and folder names can never reach a shell).

"Is this me?" detection uses Telegram's `msg.out` flag (true on messages you
sent), which is reliable on your own session — plus your configured
`mention_patterns` for detecting when others address you.

## Setup

1. **Get API credentials** at https://my.telegram.org → log in → "API
   development tools" → create an app (any name). Note your `api_id` and
   `api_hash`.

2. **Install dependencies:**
   ```
   pip install telethon
   npm install            # in this repo (commander only)
   npm link               # optional: makes `tgsentry` available globally
   ```

3. **Scaffold your config:**
   ```
   tgsentry init          # or: node tgsentry.js init
   ```
   Writes a documented example to `~/.tgsentry/config.json` (mode 0600).
   Never overwrites an existing config.

4. **Create your Telegram session:**
   ```
   python3 session_setup.py
   ```
   Interactive login (phone → code → 2FA if enabled). Saves the session file
   to the `session_path` in your config. **Read the security warning it
   prints.**

5. **Edit `~/.tgsentry/config.json`** — at minimum set `mention_patterns` and
   `folders` (see reference below).

6. **Test:**
   ```
   tgsentry scan --dry-run
   ```

## Config reference (`~/.tgsentry/config.json`)

- `mention_patterns` — array of strings that mean "someone addressed me".
  Matching rules per entry: starts with `@` → literal handle match
  (case-insensitive); ALL-CAPS (e.g. initials like `"JB"`) → word-boundary,
  case-sensitive; anything else → word-boundary, case-insensitive.
  Example: `["@yourhandle", "yourname", "YN"]`. **Required.**
- `folders` — array of `{ "name": "FolderName", "topN": 20 }`. Folder names
  must exactly match your Telegram folder titles. `topN` = how many of the
  most-recently-active chats in that folder to scan. **Required.**
- `core_push` — array of chat-title keywords that get a +5 priority bonus
  (your most important partners/accounts). Fuzzy, case-insensitive matching.
  Optional.
- `stalenessHours` — how old an unanswered question must be to flag
  (default 12).
- `dmWaitingHours` — how long an inbound DM can sit before flagging
  (default 4).
- `messagesPerChat` — messages read per chat (default 30).
- `digestCap` — max chats in a digest (default 8).
- `user_name` — short name used to label your messages in draft prompts
  (default `"me"`).
- `draft_voice` — style instructions for LLM reply drafts.
- `session_path` — Telethon session path, without the `.session` extension
  (default `~/.tgsentry/telegram.session`... set to your preferred location).
- `telegram_api_creds` — path to a JSON file with `api_id` / `api_hash`
  (created by `session_setup.py` if missing).
- `supabase_creds` — OPTIONAL path to Supabase credentials JSON
  (`projectUrl` + `serviceRoleKey`) for read-only CRM enrichment of drafts
  (matches chat titles against a `move_projects` table). **If this key is
  absent, CRM enrichment is silently skipped** — the tool works fine without
  it.

LLM drafts use a local Anthropic-compatible proxy at
`http://127.0.0.1:4523/v1/messages` (override with `TGSENTRY_LLM_ENDPOINT`).
If no LLM is reachable, the digest simply ships without drafts (fail-soft).

## Signals → weights

- `unanswered_mention` (5) — you were addressed (mention pattern or reply to
  your message) with no reply from you after it
- `ball_with_wiz` (4) — last message is inbound and contains an ask-pattern
  ("can you", "any update", "lmk", "thoughts?"…)
- `dm_waiting` (3) — DM, last message inbound, older than `dmWaitingHours`
- `unanswered_question` (3) — inbound "?" after your last message, older than
  `stalenessHours`
- `wiz_went_quiet` (1) — you were active in the last 7 days but the last 3+
  messages are all from others and the newest is stale

Plus +5 for a `core_push` title match and +2 if the latest inbound message is
under 24h old. Digest caps at `digestCap` chats, sorted by score.

(Signal names keep their original identifiers for state compatibility —
"wiz" in a signal name just means "the configured user".)

## Commands

```
tgsentry init                        # scaffold ~/.tgsentry/config.json
tgsentry scan [--json] [--dry-run]   # scanner → score → dedup → digest
tgsentry digest [--telegram]         # format latest scan (HTML-escaped, bullets only)
tgsentry list                        # active flags from state
tgsentry dismiss <chat-substr>       # suppress until a NEW message arrives
tgsentry config [--set key=value]    # view/update config
tgsentry stats                       # run history
```

## State / dedup

SQLite at `~/.tgsentry/state.db` (dir 0700, file 0600). A chat re-flags only
when a newer message than the last flagged one arrives. Dismissals hold until
a new message lands. `--dry-run` skips all state writes (and therefore shows
everything, including previously-flagged chats).

## Security

- **Your session file is a key to your whole Telegram account.** Anyone with
  `*.session` can read all your messages. Never share it, never commit it
  (covered by `.gitignore`), keep it 0600 on an encrypted disk.
- **The tool is strictly read-only** against Telegram — asserted by tests that
  grep the scanner source for any write method.
- **Drafts are never auto-sent.** They are text in a digest. You decide.
- Scraped chat content is treated as untrusted data: LLM draft prompts wrap
  it in explicit `<<<UNTRUSTED_CHAT_DATA … UNTRUSTED_CHAT_DATA>>>` delimiters
  with ignore-embedded-instructions framing.
- All chat-derived text is HTML-escaped in Telegram digest output.
- All subprocess calls use `execFile` argument arrays — injection-tested with
  hostile chat titles and folder names.
- Config/state dirs are 0700; files 0600.
- Minimal dependencies: `telethon` (Python), `commander` (Node). Nothing else.

## Tests

```
node --test
```

Covers: signal fixtures (offline `scanner.py signals` mode — no network),
scoring/cap, dedup, config init/load/save, mention patterns from config,
optional CRM skip, prompt delimiters, fail-soft LLM/Supabase, HTML escaping,
injection safety, scanner read-only grep-assert.

## License

MIT

## LLM endpoint trust note

Draft generation calls an LLM endpoint (`TGSENTRY_LLM_ENDPOINT`, default
`http://127.0.0.1:4523/v1/messages`). Point this **only at a local or fully
trusted proxy** — chat snippets from your groups are sent to it. A remote,
untrusted endpoint would see (and could poison) that content. If the endpoint
is down, tgsentry fails soft: digests ship without drafts.
