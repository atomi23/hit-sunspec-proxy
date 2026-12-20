#pragma once
#include "AppConfig.h"

namespace KnxIp {
  bool sourceAddressUpdateAllowed(const char *s, size_t len, const char *stored, bool enabled);
  void begin(const AppConfig &cfg);
  void applyConfig(const AppConfig &cfg);
  void loop();
  void publishNow();
  bool ok();
}
