#!/usr/bin/env python3
"""Host regression for KNX source addresses in settings and backup restores."""
from pathlib import Path
import subprocess
import tempfile


ROOT = Path(__file__).resolve().parents[1]
web = (ROOT / "src/WebConfig.cpp").read_text()
validate = web[web.index("bool validateKnxPa("):web.index("\nvoid applyJson(")]
store = (ROOT / "src/ConfigStore.cpp").read_text()
entry_types = store[store.index("enum class EntryType"):store.index("\nbool writeEntry(")]
restore = store[store.index("bool importBackup("):store.index("\n} // namespace ConfigStore")]

with tempfile.TemporaryDirectory() as tmp:
    harness = Path(tmp) / "test.cpp"
    harness.write_text(r'''
#include <ArduinoJson.h>
#include "KnxIp.h"
#include <cassert>
#include <map>

struct AsyncWebServerRequest {
  int status = 0;
  void send(int code, const char *, const char *) { status = code; }
};
''' + validate + "\nnamespace ConfigStore {\n" + entry_types + r'''
AppConfig cfg;
struct {
  void putBool(const char *, bool) {}
} prefs;
std::map<std::string, std::string> writes;

bool writeEntry(const char *key, EntryType type, JsonVariantConst value) {
  writes[key] = type == EntryType::Str ? value.as<const char *>() : "";
  return true;
}
bool load() { return true; }
bool save() { return true; }
AppConfig &get() { return cfg; }
''' + restore + r'''
} // namespace ConfigStore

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

  const auto checkBackup = [](bool enabled, const char *stored, const char *pa, const char *saved,
                              bool accepted = true) {
    using namespace ConfigStore;
    cfg.knxEnabled = !enabled;
    cfg.uiLang = UiLang::En;
    strlcpy(cfg.knxPa, stored, sizeof(cfg.knxPa));
    writes.clear();
    JsonDocument backup;
    backup["format"] = BACKUP_FORMAT;
    backup["formatVersion"] = BACKUP_FORMAT_VERSION;
    auto settings = backup["settings"].to<JsonObject>();
    settings["ok"]["t"] = "u8";
    settings["ok"]["v"] = 1;
    settings["knxena"]["t"] = "u8";
    settings["knxena"]["v"] = enabled ? 1 : 0;
    settings["name"]["t"] = "str";
    settings["name"]["v"] = "restore marker";
    if (pa) {
      settings["knxpa"]["t"] = "str";
      settings["knxpa"]["v"] = pa;
    }
    std::string json;
    serializeJson(backup, json);
    String err;
    assert(importBackup(json.c_str(), err) == accepted);
    if (accepted) {
      assert(writes.at("name") == "restore marker");
      if (saved) assert(writes.at("knxpa") == saved);
      else assert(writes.count("knxpa") == 0);
    } else {
      assert(writes.empty());
      assert(err == "Invalid physical KNX source address in settings (knxpa).");
    }
  };
  checkBackup(false, "1.1.240", "1.1.240.5", "");
  checkBackup(false, "1.1.300", "1.1.300", "");
  checkBackup(false, "1.1.240", "000015.00015.2550", "");
  checkBackup(false, "1.1.240", std::string(2049, '0').c_str(), "");
  checkBackup(false, "1.1.240", "001.001.001", "001.001.001");
  checkBackup(false, "1.1.300", nullptr, nullptr);
  checkBackup(true, "1.1.240", "1.1.240.5", nullptr, false);
  checkBackup(true, "1.1.300", nullptr, nullptr, false);
  checkBackup(true, "1.1.240", "001.001.001", "001.001.001");
  puts("KNX PA backup restore: all cases passed");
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
