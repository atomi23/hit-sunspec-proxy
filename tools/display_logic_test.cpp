#include "DisplayFrame.h"
#include "DisplaySchedule.h"
#include "KnxDisplayTelegram.h"
#include "LotusLantern.h"
#include <assert.h>

using DisplaySchedule::isOn;
using DisplaySchedule::Mode;

static void testWeek() {
  DisplayDay week[DisplaySchedule::DAYS];
  for (auto &day : week) day.enabled = false;
  week[0] = {true, 8 * 60, 17 * 60};
  week[4] = {true, 21 * 60, 3 * 60};
  week[6] = {true, 22 * 60, 10 * 60};

  assert(!isOn(week, 0, 17 * 60));
  assert(isOn(week, 0, 17 * 60 - 1));
  assert(isOn(week, 0, 8 * 60));  // überlappende Zeitfenster stören sich nicht
  assert(isOn(week, 0, 0));      // Sonntag -> Montag
  assert(!isOn(week, 1, 10 * 60));
  assert(!isOn(week, 4, 20 * 60));
  assert(isOn(week, 4, 21 * 60));
  assert(isOn(week, 5, 3 * 60 - 1));
  assert(!isOn(week, 5, 3 * 60));

  week[1] = {true, 0, 0};
  assert(isOn(week, 1, 0));
  assert(isOn(week, 1, 1439));
  assert(!isOn(week, 2, 0));
}

static void testOverride() {
  DisplaySchedule::Control control;
  assert(control.update(Mode::Automatic) == Mode::Automatic);
  control.setOverride(false);
  assert(control.update(Mode::Automatic) == Mode::Off);
  assert(control.update(Mode::On) == Mode::Off);   // erster NTP-Abgleich
  assert(control.update(Mode::On) == Mode::Off);   // im gleichen Zeitfenster
  control.setOverride(true);
  assert(control.update(Mode::Off) == Mode::Off);
  control.setOverride(true);
  assert(control.update(Mode::Off) == Mode::On);
  control.clearOverride();
  assert(control.update(Mode::Off) == Mode::Off);
  assert(control.update(Mode::On) == Mode::On);
}

static void testTelegram() {
  constexpr uint16_t displayGa = 0x0a05, ownPa = 0xfffa;
  uint8_t p[] = {6, 0x10, 5, 0x30, 0, 17, 0x29, 0, 0xbc, 0xe0, 0x11, 0x03, 0x0a, 0x05, 1, 0, 0x81};
  bool on = false;
  auto parsePacket = [&](const uint8_t *packet, size_t len, uint16_t localPa) {
    uint16_t ga;
    uint8_t value, n;
    const uint8_t *data;
    if (!KnxDisplayTelegram::readWrite(packet, len, localPa, ga, value, data, n) ||
        !KnxDisplayTelegram::matchesDisplaySwitch(ga, displayGa, value, n)) return false;
    on = value;
    return true;
  };
  auto parse = [&] { return parsePacket(p, sizeof(p), ownPa); };
  assert(parse() && on);
  p[16] = 0x80;
  assert(parse() && !on);
  p[16] = 0x40; // GroupValueResponse
  assert(!parse());
  p[16] = 0x82; // kein Ein-Bit-Wert
  assert(!parse());
  p[16] = 0x81;
  p[9] = 0x60;  // keine Gruppenadresse
  assert(!parse());
  p[9] = 0xe0;
  p[13]++;
  assert(!parse());
  p[13]--;
  assert(!parsePacket(p, sizeof(p), 0x1103));
  assert(!parsePacket(p, sizeof(p) - 1, ownPa));

  uint8_t withInfo[] = {6, 0x10, 5, 0x30, 0, 21, 0x29, 4, 3, 2, 0, 0, 0xbc, 0xe0, 0x11,
                        0x03, 0x0a, 0x05, 1, 0, 0x81};
  assert(parsePacket(withInfo, sizeof(withInfo), ownPa) && on);
  withInfo[7] = 255;
  assert(!parsePacket(withInfo, sizeof(withInfo), ownPa));
}

static void testGroupWrite() {
  constexpr uint16_t ownPa = 0xfffa;
  uint16_t ga = 0;
  uint8_t value = 0, n = 9;
  const uint8_t *data = nullptr;
  uint8_t sw[] = {6, 0x10, 5, 0x30, 0, 17, 0x29, 0, 0xbc, 0xe0, 0x11, 0x03, 0x0a, 0x05, 1, 0, 0x81};
  assert(KnxDisplayTelegram::readWrite(sw, sizeof(sw), ownPa, ga, value, data, n));
  assert(ga == 0x0a05 && value == 1 && n == 0);
  sw[16] = 0x41; // GroupValueResponse
  assert(!KnxDisplayTelegram::readWrite(sw, sizeof(sw), ownPa, ga, value, data, n));

  uint8_t pct[] = {6, 0x10, 5, 0x30, 0, 18, 0x29, 0, 0xbc, 0xe0, 0x11, 0x03, 0x0a, 0x06, 2, 0, 0x80, 0x80};
  assert(KnxDisplayTelegram::readWrite(pct, sizeof(pct), ownPa, ga, value, data, n));
  assert(ga == 0x0a06 && n == 1 && data[0] == 0x80);
  assert(!KnxDisplayTelegram::readWrite(pct, sizeof(pct), 0x1103, ga, value, data, n));

  uint8_t rgb[] = {6, 0x10, 5, 0x30, 0, 20, 0x29, 0, 0xbc, 0xe0, 0x11, 0x03, 0x0a, 0x07, 4, 0, 0x80, 1, 2, 3};
  assert(KnxDisplayTelegram::readWrite(rgb, sizeof(rgb), ownPa, ga, value, data, n));
  assert(ga == 0x0a07 && n == 3 && data[0] == 1 && data[2] == 3);
  rgb[14] = 5; // Länge passt nicht zum Paket
  assert(!KnxDisplayTelegram::readWrite(rgb, sizeof(rgb), ownPa, ga, value, data, n));
}

static void testBrightness() {
  constexpr uint16_t ownPa = 0xfffa;
  uint8_t pct[] = {6, 0x10, 5, 0x30, 0, 18, 0x29, 0, 0xbc, 0xe0, 0x11, 0x03, 0x0a, 0x06, 2, 0, 0x80, 0};
  auto percent = [&](uint8_t raw) {
    uint16_t ga;
    uint8_t value, n;
    const uint8_t *data;
    pct[17] = raw;
    assert(KnxDisplayTelegram::readWrite(pct, sizeof(pct), ownPa, ga, value, data, n) && n == 1);
    return KnxDisplayTelegram::scalingPercent(data[0]);
  };
  assert(percent(0) == 0); // nur 0 schaltet aus
  assert(percent(1) == 1);
  assert(percent(2) == 1);
  assert(percent(128) == 50);
  assert(percent(255) == 100);
  for (int raw = 1; raw <= 255; ++raw) assert(percent(uint8_t(raw)) >= 1);
}

static void testLotusLantern() {
  using namespace LotusLantern;
  uint8_t c[CMD_LEN];
  const uint8_t on[] = {0x7e, 4, 4, 0xf0, 0, 1, 0xff, 0, 0xef}, off[] = {0x7e, 4, 4, 0, 0, 0, 0xff, 0, 0xef};
  power(c, variantFor("ELK-BLEDOM", Variant::Auto), true);
  assert(!memcmp(c, on, CMD_LEN));
  power(c, variantFor("ELK-BLEDOM", Variant::Auto), false);
  assert(!memcmp(c, off, CMD_LEN));
  assert(variantFor("MELK-OA10", Variant::Auto) == Variant::F0);
  assert(variantFor("MELK-OG10W", Variant::Auto) == Variant::FF);
  assert(variantFor("MELK-A", Variant::Auto) == Variant::One);
  assert(variantFor("ELK-BLEDOM", Variant::One) == Variant::One);
  assert(modelFor("LEDBLE-01")->ffe1 && !modelFor("Fernseher"));
  const uint8_t rgb[] = {0x7e, 7, 5, 3, 10, 20, 30, 0x10, 0xef}, bri[] = {0x7e, 4, 1, 100, 0xff, 0, 0xff, 0, 0xef};
  color(c, 10, 20, 30);
  assert(!memcmp(c, rgb, CMD_LEN));
  brightness(c, 200);
  assert(!memcmp(c, bri, CMD_LEN));
}

static void testDisplayFrame() {
  DisplayFrameBuffer buffer;
  const uint8_t first[] = {0xf8, 0x00, 0x07, 0xe0};
  const uint8_t second[] = {0x00, 0x1f, 0xff, 0xff};
  int allocations = 0;
  auto allocate = [&](size_t size) {
    ++allocations;
    return std::shared_ptr<uint8_t>(new uint8_t[size], std::default_delete<uint8_t[]>());
  };

  assert(!buffer.snapshot().data);
  buffer.publish(first, 2, 1, allocate);
  auto slow = buffer.snapshot();
  uint8_t received[sizeof(first)]{};
  memcpy(received, slow.data.get(), 2);
  buffer.publish(second, 2, 1, allocate);
  auto fast = buffer.snapshot();
  assert(fast.size == sizeof(second) && fast.width == 2 && fast.height == 1);
  assert(!memcmp(fast.data.get(), second, fast.size));
  buffer.publish(first, 2, 1, [](size_t) { return std::shared_ptr<uint8_t>{}; });
  assert(buffer.snapshot().data == fast.data);
  fast = {};
  buffer.publish(second, 2, 1, allocate);
  assert(allocations == 2);
  memcpy(received + 2, slow.data.get() + 2, 2);
  assert(!memcmp(received, first, sizeof(first)));
}

int main() {
  testGroupWrite();
  testBrightness();
  testLotusLantern();
  testWeek();
  testOverride();
  testTelegram();
  testDisplayFrame();
}
