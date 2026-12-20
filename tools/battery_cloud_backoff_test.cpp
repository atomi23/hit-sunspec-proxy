// Build: g++ -std=c++17 -Wall -Wextra -Werror -Itools/host_stubs -Iinclude -I.pio/libdeps/t-connect-pro/ArduinoJson/src tools/battery_cloud_backoff_test.cpp -o /tmp/battery_cloud_backoff_test && /tmp/battery_cloud_backoff_test
#include <WiFi.h>
#include <cmath>
#include <vector>

namespace {
constexpr int WL_CONNECTED = 3;

struct {
  int status() const { return WL_CONNECTED; }
} WiFi;
} // namespace

// uiText() liefert den Text zur Laufzeit; Ubuntus g++ warnt dafür standardmäßig (-Wformat-security)
#pragma GCC diagnostic ignored "-Wformat-security"
#include "../src/BatteryCloud.cpp"

AppConfig &ConfigStore::get() {
  static AppConfig cfg;
  return cfg;
}
void EventLog::add(char, const char *, const char *, ...) {}
void BatteryData::updateCloud(const BatteryCloudData &) {}
void BatteryData::setCloudError(const char *) {}
bool dynessSignSelftest() { return true; }

namespace {
struct ScriptedDriver : BatteryCloudDriver {
  std::vector<CloudResult> script;
  std::vector<uint32_t> pollAt;
  CloudResult poll(const AppConfig &, BatteryCloudData &io, String &) override {
    pollAt.push_back(millis());
    const CloudResult r = script[pollAt.size() - 1];
    if (r == CloudResult::Data || r == CloudResult::DataMore) io.valid = true;
    return r;
  }
  void reset() override {}
};
ScriptedDriver driver;
} // namespace

BatteryCloudDriver &dynessDriver() { return driver; }

int main() {
  AppConfig &cfg = ConfigStore::get();
  cfg.batEnabled = true;
  cfg.batCloud = BatteryCloudType::Dyness;
  strlcpy(cfg.batCloudAppId, "app", sizeof(cfg.batCloudAppId));
  strlcpy(cfg.batCloudSecret, "secret", sizeof(cfg.batCloudSecret));
  cfg.batCloudPollS = BAT_CLOUD_MIN_S;
  gLive.ethOk = true;

  using R = CloudResult;
  driver.script = {R::Data, R::RateLimited, R::RateLimited, R::Data, R::Data, R::Data};
  hostMillis = 1;
  BatteryCloud::reset();
  while (driver.pollAt.size() < driver.script.size()) {
    BatteryCloud::step(cfg);
    hostMillis += 250;
  }

  const uint32_t interval = BAT_CLOUD_MIN_S * 1000UL;
  const char *names[] = {"Data", "429", "429", "Data", "Data", "Data"};
  int failures = 0;
  for (size_t i = 1; i < driver.pollAt.size(); i++) {
    const uint32_t gap = driver.pollAt[i] - driver.pollAt[i - 1];
    // nach einer 429 wartet der Abruf länger; nach Daten wieder das eingestellte Intervall
    const bool afterData = driver.script[i - 1] == R::Data;
    const bool pass = !afterData || (gap >= interval && gap < interval + 1000);
    printf("poll %zu after %-4s: gap %6.1f s%s\n", i, names[i - 1], gap / 1000.0,
           afterData ? (pass ? "  OK" : "  FAIL (expected configured interval)") : "");
    if (!pass) failures++;
  }
  printf("configured interval %u s: %s\n", unsigned(interval / 1000), failures ? "FAIL" : "OK");
  return failures ? 1 : 0;
}
