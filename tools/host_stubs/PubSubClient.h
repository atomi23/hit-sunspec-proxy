#pragma once
#include <WiFi.h>
#include <vector>

class PubSubClient {
public:
  struct Publish {
    std::string topic, payload;
    bool accepted;
  };
  static inline std::vector<Publish> publishes;
  static inline std::string failNextTopic;
  static inline bool online = false;
  static inline unsigned connections = 0;

  explicit PubSubClient(WiFiClient &) {}
  void setServer(const char *, uint16_t) {}
  void setBufferSize(uint16_t) {}
  void setCallback(void (*)(char *, byte *, unsigned int)) {}
  bool connected() const { return online; }
  bool connect(const char *, const char *, uint8_t, bool, const char *) {
    ++connections;
    return online = true;
  }
  bool connect(const char *id, const char *, const char *, const char *willTopic,
               uint8_t qos, bool retain, const char *willMessage) {
    return connect(id, willTopic, qos, retain, willMessage);
  }
  void disconnect() { online = false; }
  void subscribe(const char *) {}
  void loop() {}
  bool publish(const char *topic, const char *payload, bool) {
    const bool fail = failNextTopic == topic;
    if (fail) failNextTopic.clear();
    publishes.push_back({topic, payload, online && !fail});
    return publishes.back().accepted;
  }
};
