#pragma once
#include <cstddef>
#include <cstdint>

struct File {
  explicit operator bool() const { return false; }
  size_t size() const { return 0; }
  size_t read(uint8_t *, size_t) { return 0; }
  size_t write(const uint8_t *, size_t) { return 0; }
  void close() {}
};

struct HostLittleFS {
  bool begin(bool) { return false; }
  bool exists(const char *) { return false; }
  File open(const char *, const char *) { return {}; }
  bool rename(const char *, const char *) { return false; }
  bool remove(const char *) { return false; }
};
inline HostLittleFS LittleFS;
