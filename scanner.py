#!/usr/bin/env python3
"""
tgsentry scanner — Telegram folder attention scanner.

STRICTLY READ-ONLY against Telegram. This module must never call any
write/sending method. It pulls dialogs + recent messages and computes
deterministic attention signals, emitting structured JSON on stdout.

Layers:
  scan    — live scan of configured Telegram folders (Telethon)
  signals — offline signal computation from a JSON fixture on stdin
            (used by the Node test suite; no network access)
"""

import argparse
import asyncio
import json
import os
import re
import sys
import time
from datetime import timezone

SNIPPET_CHARS = 200
SNIPPET_COUNT = 10

# --- signal computation (pure, no I/O — testable) ---------------------------

def compile_mention_patterns(patterns):
    """Compile user-supplied mention strings into regexes.

    Rules (per pattern string):
      - starts with '@'  -> literal handle match, case-insensitive
      - ALL-UPPERCASE    -> word-boundary match, case-SENSITIVE (initials like
                            "JB" shouldn't match lowercase prose)
      - otherwise        -> word-boundary match, case-insensitive
    """
    compiled = []
    for p in patterns or []:
        p = str(p).strip()
        if not p:
            continue
        if p.startswith("@"):
            compiled.append(re.compile(re.escape(p), re.IGNORECASE))
        elif p.isupper():
            compiled.append(re.compile(r"\b" + re.escape(p) + r"\b"))
        else:
            compiled.append(re.compile(r"\b" + re.escape(p) + r"\b", re.IGNORECASE))
    return compiled

ASK_SUBSTRINGS = [
    "can you", "could you", "please send", "any update",
    "when can", "did you", "lmk", "let me know", "thoughts?",
]
ASK_WEN = re.compile(r"\bwen\b", re.IGNORECASE)


def compute_signals(msgs, now, cfg):
    """Compute attention signals for one chat.

    msgs: chronological list of {id, ts (epoch s), out (bool), text, reply_to}
    now:  epoch seconds
    cfg:  {is_dm, staleness_hours, dm_waiting_hours, mention_patterns}
    Returns {signals: [...], hours_since_wiz, hours_since_inbound}
    (signal/field names keep the original v1 identifiers; "wiz" here means
    "the configured user", i.e. msg.out == True.)
    """
    signals = []
    is_dm = bool(cfg.get("is_dm", False))
    stale_s = float(cfg.get("staleness_hours", 12)) * 3600
    dm_wait_s = float(cfg.get("dm_waiting_hours", 4)) * 3600
    mention_res = compile_mention_patterns(cfg.get("mention_patterns", []))

    msgs = [m for m in msgs if m is not None]
    if not msgs:
        return {"signals": [], "hours_since_wiz": None, "hours_since_inbound": None}

    out_ids = {m["id"] for m in msgs if m.get("out")}
    last = msgs[-1]
    last_out = next((m for m in reversed(msgs) if m.get("out")), None)
    last_in = next((m for m in reversed(msgs) if not m.get("out")), None)

    def mentions_user(m):
        if m.get("reply_to") is not None and m["reply_to"] in out_ids:
            return True
        text = m.get("text") or ""
        return any(p.search(text) for p in mention_res)

    # unanswered_mention: newest inbound message addressing the user with no
    # user message after it. Walk newest→oldest; an out message means
    # anything older was answered.
    for m in reversed(msgs):
        if m.get("out"):
            break
        if mentions_user(m):
            signals.append("unanswered_mention")
            break

    # unanswered_question: inbound "?" after the user's last message, older
    # than the staleness threshold, with no user reply after it.
    for m in reversed(msgs):
        if m.get("out"):
            break
        if "?" in (m.get("text") or "") and (now - m["ts"]) >= stale_s:
            signals.append("unanswered_question")
            break

    # wiz_went_quiet: wiz participated in the last 7 days but the last 3+
    # messages are all from others and the newest is older than staleness.
    if last_out is not None and (now - last_out["ts"]) <= 7 * 86400:
        tail = msgs[-3:]
        if (
            len(tail) == 3
            and all(not m.get("out") for m in tail)
            and (now - last["ts"]) >= stale_s
        ):
            signals.append("wiz_went_quiet")

    # dm_waiting: DM whose last message is inbound and older than 4h.
    if is_dm and not last.get("out") and (now - last["ts"]) >= dm_wait_s:
        signals.append("dm_waiting")

    # ball_with_wiz: last message is inbound and contains ask-patterns.
    if not last.get("out"):
        tl = (last.get("text") or "").lower()
        if any(s in tl for s in ASK_SUBSTRINGS) or ASK_WEN.search(tl):
            signals.append("ball_with_wiz")

    hours_since_wiz = (now - last_out["ts"]) / 3600 if last_out else None
    hours_since_inbound = (now - last_in["ts"]) / 3600 if last_in else None
    return {
        "signals": signals,
        "hours_since_wiz": round(hours_since_wiz, 1) if hours_since_wiz is not None else None,
        "hours_since_inbound": round(hours_since_inbound, 1) if hours_since_inbound is not None else None,
    }


# --- live scan ---------------------------------------------------------------

def load_creds(creds_path):
    with open(os.path.expanduser(creds_path)) as f:
        creds = json.load(f)
    return creds["api_id"], creds["api_hash"]


def sender_label(sender, sender_id):
    if sender is None:
        return f"id:{sender_id}" if sender_id else "Unknown"
    first = getattr(sender, "first_name", None)
    last = getattr(sender, "last_name", None)
    title = getattr(sender, "title", None)
    if first or last:
        name = " ".join(p for p in [first, last] if p).strip()
        username = getattr(sender, "username", None)
        return f"{name} (@{username})" if username else name
    if title:
        return title
    return f"id:{sender_id}" if sender_id else "Unknown"


def parse_folder_spec(spec):
    """'Work:20,Deals:15' -> [(name, n), ...]"""
    folders = []
    for part in spec.split(","):
        part = part.strip()
        if not part:
            continue
        if ":" in part:
            name, _, n = part.rpartition(":")
            folders.append((name.strip(), max(1, int(n))))
        else:
            folders.append((part, 20))
    return folders


async def scan(folder_spec, messages_per_chat, staleness_hours, dm_waiting_hours,
               session_path, creds_path, mention_patterns,
               include_unflagged=False):
    from telethon import TelegramClient, utils

    started = time.time()
    api_id, api_hash = load_creds(creds_path)
    client = TelegramClient(os.path.expanduser(session_path), api_id, api_hash)
    await client.connect()
    try:
        if not await client.is_user_authorized():
            print(json.dumps({"error": "not_authorized"}))
            return 2

        from telethon.tl import functions
        res = await client(functions.messages.GetDialogFiltersRequest())

        wanted = parse_folder_spec(folder_spec)
        folder_peer_sets = {}  # name -> set of dialog ids
        for f in res.filters:
            title_obj = getattr(f, "title", None)
            title = getattr(title_obj, "text", None) or (
                title_obj if isinstance(title_obj, str) else None
            )
            if title is None:
                continue
            for name, _n in wanted:
                if title == name:
                    peers = getattr(f, "include_peers", None) or []
                    ids = set()
                    for p in peers:
                        try:
                            ids.add(utils.get_peer_id(p))
                        except Exception:
                            continue
                    folder_peer_sets[name] = ids

        missing = [name for name, _ in wanted if name not in folder_peer_sets]
        if missing:
            print(json.dumps({"error": "folders_not_found", "missing": missing}))
            return 3

        # Dialogs are recency-sorted; take the top-N per folder.
        selected = []  # (dialog, folder_name)
        counts = {name: 0 for name, _ in wanted}
        limits = {name: n for name, n in wanted}
        seen_ids = set()
        async for dialog in client.iter_dialogs():
            if all(counts[name] >= limits[name] for name in counts):
                break
            for name, _n in wanted:
                if counts[name] >= limits[name]:
                    continue
                if dialog.id in folder_peer_sets[name] and dialog.id not in seen_ids:
                    selected.append((dialog, name))
                    seen_ids.add(dialog.id)
                    counts[name] += 1
                    break

        now = time.time()
        chats_out = []
        for dialog, folder_name in selected:
            is_dm = bool(dialog.is_user)
            raw = []
            try:
                async for msg in client.iter_messages(dialog.entity, limit=messages_per_chat):
                    raw.append(msg)
            except Exception as e:
                sys.stderr.write(f"warn: failed to read {dialog.id}: {e}\n")
                continue
            raw.reverse()  # chronological

            minimal = []
            for msg in raw:
                ts = msg.date.replace(tzinfo=msg.date.tzinfo or timezone.utc).timestamp()
                minimal.append({
                    "id": msg.id,
                    "ts": ts,
                    "out": bool(msg.out),
                    "text": msg.text or "",
                    "reply_to": msg.reply_to_msg_id if msg.reply_to else None,
                })

            result = compute_signals(minimal, now, {
                "is_dm": is_dm,
                "staleness_hours": staleness_hours,
                "dm_waiting_hours": dm_waiting_hours,
                "mention_patterns": mention_patterns,
            })

            if not result["signals"] and not include_unflagged:
                continue

            # Resolve sender names only for snippet messages (cheap).
            snippets = []
            for msg in raw[-SNIPPET_COUNT:]:
                if msg.out:
                    label = "me"
                else:
                    sender = None
                    try:
                        sender = await msg.get_sender()
                    except Exception:
                        sender = None
                    label = sender_label(sender, msg.sender_id)
                text = (msg.text or ("[media]" if msg.media else "")).strip()
                snippets.append({
                    "sender": label,
                    "ts": msg.date.strftime("%Y-%m-%d %H:%M UTC"),
                    "text": text[:SNIPPET_CHARS],
                    "out": bool(msg.out),
                })

            chats_out.append({
                "chat_id": dialog.id,
                "title": dialog.name or str(dialog.id),
                "folder": folder_name,
                "is_dm": is_dm,
                "top_msg_id": raw[-1].id if raw else 0,
                "signals": result["signals"],
                "hours_since_wiz": result["hours_since_wiz"],
                "hours_since_inbound": result["hours_since_inbound"],
                "snippets": snippets,
            })

        print(json.dumps({
            "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "duration_ms": int((time.time() - started) * 1000),
            "chats_scanned": len(selected),
            "folders": counts,
            "chats": chats_out,
        }))
        return 0
    finally:
        await client.disconnect()


# --- CLI ----------------------------------------------------------------------

def cmd_signals():
    """Offline mode: read {messages, now, config} fixture from stdin."""
    fixture = json.load(sys.stdin)
    result = compute_signals(
        fixture.get("messages", []),
        fixture.get("now", time.time()),
        fixture.get("config", {}),
    )
    print(json.dumps(result))


def main():
    parser = argparse.ArgumentParser(description="tgsentry read-only Telegram scanner")
    sub = parser.add_subparsers(dest="command")

    sp = sub.add_parser("scan", help="scan folders for attention signals")
    sp.add_argument("--folders", required=True,
                    help="comma list of Name:topN")
    sp.add_argument("--session", required=True,
                    help="Telethon session path (no .session extension)")
    sp.add_argument("--creds", required=True,
                    help="path to JSON with api_id/api_hash")
    sp.add_argument("--mention-patterns", default="[]",
                    help="JSON array of mention strings for the user")
    sp.add_argument("--messages", type=int, default=30)
    sp.add_argument("--staleness-hours", type=float, default=12)
    sp.add_argument("--dm-waiting-hours", type=float, default=4)
    sp.add_argument("--all", action="store_true",
                    help="include unflagged chats in output")

    sub.add_parser("signals", help="compute signals from stdin fixture (test mode)")

    args = parser.parse_args()
    if args.command == "scan":
        try:
            mention_patterns = json.loads(args.mention_patterns)
            assert isinstance(mention_patterns, list)
        except Exception:
            print(json.dumps({"error": "invalid_mention_patterns"}))
            sys.exit(2)
        rc = asyncio.run(scan(
            args.folders, args.messages, args.staleness_hours,
            args.dm_waiting_hours, args.session, args.creds,
            mention_patterns, include_unflagged=args.all,
        ))
        sys.exit(rc)
    elif args.command == "signals":
        cmd_signals()
    else:
        parser.print_help()
        sys.exit(2)


if __name__ == "__main__":
    main()
