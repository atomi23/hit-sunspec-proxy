// Build: g++ -std=c++17 -Wall -Wextra -Werror -Itools/cloud_test_stubs -Itools/host_stubs -Iinclude -I.pio/libdeps/t-connect-pro/ArduinoJson/src tools/hoy_cloud_test.cpp -o /tmp/hoy_cloud_test && /tmp/hoy_cloud_test
#include <ArduinoJson.h>
#include <WiFi.h>
#include <cassert>
#include <cmath>

using std::isnan;

namespace {
constexpr int WL_CONNECTED = 3;
struct { int status() const { return WL_CONNECTED; } } WiFi;
struct CloudSerial : HostSerial { void println(const String &) {} } cloudSerial;
void serializeJson(const JsonDocument &doc, String &out) {
  ArduinoJson::serializeJson(doc, static_cast<std::string &>(out));
}
template <typename... Args>
auto deserializeJson(JsonDocument &doc, const String &in, Args... args) {
  return ArduinoJson::deserializeJson(doc, in.c_str(), args...);
}
}

#define PROGMEM
#define Serial cloudSerial
#pragma GCC diagnostic ignored "-Wformat-security"
#include "../src/HoyCloud.cpp"
#undef Serial

AppConfig &ConfigStore::get() {
  static AppConfig cfg;
  return cfg;
}
void EventLog::add(char, const char *, const char *, ...) {}
void BatteryCloud::step(const AppConfig &) {}
void BatteryCloud::reset() {}
int xTaskCreatePinnedToCore(void (*)(void *), const char *, uint32_t, void *, int, TaskHandle_t *, int) {
  return pdPASS;
}

namespace {
AppConfig battery;
uint32_t hoyId;
unsigned hoyCalls, dynCalls;
}

int HTTPClient::POST(const String &body) {
  ++hoyCalls;
  assert(body.find("test-hoy") != String::npos);
  String msg, station;
  assert(HoyCloud::testState(hoyId, msg, station) == 1);
  assert(HoyCloud::startTest(HoyCloud::Test::Battery, battery) == 0);
  return 200;
}

bool dynessTest(const AppConfig &cfg, String &msg) {
  ++dynCalls;
  assert(strcmp(cfg.batCloudAppId, "test-dyn") == 0);
  msg = "Dyness device";
  return true;
}

int main() {
  using HoyCloud::Test;
  AppConfig hoy;
  hoy.uiLang = UiLang::En;
  strlcpy(hoy.cloudUser, "test-hoy", sizeof(hoy.cloudUser));
  strlcpy(hoy.cloudPass, "dummy", sizeof(hoy.cloudPass));
  strlcpy(hoy.cloudStationId, "12345", sizeof(hoy.cloudStationId));
  battery.batCloud = BatteryCloudType::Dyness;
  strlcpy(battery.batCloudAppId, "test-dyn", sizeof(battery.batCloudAppId));

  HoyCloud::begin(AppConfig{});
  hoyId = HoyCloud::startTest(Test::Hoymiles, hoy);
  assert(hoyId != 0);
  assert(HoyCloud::startTest(Test::Battery, battery) == 0);

  runTest();
  String msg, station;
  assert(HoyCloud::testState(hoyId, msg, station) == 2);
  assert(msg == "Signed in, plant 12345" && station == "12345");
  assert(hoyCalls == 1 && dynCalls == 0);
  assert(HoyCloud::testState(hoyId + 1, msg, station) == 0);

  const uint32_t dynId = HoyCloud::startTest(Test::Battery, battery);
  assert(dynId != 0 && dynId != hoyId);
  assert(HoyCloud::testState(hoyId, msg, station) == 0);
  assert(HoyCloud::testState(dynId, msg, station) == 1);
  assert(msg.empty() && station.empty());
  runTest();
  assert(HoyCloud::testState(dynId, msg, station) == 2);
  assert(msg == "Dyness device" && station.empty());
  assert(HoyCloud::testState(hoyId, msg, station) == 0);
  assert(hoyCalls == 1 && dynCalls == 1);
  puts("Cloud dispatch: overlap rejected while queued and running; results belong to their request IDs");
}
