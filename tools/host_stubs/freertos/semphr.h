#pragma once
#include "FreeRTOS.h"

using SemaphoreHandle_t = void *;
inline SemaphoreHandle_t xSemaphoreCreateMutex() {
  static int mutex;
  return &mutex;
}
inline unsigned hostSemaphoreTakes = 0, hostSemaphoreGives = 0;
inline int xSemaphoreTake(SemaphoreHandle_t, TickType_t) { ++hostSemaphoreTakes; return pdTRUE; }
inline int xSemaphoreGive(SemaphoreHandle_t) { ++hostSemaphoreGives; return pdTRUE; }
