#pragma once

#include <cstddef>
#include <cstdint>
#include <cstring>
#include <memory>
#include <mutex>
#include <utility>

struct DisplayFrame {
  std::shared_ptr<const uint8_t> data;
  size_t size = 0;
  int width = 0, height = 0;
};

class DisplayFrameBuffer {
  std::mutex mutex;
  std::shared_ptr<uint8_t> data;
  int width = 0, height = 0;

public:
  template <typename Allocate>
  void publish(const void *pixels, int w, int h, Allocate allocate) {
    const size_t size = size_t(w) * h * 2;
    std::lock_guard<std::mutex> lock(mutex);
    if (!data || data.use_count() != 1 || width != w || height != h) {
      auto next = allocate(size);
      if (!next) return;
      data = std::move(next);
    }
    std::memcpy(data.get(), pixels, size);
    width = w;
    height = h;
  }

  DisplayFrame snapshot() {
    std::lock_guard<std::mutex> lock(mutex);
    return {data, size_t(width) * height * 2, width, height};
  }
};
