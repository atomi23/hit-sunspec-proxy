#pragma once

struct NetworkClientSecure {
  void setCACert(const char *) {}
  void setHandshakeTimeout(int) {}
  void setTimeout(int) {}
};
