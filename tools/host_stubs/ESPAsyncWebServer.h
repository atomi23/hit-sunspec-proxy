#pragma once

class AsyncWebServerResponse {
public:
  void addHeader(const char *, const char *) {}
};

class AsyncWebServerRequest {
public:
  template <typename F> AsyncWebServerResponse *beginChunkedResponse(const char *, F) {
    return &response;
  }
  void send(int, const char *, const char *) {}
  void send(AsyncWebServerResponse *) {}

private:
  AsyncWebServerResponse response;
};
