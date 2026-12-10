#pragma once
#include <cstdint>
#include <mutex>

using portMUX_TYPE = std::mutex;
#define portMUX_INITIALIZER_UNLOCKED {}
inline void portENTER_CRITICAL(portMUX_TYPE *mux) { mux->lock(); }
inline void portEXIT_CRITICAL(portMUX_TYPE *mux) { mux->unlock(); }

using TickType_t = uint32_t;
constexpr TickType_t portMAX_DELAY = UINT32_MAX;
constexpr int pdTRUE = 1;
constexpr int pdPASS = 1;
inline TickType_t pdMS_TO_TICKS(uint32_t ms) { return ms; }
