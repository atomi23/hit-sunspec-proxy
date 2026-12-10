// Build: g++ -std=c++17 -Wall -Wextra -Werror -Itools/ota_test_stubs -Itools/host_stubs -Iinclude tools/ota_restart_test.cpp -o /tmp/ota_restart_test
// Run once per simulated boot: /tmp/ota_restart_test {busy|pending|success|failure|abort}
#include <Update.h>

#pragma GCC diagnostic ignored "-Wformat-security"
#include "../src/OtaUpdate.cpp"

namespace {
AppConfig config;

void check(bool condition, const char *message) {
  if (condition) return;
  fprintf(stderr, "FAIL: %s\n", message);
  exit(1);
}
}

AppConfig &ConfigStore::get() { return config; }
void ConfigStore::factoryReset() {}
void EventLog::add(char, const char *, const char *, ...) {}
void HttpsServer::forget() {}
void WebConfig::sendGzip(AsyncWebServerRequest *, const char *, const uint8_t *, size_t) {}

int main(int argc, char **argv) {
  check(argc == 2, "specify busy, pending, success, failure or abort");
  const std::string mode = argv[1];
  AsyncWebServer server;
  OtaUpdate::registerRoutes(server, [](AsyncWebServerRequest *) { return true; });
  const auto &restart = server.routes.at({"/api/restart", HTTP_POST}).request;
  const auto &ota = server.routes.at({"/api/ota", HTTP_POST});
  const auto requestRestart = [&]() {
    AsyncWebServerRequest request;
    restart(&request);
    return request;
  };

  if (mode == "pending") {
    check(requestRestart().status == 200, "manual restart is accepted before an upload");
  }
  AsyncWebServerRequest upload;
  uint8_t chunk = 0;
  ota.upload(&upload, "firmware.bin", 0, &chunk, 1, false);
  check(OtaUpdate::inProgress(), "the first chunk owns the OTA slot");

  if (mode == "busy") {
    const auto de = requestRestart();
    config.uiLang = UiLang::En;
    const auto en = requestRestart();
    hostMillis = 1000;
    OtaUpdate::loop();
    printf("Active upload: DE HTTP %d; EN HTTP %d; reboots: %u\n", de.status, en.status, ESP.restarts);
    check(de.status == 409 && en.status == 409, "manual restart must return HTTP 409 during OTA");
    check(de.body.find("Update") != String::npos && en.body.find("update") != String::npos &&
          de.body != en.body, "busy response is localized");
    check(ESP.restarts == 0, "a rejected restart must not reboot");
    upload.disconnect();
    OtaUpdate::loop();
    check(ESP.restarts == 0, "a rejected restart must not be queued for after OTA");
  } else if (mode == "pending") {
    hostMillis = 1000;
    OtaUpdate::loop();
    printf("Manual restart queued before upload: reboots during upload: %u\n", ESP.restarts);
    check(ESP.restarts == 0, "an already scheduled restart must not interrupt OTA");
    upload.disconnect();
    OtaUpdate::loop();
    check(ESP.restarts == 1, "the already scheduled restart can run after OTA ends");
  } else {
    if (mode == "abort") {
      upload.disconnect();
      check(!Update.isRunning(), "disconnect aborts the flash");
    } else {
      check(mode == "success" || mode == "failure", "unknown test mode");
      Update.fail = mode == "failure";
      ota.upload(&upload, "firmware.bin", 1, &chunk, 1, true);
      ota.request(&upload);
      check(upload.status == (Update.fail ? 500 : 200), "upload response status");
    }
    check(!OtaUpdate::inProgress(), "completed/aborted request releases the OTA slot");
    if (mode != "success") {
      hostMillis = 1000;
      OtaUpdate::loop();
      check(ESP.restarts == 0, "failed or aborted upload must not reboot automatically");
      check(requestRestart().status == 200, "manual restart is accepted after failed/aborted OTA");
    }
    hostMillis += 999;
    OtaUpdate::loop();
    check(ESP.restarts == 0, "reboot waits for response to be sent");
    ++hostMillis;
    OtaUpdate::loop();
    check(ESP.restarts == 1, "reboot runs at deadline");
  }
  printf("PASS: %s\n", mode.c_str());
}
