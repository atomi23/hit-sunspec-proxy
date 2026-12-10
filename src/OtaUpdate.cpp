#include "OtaUpdate.h"
#include "LiveData.h"
#include <Update.h>
#include "AppConfig.h"
#include "EventLog.h"
#include "HttpsServer.h"
#include "WebConfig.h"
#include "WebAssets.h"

namespace {
portMUX_TYPE otaMux = portMUX_INITIALIZER_UNLOCKED;
bool busy = false;
bool rebootPending = false;
bool restarting = false;
bool uploadOk = false;
bool factoryPending = false;
uint32_t rebootAt = 0;
char errBuf[96] = "";
size_t written = 0;
// Request, der gerade flasht. Andere Uploads (auch nicht angemeldete Folge-Stücke) dürfen nicht hineinschreiben.
AsyncWebServerRequest *owner = nullptr;

bool claimUpload() {
  portENTER_CRITICAL(&otaMux);
  const bool claimed = !busy && !restarting;
  if (claimed) busy = true;
  portEXIT_CRITICAL(&otaMux);
  return claimed;
}

void releaseUpload() {
  owner = nullptr;
  portENTER_CRITICAL(&otaMux);
  busy = false;
  portEXIT_CRITICAL(&otaMux);
}

bool scheduleReboot(const char *status, bool manual = false) {
  const uint32_t deadline = millis() + 1000;
  portENTER_CRITICAL(&otaMux);
  const bool accepted = !restarting && (!manual || !busy);
  if (accepted) {
    strlcpy(gLive.status, status, sizeof(gLive.status));
    rebootAt = deadline;
    rebootPending = true;
  }
  portEXIT_CRITICAL(&otaMux);
  return accepted;
}

} // namespace

namespace OtaUpdate {

bool inProgress() {
  portENTER_CRITICAL(&otaMux);
  const bool active = busy;
  portEXIT_CRITICAL(&otaMux);
  return active;
}

void restartSoon() {
  scheduleReboot("Neustart");
}
const char *lastError() { return errBuf; }

void registerRoutes(AsyncWebServer &server, bool (*requireAuth)(AsyncWebServerRequest *)) {
  server.on("/ota", HTTP_GET, [requireAuth](AsyncWebServerRequest *req) {
    if (!requireAuth(req)) return;
    WebConfig::sendPage(req, WebAssets::OTA_HTML);
  });

  server.on("/api/restart", HTTP_POST, [requireAuth](AsyncWebServerRequest *req) {
    if (!requireAuth(req)) return;
    if (!scheduleReboot("Neustart", true)) {
      req->send(409, "application/json", ConfigStore::uiText(
          "{\"ok\":false,\"error\":\"Während eines Firmware-Updates ist kein Neustart möglich.\"}",
          "{\"ok\":false,\"error\":\"Cannot restart during a firmware update.\"}"));
      return;
    }
    req->send(200, "application/json", "{\"ok\":true}");
  });

  server.on("/api/factory-reset", HTTP_POST, [requireAuth](AsyncWebServerRequest *req) {
    if (!requireAuth(req)) return;
    const AsyncWebParameter *p = req->getParam("confirm", true);
    if (!p || p->value() != "RESET") {
      req->send(400, "application/json", "{\"ok\":false,\"error\":\"confirm\"}");
      return;
    }
    portENTER_CRITICAL(&otaMux);
    factoryPending = true;
    portEXIT_CRITICAL(&otaMux);
    req->send(200, "application/json", "{\"ok\":true}");
  });

  server.on(
      "/api/ota", HTTP_POST,
      [requireAuth](AsyncWebServerRequest *req) {
        if (!requireAuth(req)) return;
        if (req != owner) {
          req->send(409, "application/json", ConfigStore::uiText(
              "{\"ok\":false,\"error\":\"Ein anderes Update läuft oder du bist nicht angemeldet.\"}",
              "{\"ok\":false,\"error\":\"Another update is running or you are not signed in.\"}"));
          return;
        }
        if (!uploadOk || Update.hasError() || errBuf[0]) {
          String e = errBuf[0] ? String(errBuf) : String(Update.errorString());
          if (!e.length()) e = ConfigStore::uiText("Update fehlgeschlagen", "Update failed");
          // JSON escape grob
          e.replace("\"", "'");
          if (Update.isRunning()) Update.abort();
          releaseUpload();
          req->send(500, "application/json", String("{\"ok\":false,\"error\":\"") + e + "\"}");
          return;
        }
        req->send(200, "application/json", "{\"ok\":true,\"reboot\":true}");
        scheduleReboot("OTA OK reboot");
        releaseUpload();
      },
      [requireAuth](AsyncWebServerRequest *req, String filename, size_t index, uint8_t *data, size_t len, bool final) {
        if (index == 0) {
          if (!requireAuth(req)) return;
          if (owner != req && !claimUpload()) return;
          owner = req;
          // Verbindung weg, bevor das Bild fertig ist: Flash-Vorgang verwerfen und freigeben
          req->onDisconnect([req]() {
            if (owner != req) return;
            if (Update.isRunning()) Update.abort();
            releaseUpload();
          });
          errBuf[0] = '\0';
          uploadOk = false;
          written = 0;
          strlcpy(gLive.status, "OTA flash…", sizeof(gLive.status));

          // Abgebrochener Upload (VPN/Timeout) lässt Update sonst mit „No Error“ hängen
          if (Update.isRunning()) Update.abort();

          // Multipart: Content-Length ≠ Bin-Größe → UNKNOWN
          if (!Update.begin(UPDATE_SIZE_UNKNOWN, U_FLASH)) {
            const char *why = Update.errorString();
            if (!why || !why[0] || strcmp(why, "No Error") == 0) why = ConfigStore::uiText(
                "OTA-Slot belegt — Gerät neu starten und erneut versuchen",
                "OTA slot busy — restart the device and try again");
            snprintf(errBuf, sizeof(errBuf), "begin: %s", why);
            return;
          }
          Serial.printf("OTA begin %s freeSketch=%u\n", filename.c_str(), (unsigned)ESP.getFreeSketchSpace());
        }

        if (req != owner || errBuf[0]) return;

        if (len) {
          if (Update.write(data, len) != len) {
            snprintf(errBuf, sizeof(errBuf), "write@%u: %s", (unsigned)written, Update.errorString());
            return;
          }
          written += len;
        }

        if (final) {
          if (!Update.end(true)) {
            snprintf(errBuf, sizeof(errBuf), "end: %s", Update.errorString());
            uploadOk = false;
            return;
          }
          uploadOk = true;
          Serial.printf("OTA OK %u bytes\n", (unsigned)written);
          EventLog::add('I', "OTA", ConfigStore::uiText("Firmware übertragen (%u Bytes), Neustart folgt",
                                                       "Firmware uploaded (%u bytes); restarting"), (unsigned)written);
        }
      });
}

void loop() {
  const uint32_t now = millis();
  portENTER_CRITICAL(&otaMux);
  const bool reset = !busy && !restarting && factoryPending;
  const bool reboot = !busy && !restarting && rebootPending && int32_t(now - rebootAt) >= 0;
  if (reset || reboot) restarting = true;
  portEXIT_CRITICAL(&otaMux);
  if (reset) {
    delay(500);
    Serial.println("Werksreset");
    ConfigStore::factoryReset();
    HttpsServer::forget();
    ESP.restart();
    return;
  }
  if (!reboot) return;
  Serial.println("OTA reboot now");
  ESP.restart();
}

} // namespace OtaUpdate
