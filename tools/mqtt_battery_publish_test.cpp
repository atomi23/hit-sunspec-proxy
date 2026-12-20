// Build: g++ -std=c++17 -Wall -Wextra -Werror -DPROXY_VERSION='"host-test"' -DARDUINOJSON_ENABLE_ARDUINO_STRING=1 -Itools/host_stubs -Iinclude -I.pio/libdeps/t-connect-pro/ArduinoJson/src tools/mqtt_battery_publish_test.cpp src/MqttHa.cpp src/BatteryData.cpp src/BatteryLogic.cpp -o /tmp/mqtt_battery_publish_test && /tmp/mqtt_battery_publish_test
#include "BatteryData.h"
#include "MqttHa.h"
#include <PubSubClient.h>

namespace {
int failures = 0;
const char *const batteryTopic = "hitproxy/battery";

void check(const char *name, bool ok) {
  printf("%s: %s\n", name, ok ? "OK" : "FAIL");
  if (!ok) ++failures;
}

bool publishedOnce(const char *topic, const char *payload, bool accepted = true) {
  unsigned count = 0;
  for (const auto &p : PubSubClient::publishes) {
    if (p.topic != topic) continue;
    if (p.payload != payload || p.accepted != accepted) return false;
    ++count;
  }
  return count == 1;
}

bool noBatteryPublish() {
  for (const auto &p : PubSubClient::publishes)
    if (p.topic == batteryTopic) return false;
  return true;
}

void tick(uint32_t stepMs) {
  hostMillis += stepMs;
  PubSubClient::publishes.clear();
  MqttHa::loop();
}
} // namespace

int main() {
  AppConfig cfg;
  cfg.mqttEnabled = true;
  cfg.mqttDiscovery = false;
  cfg.batEnabled = true;
  const uint32_t interval = cfg.mqttPublishMs;
  hostMillis = 1;
  BatteryData::begin();

  BatteryCloudData cloud;
  cloud.valid = true;
  cloud.atMs = millis();
  cloud.soc = 60;
  BatteryData::updateCloud(cloud);
  MqttHa::begin(cfg);
  tick(0);
  check("first connection publishes battery once",
        PubSubClient::connections == 1 && publishedOnce("hitproxy/status", "online") &&
            publishedOnce(batteryTopic, R"({"cloud_soc":60})"));

  tick(interval);
  check("healthy tick skips duplicate snapshot", noBatteryPublish());

  const unsigned connections = PubSubClient::connections;
  PubSubClient::online = false;
  tick(interval);
  check("broker reconnects and announces online",
        PubSubClient::connections == connections + 1 && publishedOnce("hitproxy/status", "online"));
  check("reconnect republishes unchanged snapshot", publishedOnce(batteryTopic, R"({"cloud_soc":60})"));

  cloud.atMs = millis();
  cloud.soc = 61;
  BatteryData::updateCloud(cloud);
  tick(interval);
  check("new sample publishes on healthy connection", publishedOnce(batteryTopic, R"({"cloud_soc":61})"));

  cloud.atMs = millis();
  cloud.soc = 62;
  BatteryData::updateCloud(cloud);
  PubSubClient::failNextTopic = batteryTopic;
  tick(interval);
  check("battery publish fails while still connected",
        PubSubClient::online && publishedOnce(batteryTopic, R"({"cloud_soc":62})", false));
  tick(interval);
  check("next scheduled tick retries same snapshot without reconnect",
        PubSubClient::connections == connections + 1 && publishedOnce(batteryTopic, R"({"cloud_soc":62})"));
  tick(interval);
  check("healthy tick skips duplicate after successful retry", noBatteryPublish());

  BatteryData::updateCloud({});
  PubSubClient::online = false;
  tick(interval);
  check("empty snapshot after reconnect is not published",
        PubSubClient::connections == connections + 2 && noBatteryPublish());

  return failures ? 1 : 0;
}
