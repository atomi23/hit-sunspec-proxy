#pragma once
#include <Arduino.h>
#include <vector>

struct IPAddress {
  IPAddress(uint8_t, uint8_t, uint8_t, uint8_t) {}
};

struct WiFiUDP {
  static inline std::vector<uint8_t> sent;

  bool beginMulticast(IPAddress, uint16_t) { return true; }
  bool begin(uint16_t) { return true; }
  void stop() {}
  bool beginPacket(IPAddress, uint16_t) { return true; }
  size_t write(const uint8_t *p, size_t n) {
    sent.assign(p, p + n);
    return n;
  }
  int endPacket() { return 1; }
  int parsePacket() { return 0; }
  int read(uint8_t *, size_t) { return 0; }
  void clear() {}
};
