#include "settings.h"
#include "Arduino.h"


#include "nvs_flash.h"
#include "nvs.h"

#define NVS_PART "nvs"
#define SETTINGS_NS "settings"

namespace fg {

  SettingsManager::SettingsManager(const char* part, const char* ns, nvs_open_mode mode)
    : my_part(part), my_ns(ns) {
    // Initialize NVS
    esp_err_t err = nvs_flash_init_partition(part);
    if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        // NVS partition was truncated and needs to be erased
        // Retry nvs_flash_init
        ESP_ERROR_CHECK(nvs_flash_erase_partition(part));
        err = nvs_flash_init_partition(part);
    }
    ESP_ERROR_CHECK( err );

    err = nvs_open_from_partition(part, ns, mode, &my_handle);
    ESP_ERROR_CHECK( err );
  }

  SettingsManager::SettingsManager() : my_part(NVS_DEFAULT_PART_NAME), my_ns(SETTINGS_NS) {
    // Initialize NVS
    esp_err_t err = nvs_flash_init();
    if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        // NVS partition was truncated and needs to be erased
        // Retry nvs_flash_init
        ESP_ERROR_CHECK(nvs_flash_erase());
        err = nvs_flash_init();
    }
    ESP_ERROR_CHECK( err );

    err = nvs_open(SETTINGS_NS, NVS_READWRITE, &my_handle);
    ESP_ERROR_CHECK( err );
  }

  // NVS looks a key up by name and type together: on IDF 4.4 nvs_get_str()
  // reports a u8 key as not found, so a typed getter cannot answer has().
  // Walking the namespace sees every type; nvs_find_key() would, but only
  // exists from IDF 5. The 16 KB partition holds a few hundred entries at
  // most and has() runs at boot, so the walk costs next to nothing.
  bool SettingsManager::has(const char* key) {
    nvs_iterator_t it = nvs_entry_find(my_part.c_str(), my_ns.c_str(), NVS_TYPE_ANY);
    while(it != nullptr) {
      nvs_entry_info_t info;
      nvs_entry_info(it, &info);
      if(strncmp(info.key, key, NVS_KEY_NAME_MAX_SIZE) == 0) {
        nvs_release_iterator(it);
        return true;
      }
      // Frees the iterator itself when it returns nullptr at the end.
      it = nvs_entry_next(it);
    }
    return false;
  }

  uint8_t SettingsManager::getU8(const char* key) {
    uint8_t value;
    auto err = nvs_get_u8(my_handle, key, &value);
    assert(err == ESP_OK || err == ESP_ERR_NVS_NOT_FOUND);
    if(err) {
      return 0;
    }
    else {
      return value;
    }
  }

  float SettingsManager::getFloat(const char* key) {
    uint32_t dummy;
    auto err = nvs_get_u32(my_handle, key, &dummy);
    assert(err == ESP_OK || err == ESP_ERR_NVS_NOT_FOUND);
    if(err) {
      return 0;
    }
    else {
      float value;
      memcpy(&value, &dummy, sizeof(float));
      return value;
    }
  }


  std::string SettingsManager::getStr(const char* key) {
    size_t required_size;
    auto err = nvs_get_str(my_handle, key, nullptr, &required_size);
    assert(err == ESP_OK || err == ESP_ERR_NVS_NOT_FOUND);
    if(err) {
      return "";
    }
    else {
      std::string value;
      value.resize(required_size);
      nvs_get_str(my_handle, key, const_cast<char*>(value.c_str()), &required_size);
      return value;
    }
  }

  // A failed write is reported, never fatal. Aborting here would panic the
  // device on a settings partition that has run out of room, and the reboot
  // loop that follows ends with nvs_flash_init() reporting no free pages — at
  // which point the constructor above erases the partition and the device
  // comes back without its wifi credentials or any of its paired sockets.
  // Losing one write is recoverable; losing everything stored is not.
  esp_err_t SettingsManager::setStr(const char* key, const char* value) {
    auto err = nvs_set_str(my_handle, key, value);
    if(err != ESP_OK) {
      Serial.printf("[settings] storing '%s' failed: %s\n", key, esp_err_to_name(err));
    }
    return err;
  }

  esp_err_t SettingsManager::setU8(const char* key, uint8_t value){
    return nvs_set_u8(my_handle, key, value);
  }

  esp_err_t SettingsManager::setFloat(const char* key, float value){
    uint32_t dummy;
    static_assert(sizeof(dummy) == sizeof(value), "");
    memcpy(&dummy, &value, sizeof(float));
    return nvs_set_u32(my_handle, key, dummy);
  }

  void SettingsManager::commit() {
    nvs_commit(my_handle);
  }

  esp_err_t SettingsManager::erase(const char* key) {
    return nvs_erase_key(my_handle, key);
  }

  esp_err_t SettingsManager::wipe() {
    return nvs_erase_all(my_handle);
  }

  size_t SettingsManager::freeEntries() {
    nvs_stats_t stats;
    if(nvs_get_stats(nullptr, &stats) != ESP_OK) {
      return SIZE_MAX;
    }
    return stats.free_entries;
  }

  SettingsManager& settings() {
    static SettingsManager instance;
    return instance;
  }

}