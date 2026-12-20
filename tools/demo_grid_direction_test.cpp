// Build: g++ -std=c++17 -Wall -Wextra -Werror -Itools/host_stubs -Iinclude -I.pio/libdeps/t-connect-pro/ArduinoJson/src tools/demo_grid_direction_test.cpp -o /tmp/demo_grid_direction_test
#include <WiFi.h>
#include <cmath>

namespace {
int constrain(uint16_t value, int low, int high) { return std::clamp(int(value), low, high); }

enum wifi_mode_t { WIFI_OFF, WIFI_STA, WIFI_AP_STA };
constexpr int WL_CONNECTED = 3;

struct {
  wifi_mode_t getMode() const { return WIFI_OFF; }
  int status() const { return 0; }
  uint32_t localIP() const { return 0; }
} WiFi;
} // namespace

#include "../src/HitClient.cpp"

AppConfig &ConfigStore::get() {
  static AppConfig cfg;
  return cfg;
}

bool HitBus::readInput(uint16_t, uint16_t, uint16_t *) { abort(); }
bool HitBus::readHolding(uint16_t, uint16_t, uint16_t *) { abort(); }
const char *HitBus::lastError() { return ""; }
void EventLog::add(char, const char *, const char *, ...) {}
void BatteryData::updateHit(const BatteryHit &) {}
void BatteryData::updatePacks(const BatteryPack *, uint8_t) {}
bool decodeHitBattery(const uint16_t *, BatteryHit &) { abort(); }
void decodeHitPack(const uint16_t *, BatteryPack &) { abort(); }
int xTaskCreatePinnedToCore(void (*)(void *), const char *, uint32_t, void *, int, TaskHandle_t *, int) {
  return pdPASS;
}

static bool checkDemo(uint32_t atMs, const char *label, int32_t expectedGrid) {
  hostMillis = atMs;
  const bool polled = pollOnce();
  const int32_t house = max<int32_t>(0, gLive.pvW + gLive.batW + gLive.gridW);
  const int32_t phases = gLive.gridW1 + gLive.gridW2 + gLive.gridW3;
  const bool pass = polled && gLive.dataOrigin == DataOrigin::Demo &&
                    gLive.gridW == expectedGrid && house == 1200 &&
                    phases == gLive.gridW && gLive.tasmotaPowerW == gLive.gridW;
  printf("%s: %s (PV %d W, battery %d W, grid %d W; expected %d W, home %d W; expected 1200 W)\n",
         label, pass ? "OK" : "FAIL", gLive.pvW, gLive.batW, gLive.gridW, expectedGrid, house);
  return pass;
}

int main() {
  AppConfig cfg;
  cfg.demoMode = true;
  HitClient::begin(cfg);
  const bool exports = checkDemo(30000, "Solar surplus exports", -4192);
  const bool imports = checkDemo(0, "Solar deficit imports", 400);
  return exports && imports ? 0 : 1;
}
