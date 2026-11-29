// Build: g++ -std=c++17 -Wall -Wextra -Werror -Itools/host_stubs -Iinclude tools/hitcontrol_apc_test.cpp src/HitControl.cpp -o /tmp/hitcontrol_apc_test && /tmp/hitcontrol_apc_test
#include "AppConfig.h"
#include "HitBus.h"
#include "HitControl.h"
#include "LiveData.h"
#include <cstdio>
#include <vector>

namespace {
struct MultiWrite {
  uint16_t addr;
  std::vector<uint16_t> vals;
};

AppConfig storeCfg;
std::vector<uint16_t> singleAddrs;
std::vector<MultiWrite> multiWrites;
bool nextMultiOk = true;
int failures = 0;

void resetWrites() {
  singleAddrs.clear();
  multiWrites.clear();
  nextMultiOk = true;
}

void expect(const char *what, bool pass) {
  printf("%s: %s\n", what, pass ? "OK" : "FAIL");
  if (!pass) failures++;
}

bool wroteApc(uint16_t ena, uint16_t pct10) {
  return multiWrites.size() == 1 && multiWrites[0].addr == 279 &&
         multiWrites[0].vals.size() == 2 &&
         multiWrites[0].vals[0] == ena && multiWrites[0].vals[1] == pct10;
}
} // namespace

AppConfig &ConfigStore::get() { return storeCfg; }

bool HitBus::writeSingle(uint16_t addr, uint16_t) {
  singleAddrs.push_back(addr);
  return true;
}

bool HitBus::writeMulti(uint16_t addr, uint16_t qty, const uint16_t *values) {
  multiWrites.push_back({addr, std::vector<uint16_t>(values, values + qty)});
  return nextMultiOk;
}

int main() {
  AppConfig cfg;
  cfg.hitWriteEnabled = true;
  cfg.sunspecWriteToHit = true;
  storeCfg = cfg;
  gLive = LiveData{};
  HitControl::begin(cfg);

  // 1. Standardzustand (APC aus, 100 %): Reg 279/280 bleibt unberührt
  resetWrites();
  bool ok = HitControl::applyAll();
  expect("Standardzustand schreibt nur Batterielimits, kein APC",
         ok && singleAddrs.size() == 4 && multiWrites.empty());

  // 2. APC aktivieren (50 %)
  cfg.apcEnabled = true;
  cfg.apcPwrLmtPct10 = 500;
  HitControl::applyConfig(cfg);
  resetWrites();
  ok = HitControl::applyAll();
  expect("APC aktivieren schreibt {1, 500}",
         ok && wroteApc(1, 500) && gLive.ctrlApcEna && gLive.ctrlApcPct10 == 500);

  // 3. APC deaktivieren schlägt fehl: Status bleibt aktiv für erneuten Versuch
  cfg.apcEnabled = false;
  cfg.apcPwrLmtPct10 = 1000;
  HitControl::applyConfig(cfg);
  resetWrites();
  nextMultiOk = false;
  ok = HitControl::applyAll();
  expect("Fehlgeschlagenes APC-Deaktivieren versucht {0, 1000} und behält aktiven Zustand",
         !ok && wroteApc(0, 1000) && gLive.ctrlApcEna && gLive.ctrlApcPct10 == 500);

  // 4. Erneutes APC-Deaktivieren schreibt {0, 1000} und setzt Zustand zurück
  resetWrites();
  ok = HitControl::applyAll();
  expect("APC deaktivieren schreibt {0, 1000} auf Reg 279/280",
         ok && wroteApc(0, 1000) && !gLive.ctrlApcEna && gLive.ctrlApcPct10 == 1000);

  // 5. Weiteres applyAll() bei inaktivem APC fasst Reg 279/280 nicht mehr an
  resetWrites();
  ok = HitControl::applyAll();
  expect("Nach Deaktivieren kein unnötiges Schreiben auf Reg 279/280",
         ok && singleAddrs.size() == 4 && multiWrites.empty());

  // 6. Neustart mit aktivem APC in der Konfiguration, dann Deaktivieren im Web-UI
  cfg.apcEnabled = true;
  cfg.apcPwrLmtPct10 = 500;
  gLive = LiveData{};
  HitControl::begin(cfg);
  cfg.apcEnabled = false;
  cfg.apcPwrLmtPct10 = 1000;
  HitControl::applyConfig(cfg);
  resetWrites();
  ok = HitControl::applyAll();
  expect("APC nach Neustart deaktivieren schreibt {0, 1000}",
         ok && wroteApc(0, 1000) && !gLive.ctrlApcEna && gLive.ctrlApcPct10 == 1000);

  // 7. APC über SunSpec Model 123 aktivieren, dann über Web-UI deaktivieren
  gLive = LiveData{};
  cfg.apcEnabled = false;
  cfg.apcPwrLmtPct10 = 1000;
  HitControl::begin(cfg);
  resetWrites();
  ok = HitControl::onSunSpecPowerLimit(5000, true);
  expect("SunSpec aktiviert APC {1, 500}",
         ok && wroteApc(1, 500) && gLive.ctrlApcEna && gLive.ctrlApcPct10 == 500);

  cfg.apcEnabled = false;
  cfg.apcPwrLmtPct10 = 1000;
  HitControl::applyConfig(cfg);
  resetWrites();
  ok = HitControl::applyAll();
  expect("Nach SunSpec-Limit deaktiviert applyAll() mit {0, 1000}",
         ok && wroteApc(0, 1000) && !gLive.ctrlApcEna && gLive.ctrlApcPct10 == 1000);

  // 8. Demo-Modus setzt kein echtes APC-Limit am HIT zurück
  gLive = LiveData{};
  cfg.demoMode = true;
  cfg.apcEnabled = true;
  cfg.apcPwrLmtPct10 = 500;
  HitControl::begin(cfg);
  resetWrites();
  ok = HitControl::applyAll();
  expect("Demo-Modus simuliert APC ohne Bus-Schreibvorgang",
         ok && multiWrites.empty() && gLive.ctrlApcEna && gLive.ctrlApcPct10 == 500);

  cfg.demoMode = false;
  cfg.apcEnabled = false;
  cfg.apcPwrLmtPct10 = 1000;
  HitControl::applyConfig(cfg);
  resetWrites();
  ok = HitControl::applyAll();
  expect("Verlassen des Demo-Modus schreibt kein APC-Reset an echten HIT",
         ok && singleAddrs.size() == 4 && multiWrites.empty());

  // 9. Zielwechsel des Wechselrichters setzt altes APC-Limit nicht am neuen Gerät zurück
  cfg.apcEnabled = true;
  cfg.apcPwrLmtPct10 = 500;
  HitControl::applyConfig(cfg);
  resetWrites();
  ok = HitControl::applyAll();
  expect("APC am ersten Ziel aktiviert", ok && wroteApc(1, 500));

  strlcpy(cfg.hitHost, "192.0.2.51", sizeof(cfg.hitHost));
  cfg.apcEnabled = false;
  cfg.apcPwrLmtPct10 = 1000;
  HitControl::applyConfig(cfg);
  resetWrites();
  ok = HitControl::applyAll();
  expect("Nach Zielwechsel kein APC-Reset am neuen Gerät",
         ok && singleAddrs.size() == 4 && multiWrites.empty());

  puts(failures ? "HitControl APC: FAIL" : "HitControl APC: OK");
  return failures ? 1 : 0;
}
