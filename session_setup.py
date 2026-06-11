#!/usr/bin/env python3
"""
session_setup.py — interactive Telethon session creator for tgsentry.

Run this ONCE to log in to Telegram and create the local session file that
tgsentry's read-only scanner uses.

Prerequisite: get your own api_id + api_hash from https://my.telegram.org
(log in → "API development tools" → create an app; any name works).

What this script does:
  1. prompts for api_id / api_hash (or reads them from an existing creds file)
  2. runs Telethon's interactive login (phone number → code → 2FA if set)
  3. saves the creds JSON and the .session file to the paths in your
     ~/.tgsentry/config.json (session_path / telegram_api_creds)
  4. chmods everything to 0600

SECURITY WARNING — READ THIS:
  The .session file grants FULL READ ACCESS to your Telegram account to
  anyone who has it. Treat it like a password:
    - never share it, never commit it to git (.gitignore covers *.session)
    - keep it on an encrypted disk with 0600 permissions
  tgsentry itself only ever READS (grep-asserted in tests), but the session
  file is not restricted to reading — protect it accordingly.
"""

import getpass
import json
import os
import stat
import sys

CONFIG_PATH = os.path.join(
    os.environ.get("TGSENTRY_HOME", os.path.expanduser("~/.tgsentry")),
    "config.json",
)


def load_config():
    try:
        with open(CONFIG_PATH) as f:
            return json.load(f)
    except FileNotFoundError:
        print(f"no config at {CONFIG_PATH} — run `tgsentry init` first.")
        sys.exit(1)
    except json.JSONDecodeError as e:
        print(f"config at {CONFIG_PATH} is not valid JSON: {e}")
        sys.exit(1)


def chmod_600(path):
    try:
        os.chmod(path, stat.S_IRUSR | stat.S_IWUSR)
    except OSError as e:
        print(
            f"WARNING: could not set permissions on {path} ({e}). "
            "Your session/credentials file may be readable by other users on "
            "this machine — protect it manually.",
            file=sys.stderr,
        )


def main():
    print(__doc__)
    cfg = load_config()
    creds_path = os.path.expanduser(cfg.get("telegram_api_creds", "~/.tgsentry/telegram-api.json"))
    session_path = os.path.expanduser(cfg.get("session_path", "~/.tgsentry/telegram"))

    # 1. api creds — reuse existing file if present
    api_id = api_hash = None
    if os.path.exists(creds_path):
        try:
            with open(creds_path) as f:
                c = json.load(f)
            api_id, api_hash = c.get("api_id"), c.get("api_hash")
            if api_id and api_hash:
                print(f"using existing API creds from {creds_path}")
        except (json.JSONDecodeError, OSError):
            pass

    if not (api_id and api_hash):
        print("enter your Telegram API credentials (from https://my.telegram.org):")
        api_id = input("  api_id: ").strip()
        api_hash = getpass.getpass("  api_hash (hidden): ").strip()
        if not api_id.isdigit() or not api_hash:
            print("invalid api_id/api_hash.")
            sys.exit(1)
        api_id = int(api_id)
        os.makedirs(os.path.dirname(creds_path), exist_ok=True)
        with open(creds_path, "w") as f:
            json.dump({"api_id": api_id, "api_hash": api_hash}, f, indent=2)
        chmod_600(creds_path)
        print(f"saved creds to {creds_path} (0600)")

    # 2. interactive Telethon login
    try:
        from telethon import TelegramClient
        from telethon.sync import TelegramClient as SyncClient  # noqa: F401
    except ImportError:
        print("telethon is not installed. Install it with:\n  pip install telethon")
        sys.exit(1)

    os.makedirs(os.path.dirname(session_path), exist_ok=True)
    print(f"\nlogging in — session will be saved to {session_path}.session")
    print("Telethon will prompt for your phone number and the login code Telegram sends you.\n")

    from telethon.sync import TelegramClient as Client
    with Client(session_path, int(api_id), api_hash) as client:
        me = client.get_me()
        print(f"\n✅ logged in as {me.first_name or ''} (@{me.username or 'no username'}, id {me.id})")

    chmod_600(session_path + ".session")
    print(f"session saved: {session_path}.session (0600)")
    print("\nnext: edit ~/.tgsentry/config.json (mention_patterns, folders), then run:")
    print("  tgsentry scan --dry-run")
    print("\n⚠️  REMINDER: the .session file = full access to your Telegram account.")
    print("   never share it, never commit it. tgsentry only reads, but the file itself is a key.")


if __name__ == "__main__":
    main()
