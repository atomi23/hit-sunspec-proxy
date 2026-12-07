#pragma once
#include "AppConfig.h"

namespace KnxIp {
  bool validSourceAddress(const char *s, size_t len);
  void begin(const AppConfig &cfg);
  void applyConfig(const AppConfig &cfg);
  void loop();
  void publishNow();
  bool ok();
}
