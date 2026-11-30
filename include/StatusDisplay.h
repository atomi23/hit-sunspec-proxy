#pragma once
#include "DisplayFrame.h"
#include "AppConfig.h"
#include "LiveData.h"

namespace StatusDisplay {
  void begin(const AppConfig &cfg);
  void loop();
  void applyConfig(const AppConfig &cfg);
  void setKnxSwitch(bool on);
  void clearKnxSwitch();
  // Web-Live-Ansicht: Bildpuffer RGB565 (Byte-Reihenfolge wie am Panel: High-Byte zuerst), nullptr ohne Puffer
  DisplayFrame frame();
  void requestTap(); // wie Antippen; wird im loop() ausgeführt
}
