// Build: g++ -std=c++17 -Wall -Wextra -Werror -DPROXY_VERSION='"host-test"' -Itools/host_stubs -Iinclude tools/sunspec_wmaxlim_test.cpp src/SunSpecServer.cpp src/SunSpecMap.cpp -o /tmp/sunspec_wmaxlim_test && /tmp/sunspec_wmaxlim_test
#include "DebugLog.h"
#include "HitControl.h"
#include "SunSpecMap.h"
#include "SunSpecServer.h"
#include <WiFi.h>

AppConfig &ConfigStore::get() {
  static AppConfig cfg;
  return cfg;
}
void DebugLog::add(uint8_t, uint16_t, uint16_t, const char *) {}
bool HitControl::onSunSpecPowerLimit(uint16_t, bool) { return true; }

namespace {
constexpr uint8_t WMAX_PCT = 233;
constexpr uint8_t WMAX_ENA = 237;
constexpr uint8_t REGISTER_COUNT = WMAX_ENA - WMAX_PCT + 1;
int failures = 0;

std::deque<uint8_t> request(WiFiClient &client, uint8_t fc, uint8_t addr, uint16_t value) {
  auto &socket = *client.socket;
  socket.rx = {0, 1, 0, 0, 0, 6, 1, fc, 0, addr, uint8_t(value >> 8), uint8_t(value)};
  socket.tx.clear();
  SunSpecServer::loop();
  return socket.tx;
}

void writeRegister(WiFiClient &client, uint8_t addr, uint16_t value) {
  const std::deque<uint8_t> expected = {
      0, 1, 0, 0, 0, 6, 1, 6, 0, addr, uint8_t(value >> 8), uint8_t(value)};
  if (request(client, 6, addr, value) == expected) return;
  std::printf("FAIL: invalid FC6 response for register %u\n", unsigned(addr));
  ++failures;
}

void expectLimit(const char *stage, uint16_t pct, uint16_t ena, uint16_t expectedPct, uint16_t expectedEna) {
  const bool ok = pct == expectedPct && ena == expectedEna;
  std::printf("%s: %s: WMaxLimPct=%u WMaxLimPct_Ena=%u (expected %u/%u)\n",
              ok ? "PASS" : "FAIL", stage, unsigned(pct), unsigned(ena),
              unsigned(expectedPct), unsigned(expectedEna));
  if (!ok) ++failures;
}

void expectRead(WiFiClient &client, const char *stage, uint16_t pct, uint16_t ena) {
  const auto reply = request(client, 3, WMAX_PCT, REGISTER_COUNT);
  const uint8_t header[] = {0, 1, 0, 0, 0, 3 + 2 * REGISTER_COUNT, 1, 3, 2 * REGISTER_COUNT};
  if (reply.size() != sizeof(header) + 2 * REGISTER_COUNT ||
      !std::equal(std::begin(header), std::end(header), reply.begin())) {
    std::printf("FAIL: %s: invalid FC3 response\n", stage);
    ++failures;
    return;
  }
  const auto reg = [&](uint8_t addr) {
    const size_t i = sizeof(header) + 2 * (addr - WMAX_PCT);
    return uint16_t((uint16_t(reply[i]) << 8) | reply[i + 1]);
  };
  expectLimit(stage, reg(WMAX_PCT), reg(WMAX_ENA), pct, ena);
}

void expectRebuildAt(uint32_t time) {
  if (gLive.lastMapMs != time) {
    std::printf("FAIL: expected last rebuild at %lu ms, got %lu ms\n",
                static_cast<unsigned long>(time), static_cast<unsigned long>(gLive.lastMapMs));
    ++failures;
  }
}
} // namespace

int main() {
  AppConfig cfg;
  SunSpecServer::begin(cfg);
  WiFiClient client{std::make_shared<WiFiClient::Socket>()};
  WiFiServer::incoming[cfg.sunspecPort].push_back(client);
  expectRead(client, "Startup default", 10000, 0);

  writeRegister(client, WMAX_PCT, 0);
  writeRegister(client, WMAX_ENA, 1);
  hostMillis = 1999;
  expectRead(client, "Enabled 0% before rebuild", 0, 1);
  expectRebuildAt(0);
  hostMillis = 2000;
  expectRead(client, "Enabled 0% after rebuild", 0, 1);
  expectRebuildAt(2000);

  uint16_t regs[512];
  SunSpecMap::build(regs, 512, gLive, cfg);
  expectLimit("Enabled 0% in map builder", regs[WMAX_PCT], regs[WMAX_ENA], 0, 1);

  writeRegister(client, WMAX_PCT, 5000);
  hostMillis = 3999;
  expectRead(client, "Enabled 50% before rebuild", 5000, 1);
  expectRebuildAt(2000);
  hostMillis = 4000;
  expectRead(client, "Enabled 50% after rebuild", 5000, 1);
  expectRebuildAt(4000);
  return failures ? 1 : 0;
}
