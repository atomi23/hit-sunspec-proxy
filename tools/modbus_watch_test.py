#!/usr/bin/env python3
"""Exercise the watcher's timing without waiting on hardware or a real clock."""
import io
import unittest
from contextlib import redirect_stdout
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import modbus_watch as watch


class ModbusWatchTest(unittest.TestCase):
    def setUp(self):
        self.now = 0.0
        clock = SimpleNamespace(
            time=lambda: self.now,
            monotonic=lambda: self.now,
            sleep=self.advance,
            strftime=lambda _: "12:00:00",
        )
        clock_patch = patch.object(watch, "time", clock)
        clock_patch.start()
        self.addCleanup(clock_patch.stop)

    def advance(self, seconds):
        self.now += seconds

    def run_watch(self, secs, every):
        argv = ["modbus_watch.py", "127.0.0.1", "--secs", str(secs), "--every", str(every)]
        with patch.object(watch.sys, "argv", argv), redirect_stdout(io.StringIO()) as output:
            code = watch.main()
        return code, output.getvalue()

    def test_poll_interval_does_not_extend_run(self):
        for secs, every, expected in [
            (0.25, 1.5, [0.0]),
            (1.0, 0.375, [0.0, 0.375, 0.75]),
        ]:
            with self.subTest(secs=secs, every=every):
                self.now, starts = 0.0, []

                def read(*args):
                    starts.append(self.now)
                    self.advance(0.125)
                    return [0x5375, 0x6E53]

                with patch.object(watch, "read_holding", side_effect=read):
                    code, output = self.run_watch(secs, every)
                self.assertEqual(self.now, secs)
                self.assertEqual(starts, expected)
                self.assertEqual(code, 0)
                self.assertIn(f"{len(expected)} ok, 0 Fehler", output)

    def test_stalled_reply_uses_remaining_run_time(self):
        connection = MagicMock()
        connection.__enter__.return_value = connection

        def connect(address, *, timeout):
            self.advance(0.125)
            return connection

        def recv(size):
            if size == 9:
                self.advance(0.0625)
                return bytes.fromhex("00 01 00 00 00 07 01 03 04")
            self.advance(connection.settimeout.call_args.args[0])
            raise TimeoutError("timed out")

        connection.recv.side_effect = recv
        with patch.object(watch.socket, "create_connection", side_effect=connect) as open_socket:
            code, output = self.run_watch(0.25, 1.5)
        self.assertEqual(self.now, 0.25)
        open_socket.assert_called_once_with(("127.0.0.1", 1502), timeout=0.25)
        self.assertEqual(code, 1)
        self.assertIn("0 ok, 1 Fehler", output)


if __name__ == "__main__":
    unittest.main()
