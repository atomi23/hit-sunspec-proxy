#pragma once
#include "FreeRTOS.h"

using TaskHandle_t = void *;

uint32_t ulTaskNotifyTake(int, TickType_t);
int xTaskCreatePinnedToCore(void (*run)(void *), const char *, uint32_t, void *, int, TaskHandle_t *, int);
void xTaskNotifyGive(TaskHandle_t);
inline void vTaskDelay(TickType_t) {}
