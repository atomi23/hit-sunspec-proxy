#pragma once
#include <Arduino.h>

struct MD5Builder {
  void begin() {}
  void add(const char *) {}
  void calculate() {}
  String toString() { return "test-hash"; }
};
