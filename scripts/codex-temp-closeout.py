"""Ask the current Codex model to review explicitly held GoalOS temp directories."""

from contextlib import closing
import json
import os
from pathlib import Path
import re
import sqlite3
import sys
import time

HOLD = "codex_turn_review_pending"
TOOL = "mcp__goalos_mcp__cleanup_temp_register"
ENTRY_ID = re.compile(r"temp-[0-9a-f]{32}\Z")
SCOPE = re.compile(r"p-[0-9a-f]{20}/t-[0-9a-f]{20}\Z")
TURN_KEY = re.compile(r"[a-zA-Z0-9_-]{1,100}\Z")
RETENTION_SECONDS = 7 * 86400

SCHEMA = """
CREATE TABLE IF NOT EXISTS tracked (
    session_id TEXT NOT NULL, turn_id TEXT NOT NULL,
    registration TEXT NOT NULL, scope TEXT NOT NULL, seen_at INTEGER NOT NULL,
    PRIMARY KEY (session_id, turn_id, registration)
);
CREATE TABLE IF NOT EXISTS prompted (
    session_id TEXT NOT NULL, turn_id TEXT NOT NULL, seen_at INTEGER NOT NULL,
    PRIMARY KEY (session_id, turn_id)
);
"""


def selected_row(payload):
    args = payload.get("tool_input")
    response = payload.get("tool_response")
    if payload.get("tool_name") != TOOL or not isinstance(args, dict) or args.get("retain_reason") != HOLD:
        return None
    if not isinstance(response, dict) or response.get("isError") or response.get("is_error"):
        return None
    content = response.get("content")
    if not isinstance(content, list) or len(content) != 1 or not isinstance(content[0], dict):
        return None
    if content[0].get("type") != "text" or not isinstance(content[0].get("text"), str):
        return None
    row = json.loads(content[0]["text"])
    if not isinstance(row, dict) or row.get("state") != "held" or row.get("hold_reason") != HOLD:
        return None
    entry, scope = row.get("id"), row.get("scope")
    if not isinstance(entry, str) or not ENTRY_ID.fullmatch(entry):
        return None
    if not isinstance(scope, str) or scope != args.get("scope") or not SCOPE.fullmatch(scope):
        return None
    return entry, scope


def same_controller(registry, scope, session):
    return registry.execute(
        "SELECT 1 FROM controllers c JOIN controller_return_hosts h "
        "USING(scope,controller_id,claimed_at) "
        "WHERE c.scope=? AND h.host_kind='codex_queue' AND h.host_target=?",
        (scope, session),
    ).fetchone() is not None


def still_held(registry, entry, scope):
    return registry.execute(
        "SELECT 1 FROM temp_recovery WHERE id=? AND scope=? AND state='held' AND hold_reason=?",
        (entry, scope, HOLD),
    ).fetchone() is not None


def read_registry(registry_path):
    return sqlite3.connect(registry_path.resolve().as_uri() + "?mode=ro", uri=True, timeout=0.5)


def open_journal(journal_path, *, create=False):
    if create:
        db = sqlite3.connect(journal_path, timeout=0.5)
        try:
            db.executescript(SCHEMA)
        except sqlite3.Error:
            db.close()
            raise
        return db
    return sqlite3.connect(journal_path.resolve().as_uri() + "?mode=rw", uri=True, timeout=0.5)


def record(payload, registry_path, journal_path, session, turn):
    pair = selected_row(payload)
    if not pair:
        return {}
    entry, scope = pair
    with closing(read_registry(registry_path)) as registry:
        if not same_controller(registry, scope, session) or not still_held(registry, entry, scope):
            return {}
    now = int(time.time())
    with closing(open_journal(journal_path, create=True)) as db, db:
        cutoff = now - RETENTION_SECONDS
        db.execute("DELETE FROM tracked WHERE seen_at < ?", (cutoff,))
        db.execute("DELETE FROM prompted WHERE seen_at < ?", (cutoff,))
        db.execute("INSERT OR IGNORE INTO tracked VALUES (?,?,?,?,?)", (session, turn, entry, scope, now))
    return {}


def continuation(items):
    targets = "\n".join(f"- 工单 {scope}，登记 ID {entry}" for entry, scope in items)
    reason = (
        "本轮 GoalOS 临时目录待标记。仅处理下面的登记 ID。\n" + targets
        + "\n先用 cleanup_temp_status 按工单查看清单，核对登记 ID 和原路径。"
        "确认唯一成果已保全、后续不再使用时，再用 cleanup_temp_register 标记 disposable: true。"
        "下轮仍要用或归属不清时，仍用同一入口填写具体 retain_reason；有明确期限可另填 keep_until。"
        "不要再次填写 codex_turn_review_pending。只登记判断，不移动目录、不修改工单状态；"
        "工具不可用或证据不足时保留现状，然后结束这一轮。"
    )
    return {"decision": "block", "reason": reason}


def stop(registry_path, journal_path, session, turn):
    if not journal_path.is_file():
        return {}
    with closing(open_journal(journal_path)) as db, db:
        if db.execute("SELECT 1 FROM prompted WHERE session_id=? AND turn_id=?", (session, turn)).fetchone():
            return {}
        items = db.execute(
            "SELECT registration,scope FROM tracked WHERE session_id=? AND turn_id=? ORDER BY scope,registration",
            (session, turn),
        ).fetchall()
        if not items:
            return {}
        with closing(read_registry(registry_path)) as registry:
            pending = [(entry, scope) for entry, scope in items if
                       same_controller(registry, scope, session) and still_held(registry, entry, scope)]
        if not pending:
            return {}
        if not db.execute("INSERT OR IGNORE INTO prompted VALUES (?,?,?)", (session, turn, int(time.time()))).rowcount:
            return {}
        return continuation(pending)


def handle(payload, registry, policy, journal):
    if not isinstance(payload, dict):
        return {}
    event = payload.get("hook_event_name")
    session = payload.get("session_id")
    turn = payload.get("turn_id")
    if not all(isinstance(value, str) and TURN_KEY.fullmatch(value) for value in (session, turn)):
        return {}
    if event == "PostToolUse":
        if payload.get("tool_name") != TOOL:
            return {}
    elif event == "Stop":
        if payload.get("stop_hook_active") or not journal.is_file():
            return {}
    else:
        return {}
    config = json.loads(policy.read_text(encoding="utf-8-sig"))
    if not isinstance(config, dict) or config.get("mode") not in {"dry-run", "move"}:
        return {}
    if event == "PostToolUse":
        return record(payload, registry, journal, session, turn)
    return stop(registry, journal, session, turn)


def main():
    outcome = {}
    try:
        registry, policy, journal = (Path(arg) for arg in sys.argv[1:])
        payload = json.loads(sys.stdin.buffer.read(256_000))
        outcome = handle(payload, registry, policy, journal)
    except (OSError, UnicodeError, ValueError, sqlite3.Error):
        # GoalOS leaves unresolved registrations held. A hook failure must not block the chat.
        pass
    print(json.dumps(outcome, ensure_ascii=True))


if __name__ == "__main__":
    main()