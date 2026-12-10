#pragma once
#include <Arduino.h>
#include <functional>
#include <map>

enum WebRequestMethod { HTTP_GET, HTTP_POST };

class AsyncWebParameter {
public:
  String value() const { return "RESET"; }
};

class AsyncWebServerResponse {
public:
  void addHeader(const char *, const char *) {}
};

class AsyncWebServerRequest {
public:
  int status = 0;
  std::string body;
  std::function<void()> disconnect;

  template <typename F> AsyncWebServerResponse *beginChunkedResponse(const char *, F) {
    return &response;
  }
  void send(int code, const char *, const String &data) {
    status = code;
    body = data;
  }
  void send(AsyncWebServerResponse *) {}
  void onDisconnect(std::function<void()> callback) { disconnect = std::move(callback); }
  const AsyncWebParameter *getParam(const char *, bool) const { return nullptr; }

private:
  AsyncWebServerResponse response;
};

class AsyncWebServer {
public:
  struct Route {
    std::function<void(AsyncWebServerRequest *)> request;
    std::function<void(AsyncWebServerRequest *, String, size_t, uint8_t *, size_t, bool)> upload;
  };
  void on(const char *path, WebRequestMethod method, decltype(Route::request) request,
          decltype(Route::upload) upload = {}) {
    routes[{path, method}] = {std::move(request), std::move(upload)};
  }
  std::map<std::pair<std::string, WebRequestMethod>, Route> routes;
};
