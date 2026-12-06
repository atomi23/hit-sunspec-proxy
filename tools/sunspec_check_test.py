#!/usr/bin/env python3
"""Exercise SunSpec CLI comparisons against loopback Modbus TCP sources."""
import socketserver
import struct
import subprocess
import sys
import threading
import unittest
from pathlib import Path


class ModbusHandler(socketserver.StreamRequestHandler):
    def handle(self):
        while request := self.rfile.read(12):
            tid, _, _, unit, fc, address, count = struct.unpack(">HHHBBHH", request)
            words = self.server.registers[address:address + count]
            if len(words) == count:
                pdu = struct.pack(f">BB{count}H", fc, count * 2, *words)
            else:
                pdu = bytes((fc | 0x80, 2))
            self.wfile.write(struct.pack(">HHHB", tid, 0, len(pdu) + 1, unit) + pdu)


def compare(left, right):
    with socketserver.TCPServer(("127.0.0.1", 0), ModbusHandler) as first:
        port = first.server_address[1]
        with socketserver.TCPServer(("127.0.0.2", port), ModbusHandler) as second:
            threads = []
            for server, body in [(first, left), (second, right)]:
                server.registers = [0x5375, 0x6E53, 1, len(body), *body, 0xFFFF, 0]
                thread = threading.Thread(target=server.serve_forever, args=(0.01,))
                thread.start()
                threads.append(thread)
            try:
                return subprocess.run(
                    [sys.executable, str(Path(__file__).with_name("sunspec_check.py")),
                     "127.0.0.1", "--compare", "127.0.0.2", "--port", str(port)],
                    capture_output=True, text=True, timeout=10,
                )
            finally:
                for server, thread in zip((first, second), threads):
                    server.shutdown()
                    thread.join()


class SunSpecCheckTest(unittest.TestCase):
    def test_trailing_register_differs(self):
        common = [0] * 66
        longer = common + [321]
        for left, right, word_diff in [
            (common, longer, "fehlt vs 321"),
            (longer, common, "321 vs fehlt"),
        ]:
            with self.subTest(lengths=(len(left), len(right))):
                result = compare(left, right)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn(f"Model 1: Länge {len(left)} vs {len(right)}", result.stdout)
                self.assertIn(f"Model 1 +68: {word_diff}", result.stdout)
                self.assertIn("2 Abweichung(en)", result.stdout)
                self.assertNotIn("identisch", result.stdout)

    def test_identical_maps(self):
        result = compare([0] * 66, [0] * 66)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("identisch", result.stdout)

    def test_static_word_differs(self):
        result = compare([0] * 66, [42] + [0] * 65)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Model 1 +2: 0 vs 42", result.stdout)
        self.assertIn("1 Abweichung(en)", result.stdout)


if __name__ == "__main__":
    unittest.main()
