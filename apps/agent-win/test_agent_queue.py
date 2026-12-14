"""Offline-queue tests for the Windows agent (stdlib only, no network).

Run:  python -m unittest test_agent_queue -v   (from apps/agent-win)
"""
import json
import os
import tempfile
import time
import unittest

_TMP = tempfile.mkdtemp(prefix="eh-agent-test-")
os.environ["ENERGYHUB_AGENT_CONFIG"] = os.path.join(_TMP, "agent.json")

import main  # noqa: E402


def _reset():
    main.QUEUE_PATH.unlink(missing_ok=True)
    for suffix in ("-wal", "-shm"):
        p = main.QUEUE_PATH.with_name(main.QUEUE_PATH.name + suffix)
        p.unlink(missing_ok=True)
    if main.SPOOL_PATH.exists():
        main.SPOOL_PATH.unlink()


def _sample(i, sid=None):
    return {
        "deviceId": "dev-1",
        "timestamp": f"2026-01-01T12:{i:02d}:00Z",
        "watts": 100 + i,
        "source": "windows-agent",
        "clientSampleId": sid or f"sid-{i}",
    }


class QueueTest(unittest.TestCase):
    def setUp(self):
        _reset()

    def test_persists_in_chronological_order(self):
        for i in range(3):
            main.queue_sample(_sample(i))
        rows = main.queue_due()
        self.assertEqual([r["sample_id"] for r in rows], ["sid-0", "sid-1", "sid-2"])
        self.assertEqual(main.queue_pending_count(), 3)

    def test_dedupes_same_client_sample_id(self):
        main.queue_sample(_sample(0, sid="dup"))
        main.queue_sample(_sample(0, sid="dup"))
        self.assertEqual(main.queue_pending_count(), 1)

    def test_ack_removes(self):
        main.queue_sample(_sample(0))
        main.queue_ack("sid-0")
        self.assertEqual(main.queue_pending_count(), 0)

    def test_fail_sets_exponential_backoff(self):
        main.queue_sample(_sample(0))
        before = int(time.time() * 1000)
        self.assertTrue(main.queue_fail("sid-0", 0))
        rows = main.queue_due()  # backed off: not due yet
        self.assertEqual(len(rows), 0)
        with main._queue_conn() as conn:
            attempts, next_ms = conn.execute(
                "SELECT attempts, next_attempt_ms FROM pending_samples WHERE sample_id='sid-0'"
            ).fetchone()
        self.assertEqual(attempts, 1)
        self.assertGreaterEqual(next_ms - before, main.BASE_BACKOFF_MS)
        # second failure backs off further
        self.assertTrue(main.queue_fail("sid-0", 1))
        with main._queue_conn() as conn:
            attempts2, next2 = conn.execute(
                "SELECT attempts, next_attempt_ms FROM pending_samples WHERE sample_id='sid-0'"
            ).fetchone()
        self.assertEqual(attempts2, 2)
        self.assertGreater(next2, next_ms)

    def test_fail_drops_after_max_attempts(self):
        main.queue_sample(_sample(0))
        self.assertFalse(main.queue_fail("sid-0", main.MAX_ATTEMPTS - 1))
        self.assertEqual(main.queue_pending_count(), 0)

    def test_legacy_spool_migration(self):
        main.SPOOL_PATH.write_text(
            json.dumps(_sample(0)) + "\n" + json.dumps(_sample(1)) + "\n", encoding="utf-8"
        )
        main.migrate_legacy_spool()
        self.assertEqual(main.queue_pending_count(), 2)
        self.assertFalse(main.SPOOL_PATH.exists())
        self.assertTrue(main.SPOOL_PATH.with_suffix(".jsonl.migrated").exists())


class FlushTest(unittest.TestCase):
    def setUp(self):
        _reset()
        self.logs = []
        cfg = dict(main.DEFAULTS, deviceId="dev-1")
        self.runner = main.Runner.__new__(main.Runner)
        self.runner.cfg = cfg
        self.runner.log = self.logs.append
        self.runner.state = {
            "lhmAvailable": None, "batteryHistory": [], "onBattery": False,
            "lastBatteryLogAt": 0, "displayWatts": None, "powerLabel": "",
            "powerState": None, "powerEvents": [], "pendingCount": 0, "syncState": "—",
        }

    def test_flush_sends_in_order_and_clears(self):
        sent = []
        self.runner.api = type("A", (), {"send": lambda s, sample: sent.append(sample) or True})()
        for i in range(3):
            main.queue_sample(_sample(i))
        flushed = self.runner._flush_queue()
        self.assertEqual(flushed, 3)
        self.assertEqual([s["watts"] for s in sent], [100, 101, 102])
        self.assertEqual(main.queue_pending_count(), 0)
        self.assertEqual(self.runner.state["syncState"], "conectado")

    def test_flush_failure_preserves_order_and_marks_disconnected(self):
        calls = []
        self.runner.api = type("A", (), {"send": lambda s, sample: calls.append(sample) or False})()
        for i in range(3):
            main.queue_sample(_sample(i))
        flushed = self.runner._flush_queue()
        self.assertEqual(flushed, 0)
        self.assertEqual(len(calls), 1)  # head-of-line: later samples wait
        self.assertEqual(main.queue_pending_count(), 3)
        self.assertEqual(self.runner.state["syncState"], "desconectado")


if __name__ == "__main__":
    unittest.main()
