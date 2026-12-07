// Build: g++ -std=c++17 -Wall -Wextra -Werror -Itools/host_stubs -Iinclude -Isrc -I.pio/libdeps/wt32-eth01/ArduinoJson/src tools/knx_pa_test.cpp -o /tmp/knx_pa_test && /tmp/knx_pa_test
#include <cmath>
#include "KnxIp.cpp"

void StatusDisplay::clearKnxSwitch() {}
void StatusDisplay::setKnxSwitch(bool) {}
void BleLed::setPower(bool) {}
void BleLed::setBrightness(uint8_t) {}
void BleLed::setColor(uint8_t, uint8_t, uint8_t) {}
BatteryInfo BatteryData::snapshot() { return {}; }
BatteryMerged mergeBattery(const BatteryInfo &, uint32_t, uint32_t) { return {}; }

int main() {
  struct Case {
    const char *address;
    int expected;
  };
  const Case cases[] = {
    {"", 0xfffe}, {"0.0.0", 0}, {"15.15.255", 0xffff}, {"1.1.240", 0x11f0},
    {"01.01.001", 0x1101}, {"001.001.001", 0x1101}, {"00015.00015.255", 0xffff},
    {"001.001.0256", -1}, {"1.1.300", -1}, {"1.1.1x", -1}, {"1.1.240.5", -1},
    {"1.1", -1}, {"16.1.1", -1}, {"1.16.1", -1}, {"1.1.256", -1},
    {"1.1.-1", -1}, {"1.1.+1", -1}, {" 1.1.1", -1}, {"1.1.1 ", -1}, {"1.1.4294967297", -1},
  };
  AppConfig cfg;
  cfg.knxEnabled = true;
  cfg.knxCh[KNX_PV_W].ena = true;
  strlcpy(cfg.knxCh[KNX_PV_W].ga, "1/1/1", sizeof(cfg.knxCh[KNX_PV_W].ga));
  KnxIp::begin(cfg);
  int failures = 0;
  for (const auto &test : cases) {
    uint16_t address = 0;
    const int parsed = parsePa(test.address, address) ? address : -1;
    if (parsed != test.expected) {
      printf("parsePa(\"%s\"): got %d, expected %d\n", test.address, parsed, test.expected);
      ++failures;
    }
    strlcpy(cfg.knxPa, test.address, sizeof(cfg.knxPa));
    KnxIp::applyConfig(cfg);
    WiFiUDP::sent.clear();
    KnxIp::publishNow();
    const int sent = WiFiUDP::sent.size() >= 12 ? KnxDisplayTelegram::readWord(&WiFiUDP::sent[10]) : -1;
    if (sent != test.expected) {
      printf("publish with \"%s\": source %d, expected %d\n", test.address, sent, test.expected);
      ++failures;
    }
  }
  if (!KnxIp::validSourceAddress("001.001.001", 11) ||
      KnxIp::validSourceAddress("1.1.1\0tail", 10) ||
      KnxIp::validSourceAddress("000015.00015.255", 16) ||
      KnxIp::validSourceAddress("1.1.240.5", 9)) {
    puts("Invalid persisted KNX source address validation result");
    ++failures;
  }
  if (failures) return 1;
  puts("KNX PA parser and telegram source: all cases passed");
}
