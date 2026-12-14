#!/usr/bin/env python3
"""Compile the firmware's status age serialization against host stubs."""
import json
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
source = (ROOT / "src/WebConfig.cpp").read_text()
status = source.split('server.on("/api/status",', 1)[1]
start = status.index('\n', status.index('doc["lastWriteNote"]'))
end = status.index('    doc["status"]', start)

program = r"""
#include <ArduinoJson.h>
#include <iostream>
#include "LiveData.h"

void printStatusAge() {
  JsonDocument doc;
""" + status[start:end] + r"""
  serializeJson(doc, std::cout);
  std::cout << '\n';
}

int main() {
  hostMillis = 32000;
  printStatusAge();
  gLive.lastHitMs = millis();
  gLive.hitOk = true;
  printStatusAge();
  gLive.lastHitMs = millis() - 31000;
  gLive.hitOk = false;
  printStatusAge();
}
"""

with tempfile.TemporaryDirectory() as tmp:
    src = Path(tmp) / "status_age.cpp"
    binary = src.with_suffix("")
    src.write_text(program)
    subprocess.run(["g++", "-std=c++17", "-Wall", "-Wextra", "-Werror",
                    "-Itools/host_stubs", "-Iinclude",
                    "-I.pio/libdeps/t-connect-pro/ArduinoJson/src",
                    str(src), "-o", str(binary)], cwd=ROOT, check=True)
    ages = [json.loads(line)["lastHitAgeMs"]
            for line in subprocess.check_output([str(binary)], text=True).splitlines()]

assert ages == [None, 0, 31000], f"Expected [None, 0, 31000], got {ages}"
print("PASS: status reports null before any HIT response, 0 ms when fresh and 31000 ms when offline.")
