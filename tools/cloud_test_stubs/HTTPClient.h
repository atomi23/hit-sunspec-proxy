#pragma once
#include <Arduino.h>

struct HTTPClient {
  bool begin(class NetworkClientSecure &, const String &) { return true; }
  void setConnectTimeout(int) {}
  void setTimeout(int) {}
  void addHeader(const char *, const char *) {}
  int POST(const String &body);
  String getString() { return R"({"data":{"token":"test-token"}})"; }
  void end() {}
};
