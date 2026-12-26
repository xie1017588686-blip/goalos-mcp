from contextlib import closing
import copy
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest

HOOK = Path(__file__).resolve().parents[1] / "scripts" / "codex-temp-closeout.py"
HOLD = "codex_turn_review_pending"
SESSION = "controller-session"
TURN = "current-turn"
TOOL = "mcp__goalos_mcp__cleanup_temp_register"
SCOPE = "p-" + "a" * 20 + "/t-" + "b" * 20
ENTRY = "temp-" + "c" * 32


class CloseoutTest(unittest.TestCase):
    def setUp(self):
        root = os.environ.get("GOALOS_HOOK_TEST_ROOT") or tempfile.gettempdir()
        self.directory = tempfile.TemporaryDirectory(prefix="goalos-hook-test-", dir=root)
        self.addCleanup(self.directory.cleanup)
        case = Path(self.directory.name)
        self.registry = case / "workbench.sqlite"
        self.policy = case / "policy.json"
        self.journal = case / "hook.sqlite"
        self.policy.write_text(json.dumps({"mode": "dry-run"}), encoding="utf-8")
        with closing(sqlite3.connect(self.registry)) as db, db:
            db.executescript(
                "CREATE TABLE controllers(scope, controller_id, claimed_at);"
                "CREATE TABLE controller_return_hosts(scope, controller_id, claimed_at, host_kind, host_target);"
                "CREATE TABLE temp_recovery(id, scope, state, hold_reason);"
            )
            db.execute("INSERT INTO controllers VALUES(?,'controller-a','first-claim')", (SCOPE,))
            db.execute("INSERT INTO controller_return_hosts VALUES(?,'controller-a','first-claim','codex_queue',?)", (SCOPE, SESSION))
            db.execute("INSERT INTO temp_recovery VALUES(?,?,'held',?)", (ENTRY,SCOPE,HOLD))
        self.event = {"hook_event_name": "PostToolUse", "session_id": SESSION, "turn_id": TURN, "tool_name": TOOL,
                      "tool_input": {"scope": SCOPE, "retain_reason": HOLD},
                      "tool_response": {"content": [{"type": "text", "text": json.dumps(
                          {"state": "held", "id": ENTRY, "scope": SCOPE, "hold_reason": HOLD,
                           "source": "Untrusted path text must not be copied into the prompt"})}]}}

    def run_hook(self, event):
        out = subprocess.run(
            [sys.executable, "-I", "-S", str(HOOK), str(self.registry), str(self.policy), str(self.journal)],
            input=json.dumps(event), text=True, capture_output=True, check=True, timeout=10,
        )
        self.assertEqual(out.stderr, "")
        return json.loads(out.stdout)

    def stop(self, **fields):
        return self.run_hook({"hook_event_name": "Stop", "session_id": SESSION, "turn_id": TURN, **fields})

    def test_ordinary_turn_is_noop(self):
        self.assertEqual(self.stop(), {})
        self.assertFalse(self.journal.exists())
        event = copy.deepcopy(self.event)
        event["tool_name"] = "Bash"
        self.assertEqual(self.run_hook(event), {})
        self.assertFalse(self.journal.exists())

    def test_one_continuation_in_same_turn_only(self):
        before = self.registry.read_bytes()
        self.assertEqual(self.run_hook(self.event), {})
        self.assertEqual(self.run_hook(self.event), {})
        self.assertEqual(self.stop(session_id="another-session"), {})
        self.assertEqual(self.stop(turn_id="another-turn"), {})
        result = self.stop()
        self.assertEqual(result.get("decision"), "block")
        self.assertIn(ENTRY, result["reason"])
        self.assertIn("cleanup_temp_register", result["reason"])
        self.assertNotIn("Untrusted path text", result["reason"])
        self.assertEqual(self.stop(), {})
        self.assertEqual(self.stop(stop_hook_active=True), {})
        self.assertEqual(self.registry.read_bytes(), before)

    def test_mcp_error_is_not_tracked(self):
        event = copy.deepcopy(self.event)
        event["tool_response"]["isError"] = True
        self.assertEqual(self.run_hook(event), {})
        self.assertFalse(self.journal.exists())
        event["tool_response"]["isError"] = False
        event["tool_input"]["scope"] = "p-" + "0" * 20 + "/t-" + "0" * 20
        self.assertEqual(self.run_hook(event), {})
        self.assertFalse(self.journal.exists())

    def test_new_decision_suppresses_continuation(self):
        self.run_hook(self.event)
        with closing(sqlite3.connect(self.registry)) as db, db:
            db.execute("UPDATE temp_recovery SET hold_reason='needed for next turn' WHERE id=?", (ENTRY,))
        self.assertEqual(self.stop(), {})

    def test_controller_change_suppresses_continuation(self):
        self.run_hook(self.event)
        with closing(sqlite3.connect(self.registry)) as db, db:
            db.execute("UPDATE controllers SET claimed_at='second-claim' WHERE scope=?", (SCOPE,))
        self.assertEqual(self.stop(), {})

    def test_off_and_other_continuations_do_not_block(self):
        self.run_hook(self.event)
        self.assertEqual(self.stop(stop_hook_active=True), {})
        self.policy.write_text(json.dumps({"mode": "off"}), encoding="utf-8")
        self.assertEqual(self.stop(), {})


if __name__ == "__main__":
    unittest.main()