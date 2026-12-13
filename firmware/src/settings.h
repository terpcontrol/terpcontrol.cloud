#pragma once

#include <string>
#include "nvs_flash.h"
#include "esp_err.h"

namespace fg {

  class SettingsManager {
    nvs_handle my_handle;
    // nvs_entry_find() takes the partition and namespace by name, not the handle.
    std::string my_part;
    std::string my_ns;
  public:
    SettingsManager();
    SettingsManager(const char* part, const char* ns, nvs_open_mode mode = NVS_READONLY);
    /**
     * Whether the key is stored, whatever its type. The typed getters only see
     * a key stored with their own type, so has() cannot ask one of them.
     */
    bool has(const char* key);
    std::string getStr(const char* key);
    uint8_t getU8(const char* key);
    float getFloat(const char* key);
    esp_err_t setStr(const char* key, const char* str);
    esp_err_t setU8(const char* key, uint8_t value);
    esp_err_t setFloat(const char* key, float value);

    void commit();
    esp_err_t erase(const char* key);
    esp_err_t wipe();

    /**
     * Entries still free in the underlying partition. Writes to a full NVS
     * partition fail, so anything that can store an unbounded amount (the
     * smart socket table) asks first rather than finding out afterwards.
     * Reports the maximum when the partition cannot be queried, so a stats
     * failure never blocks a write that would have succeeded.
     */
    size_t freeEntries();
  };

  SettingsManager& settings();

}