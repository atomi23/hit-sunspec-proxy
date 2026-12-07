#!/usr/bin/env python3
"""Host regression for the settings route's KNX source address preflight."""
from pathlib import Path
import subprocess
import tempfile


ROOT = Path(__file__).resolve().parents[1]
web = (ROOT / "src/WebConfig.cpp").read_text()
validate = web[web.index("bool validateKnxPa("):web.index("\nvoid applyJson(")]

with tempfile.TemporaryDirectory() as tmp:
    harness = Path(tmp) / "test.cpp"
    harness.write_text(r'''
#include <ArduinoJson.h>
#include "KnxIp.h"
#include <cassert>

struct AsyncWebServerRequest {
  int status = 0;
  void send(int code, const char *, const char *) { status = code; }
};
''' + validate + r'''

int main() {
  const auto check = [](bool enabled, const char *stored, const char *patch, bool accepted) {
    AppConfig config;
    config.knxEnabled = enabled;
    strlcpy(config.knxPa, stored, sizeof(config.knxPa));
    JsonDocument doc;
    assert(!deserializeJson(doc, patch));
    AsyncWebServerRequest req;
    assert(validateKnxPa(&req, doc.as<JsonObjectConst>(), config) == accepted);
    assert(req.status == (accepted ? 0 : 400));
  };
  check(false, "1.1.240", R"({"knxPa":"000015.00015.2550"})", false);
  check(false, "1.1.240", R"({"knxPa":"1.1.300"})", false);
  check(false, "1.1.240", R"({"knxPa":"001.001.001"})", true);
  check(true, "1.1.300", R"({"uiLang":"en"})", true);
  check(true, "1.1.300", R"({"bleLedEnabled":true})", true);
  check(true, "1.1.300", R"({"knxEnabled":false,"knxPa":"1.1.300"})", true);
  check(false, "1.1.300", R"({"knxEnabled":false,"knxPa":"1.1.300"})", true);
  check(false, "1.1.300", R"({"knxEnabled":true})", false);
  check(true, "1.1.300", R"({"knxPa":"1.1.300"})", false);
  check(false, "1.1.240", R"({"knxPa":"1.1.240\u0000x"})", false);
  puts("KNX PA settings preflight: all cases passed");
}
''')
    exe = Path(tmp) / "test"
    subprocess.run([
        "g++", "-std=c++17", "-Wall", "-Wextra", "-Werror", "-include", "cmath",
        "-ffunction-sections", "-fdata-sections", "-Wl,--gc-sections",
        "-Itools/host_stubs", "-Iinclude", "-I.pio/libdeps/wt32-eth01/ArduinoJson/src",
        str(harness), "src/KnxIp.cpp", "-o", str(exe),
    ], cwd=ROOT, check=True)
    subprocess.run([str(exe)], check=True)
