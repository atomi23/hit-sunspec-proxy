// Build: g++ -std=c++17 -Wall -Wextra -Werror -fsigned-char -DPROXY_VERSION='"host-test"' -Itools/host_stubs -Iinclude tools/sunspec_putstr_test.cpp src/SunSpecMap.cpp -o /tmp/sunspec_putstr_test
#include "SunSpecMap.h"
#include <cstdio>
#include <cstring>

int main() {
  AppConfig cfg{};
  cfg.tasmotaMeterSpoof = true;
  LiveData live{};
  live.tasmotaOk = true;
  std::strcpy(live.tasmotaSensorKey, u8"Zähler");

  uint16_t regs[512];
  SunSpecMap::build(regs, 512, live, cfg);

  constexpr int model = 370;
  if (regs[model] != 203) {
    std::fprintf(stderr, "Expected Model 203, got %u\n", unsigned(regs[model]));
    return 1;
  }
  constexpr int name = model + 90;
  constexpr uint16_t expected[] = {0x5ac3, 0xa468, 0x6c65, 0x7200, 0, 0, 0, 0};
  for (size_t i = 0; i < sizeof(expected) / sizeof(expected[0]); ++i) {
    if (regs[name + i] != expected[i]) {
      std::fprintf(stderr, "Model 203 name register %zu: expected %04x, got %04x\n",
                   i, unsigned(expected[i]), unsigned(regs[name + i]));
      return 1;
    }
  }
  std::puts("Model 203 UTF-8 name registers: 5ac3 a468 6c65 7200 (zero-padded)");
}
