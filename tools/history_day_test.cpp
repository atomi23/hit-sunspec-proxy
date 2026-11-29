// Build: c++ -std=c++17 -Wall -Wextra -Werror -Itools/host_stubs -Iinclude -I.pio/libdeps/t-connect-pro/ArduinoJson/src tools/history_day_test.cpp src/History.cpp -Wl,--wrap=time -o /tmp/history_day_test
#include "AppConfig.h"
#include "History.h"
#include "LiveData.h"
#include <ctime>

namespace {
constexpr time_t slotBoundary = 1700000100;
constexpr int lastSlot = 287;
time_t now = slotBoundary - 1;

bool check(bool ok, const char *message) {
  if (!ok) fprintf(stderr, "%s\n", message);
  return ok;
}

bool checkGuard(const char *reader) {
  const bool ok = hostSemaphoreTakes == 1 && hostSemaphoreGives == 1;
  if (!ok) fprintf(stderr, "%s: expected one mutex take/give, got %u/%u\n",
                   reader, hostSemaphoreTakes, hostSemaphoreGives);
  return ok;
}
} // namespace

extern "C" time_t __wrap_time(time_t *out) {
  if (out) *out = now;
  return now;
}

AppConfig &ConfigStore::get() {
  static AppConfig config;
  return config;
}

int main() {
  History::begin();
  gLive.dataOrigin = DataOrigin::Native;
  gLive.pvW = 1234;
  hostMillis = 10000;
  History::loop();

  JsonDocument out;
  History::day(out);
  if (!check(out["pv"][lastSlot].as<int>() == 1234, "expected 1234 W in its own running slot"))
    return 1;

  now = slotBoundary;
  hostMillis += 1000;
  History::loop();
  hostSemaphoreTakes = hostSemaphoreGives = 0;
  History::day(out);
  if (!check(out["end"].as<time_t>() == slotBoundary, "expected the new slot timestamp"))
    return 1;
  bool ok = out["pv"][lastSlot].isNull();
  if (!ok) fprintf(stderr, "expected null in the new slot before the next sample, got %d W\n",
                   out["pv"][lastSlot].as<int>());
  ok = checkGuard("History::day()") && ok;

  hostSemaphoreTakes = hostSemaphoreGives = 0;
  JsonDocument bars;
  History::bars("day", 31, bars);
  ok = checkGuard("History::bars()") && ok;
  if (!ok) return 1;
  puts("History::day(): 1234 W in its own running slot, null after rollover before the next sample");
  puts("History::day() and History::bars(): one mutex take/give each");
}
