#pragma once
#include <Arduino.h>

constexpr size_t UPDATE_SIZE_UNKNOWN = -1;
constexpr int U_FLASH = 0;

struct HostUpdate {
  bool running = false;
  bool fail = false;
  bool begin(size_t, int) { return running = true; }
  bool isRunning() const { return running; }
  bool hasError() const { return fail; }
  const char *errorString() const { return fail ? "test flash error" : "No Error"; }
  size_t write(const uint8_t *, size_t len) { return len; }
  bool end(bool) { running = false; return !fail; }
  void abort() { running = false; }
};
inline HostUpdate Update;
