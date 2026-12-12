// Minimaler Arduino-Ersatz, damit Firmware-Module auf dem PC laufen (siehe tools/hitbus_rtu_test.cpp)
#pragma once
#include <algorithm>
#include <math.h>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <string>
#include <freertos/semphr.h>
#include <freertos/task.h>

using std::max;
using std::min;
using byte = uint8_t;

enum HostRadix { HEX = 16 };

inline size_t strlcpy(char *dst, const char *src, size_t n) {
  const size_t len = strlen(src);
  if (n) {
    const size_t c = len < n - 1 ? len : n - 1;
    memcpy(dst, src, c);
    dst[c] = 0;
  }
  return len;
}

struct String : std::string {
  using std::string::string;
  using std::string::operator=;
  using std::string::replace;
  String(const std::string &s) : std::string(s) {}
  String(std::string &&s) : std::string(std::move(s)) {}
  String(uint32_t value, HostRadix) {
    char buf[9];
    snprintf(buf, sizeof(buf), "%x", unsigned(value));
    assign(buf);
  }
  bool concat(const char *s) {
    append(s);
    return true;
  }
  String &operator=(const char *s) {
    assign(s ? s : "");
    return *this;
  }
  String substring(size_t from, size_t to) const { return substr(from, to - from); }
  void replace(const char *from, const char *to) {
    const size_t fromLen = strlen(from), toLen = strlen(to);
    if (!fromLen) return;
    for (size_t pos = 0; (pos = find(from, pos)) != npos; pos += toLen) {
      std::string::replace(pos, fromLen, to);
    }
  }
  String(double value, unsigned char decimals) {
    const int len = snprintf(nullptr, 0, "%.*f", decimals, value);
    if (len < 0) return;
    resize(size_t(len) + 1);
    snprintf(data(), size(), "%.*f", decimals, value);
    resize(size_t(len));
  }
};
inline String operator+(const String &s, uint16_t v) {
  return String(static_cast<const std::string &>(s) + std::to_string(v));
}

inline void configTzTime(const char *, const char *, const char *) {}

constexpr unsigned MALLOC_CAP_SPIRAM = 1, MALLOC_CAP_8BIT = 2;
inline void *heap_caps_calloc(size_t n, size_t size, unsigned) { return calloc(n, size); }
inline void *heap_caps_malloc(size_t size, unsigned) { return malloc(size); }
inline void heap_caps_free(void *ptr) { free(ptr); }

struct HostSerial {
  template <typename... Args> void printf(const char *, Args...) {}
  void println(const char *) {}
};
inline HostSerial Serial;

struct HostESP {
  unsigned restarts = 0;
  unsigned getFreeSketchSpace() const { return 0; }
  uint64_t getEfuseMac() const { return 0; }
  void restart() { ++restarts; }
};
inline HostESP ESP;

template <typename T> T constrain(T x, T low, T high) {
  return std::clamp(x, low, high);
}

inline uint32_t hostMillis = 0;
inline uint32_t millis() { return hostMillis; }

inline uint32_t micros() {
  static uint32_t t = 0;
  return t += 100;
}
inline void delay(uint32_t) {}
inline void delayMicroseconds(uint32_t) {}

constexpr uint32_t SERIAL_8N1 = 0;

// Nach jedem write() liegt die vom Test vorgegebene Antwort im Empfang; danach wie ein Timeout
struct HardwareSerial {
  std::deque<uint8_t> reply, rx;
  void begin(uint32_t, uint32_t, int, int) {}
  void end() {}
  void setTimeout(uint32_t) {}
  int available() { return int(rx.size()); }
  int read() {
    if (rx.empty()) return -1;
    const int b = rx.front();
    rx.pop_front();
    return b;
  }
  size_t write(const uint8_t *, size_t n) {
    rx = reply;
    return n;
  }
  void flush() {}
  size_t readBytes(uint8_t *buf, size_t n) {
    size_t got = 0;
    while (got < n && !rx.empty()) buf[got++] = uint8_t(read());
    return got;
  }
};
inline HardwareSerial Serial1;
