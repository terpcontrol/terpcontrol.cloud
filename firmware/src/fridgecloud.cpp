#include <memory>
#include <queue>
#include <sstream>
#include <EspMQTTClient.h>
#include <HTTPClient.h>
#include <WiFi.h>
#include <WiFiClient.h>
#include <WiFiClientSecure.h>
#include <esp_task_wdt.h>
#include <esp_system.h>

#include "fridgecloud.h"
#include "observeable.h"
#include "ArduinoJson.h"
#include "time.h"

#include "base64_min.h"
#include "mqtt_ca.gen.h"
#include "ca_bundle.gen.h"

#ifndef FIRMWARE_VERSION
  #warning Firmware version undefinded!
  #define FIRMWARE_VERSION "UNDEFINED"
  #define NO_FIRMWARE_UPDATE
#endif

// An https:// server has to prove itself against the public root CAs baked in
// at build time; http:// stays possible for local stacks and self-hosted
// servers without TLS. `secure` has to outlive `http`. The handshake is cut
// short well inside the 60 s loop watchdog; the framework's default is 120 s.
static bool beginHttp(HTTPClient& http, WiFiClientSecure& secure, const std::string& url) {
  if(url.rfind("https://", 0) == 0) {
    secure.setCACertBundle(CA_BUNDLE);
    secure.setHandshakeTimeout(30);
    return http.begin(secure, url.c_str());
  }
  return http.begin(url.c_str());
}


// Set just before a portal-triggered ESP.restart(), so that the next boot can
// report REMOTE rather than the generic SW software reset.
//
// RTC_NOINIT_ATTR, not RTC_DATA_ATTR: the latter survives deep sleep only. On a
// software reset the bootloader reloads .rtc.data and startup zeroes .rtc.bss,
// so a flag kept there was always false again when the next boot read it.
// .rtc_noinit is left alone - which also means it holds garbage after a power
// cycle, hence a magic word rather than a bool, cleared at every boot.
RTC_NOINIT_ATTR static uint32_t g_remote_reboot;
static constexpr uint32_t REMOTE_REBOOT_ASKED = 0x5245424fUL;

namespace fg {
  namespace base64 = fg_base64;

  std::atomic<bool> Fridgecloud::radio_work{false};

  namespace {
    // Reads only the action, so a large command costs no large document.
    bool isRebootCommand(const String& payload) {
      StaticJsonDocument<16> filter;
      filter["action"] = true;
      StaticJsonDocument<64> doc;
      return !deserializeJson(doc, payload, DeserializationOption::Filter(filter))
             && doc["action"] == "reboot";
    }

    class BoxLock {
      SemaphoreHandle_t m;
    public:
      explicit BoxLock(SemaphoreHandle_t m) : m(m) { xSemaphoreTake(m, portMAX_DELAY); }
      ~BoxLock() { xSemaphoreGive(m); }
      BoxLock(const BoxLock&) = delete;
      BoxLock& operator=(const BoxLock&) = delete;
    };
  }

  static unsigned long getTime() {
    time_t now;
    time(&now);
    return now;
  }

  static const char* resetReasonStr(esp_reset_reason_t r) {
    switch(r) {
      case ESP_RST_POWERON:   return "POWERON";
      case ESP_RST_EXT:       return "EXT";
      case ESP_RST_SW:        return "SW";
      case ESP_RST_PANIC:     return "PANIC";
      case ESP_RST_INT_WDT:   return "INT_WDT";
      case ESP_RST_TASK_WDT:  return "TASK_WDT";
      case ESP_RST_WDT:       return "WDT";
      case ESP_RST_DEEPSLEEP: return "DEEPSLEEP";
      case ESP_RST_BROWNOUT:  return "BROWNOUT";
      case ESP_RST_SDIO:      return "SDIO";
      default:                return "UNKNOWN";
    }
  }

  static String trimFirmwareVersion(const char* version) {
    String trimmed = version ? version : "";
    trimmed.trim();
    return trimmed;
  }

  static String trimFirmwareVersion(const String& version) {
    String trimmed = version;
    trimmed.trim();
    return trimmed;
  }

  void Fridgecloud::init() {

    SettingsManager provisioning(NVS_PART, "fg_provisioning");
    config_changed_at = (time_t)strtoll(fg::settings().getStr("config_at").c_str(), nullptr, 10);

    if(fg::settings().getU8("mqtt_enabled")) {
      device_id = fg::settings().getStr("mqtt_id");
      mqtt_host = fg::settings().getStr("mqtt_server");
      mqtt_user = fg::settings().getStr("mqtt_user");
      mqtt_port = fg::settings().getStr("mqtt_port");
      mqtt_password = fg::settings().getStr("mqtt_pass");
      custom_mqtt = true;
    }
    else {

      device_id = provisioning.getStr("device_id");
      mqtt_user = provisioning.getStr("mqtt_user");
      mqtt_password = provisioning.getStr("mqtt_password");

      mqtt_host = MQTT_HOST;
      mqtt_port = MQTT_PORT;
      api_url = API_URL;

      // Per-device NVS provisioning wins so site-specific certs can override
      // the build-time defaults; otherwise fall back to the cert baked in
      // from .env via build-fw.sh (MQTT_TLS_DEFAULT / MQTT_CA_CERT_PEM). A CA
      // cert must be present in one of the two — without it we stay on
      // plaintext rather than connecting without verifying the broker.
      std::string tls_flag = provisioning.getStr("mqtt_tls");
      mqtt_ca_cert = provisioning.getStr("mqtt_ca_cert");
#if MQTT_TLS_DEFAULT
      if (mqtt_ca_cert.empty()) {
        mqtt_ca_cert = MQTT_CA_CERT_PEM;
      }
      if (tls_flag.empty()) {
        tls_flag = "1";
      }
#endif
      mqtt_tls = (tls_flag == "1" || tls_flag == "true") && !mqtt_ca_cert.empty();
    }

    Serial.print("FIRMWARE VERSION: ");
    Serial.println(FIRMWARE_VERSION);

    topic_configuration = String() + "/devices/" + device_id.c_str() + "/configuration";
    topic_fetch = String() + "/devices/" + device_id.c_str() + "/fetch";
    topic_status = String() + "/devices/" + device_id.c_str() + "/status";
    topic_bulk = String() + "/devices/" + device_id.c_str() + "/bulk";
    topic_log = String() + "/devices/" + device_id.c_str() + "/log";
    topic_firmware = String() + "/devices/" + device_id.c_str() + "/firmware";
    topic_command = String() + "/devices/" + device_id.c_str() + "/command";
    topic_control = String() + "/devices/" + device_id.c_str() + "/control/#";
    topic_tunnel_read = String() + "/devices/" + device_id.c_str() + "/tunnel_read";
    topic_tunnel_write = String() + "/devices/" + device_id.c_str() + "/tunnel_write";

    Serial.print("api url:\t");
    Serial.println(api_url.c_str());
    Serial.print("device_id:\t");
    Serial.println(device_id.c_str());
    Serial.print("mqtt_user:\t");
    Serial.println(mqtt_user.c_str());
    Serial.print("mqtt_host:\t");
    Serial.println(mqtt_host.c_str());
    Serial.print("mqtt_port:\t");
    Serial.println(mqtt_port.c_str());

    client = std::unique_ptr<EspMQTTClient>(new EspMQTTClient(
      mqtt_host.c_str(),  // MQTT Broker server ip
      atoi(mqtt_port.c_str()),              // The MQTT port, default to 1883. this line can be omitted
      mqtt_user.c_str(),   // Can be omitted if not needed
      mqtt_password.c_str(),   // Can be omitted if not needed
      device_id.c_str()     // Client name that uniquely identify your device
    ));

    if(mqtt_tls) {
      if(client->enableTLS(mqtt_ca_cert.c_str())) {
        Serial.println("mqtt: TLS enabled");
      }
      else {
        Serial.println("mqtt: TLS requested but no CA cert; staying on plaintext");
      }
    }

    client->setSocketTimeout(5);
    client->setWriteTimeout(5);
    wifi_connected = WiFi.isConnected();

    esp_reset_reason_t reset_reason = esp_reset_reason();
    const bool asked_for = (g_remote_reboot == REMOTE_REBOOT_ASKED);
    g_remote_reboot = 0;

    std::string boot_msg = "message-device-booted:";
    // A portal-triggered reboot is a software reset; surface it as its own
    // reason so it is distinguishable from other SW resets (config/firmware).
    boot_msg += (asked_for && reset_reason == ESP_RST_SW) ? "REMOTE" : resetReasonStr(reset_reason);
    log(boot_msg);

    log("hardware-info:claimcode_auth=on");
    log(std::string("hardware-info:firmware_version=") + FIRMWARE_VERSION);
  }

  void Fridgecloud::connect() {
    Serial.println("connecting to cloud");

    // Runs on every (re)connect, so it is the authoritative buffer size. 4096
    // fits a base64'd ~1KB O-KAM video datagram + JSON tunnel_read envelope
    // (~1.6KB); the old 1024 silently dropped those, so only small control
    // packets crossed the UDP tunnel.
    client->setMaxPacketSize(MAX_PACKET_SIZE);

    esp_task_wdt_reset();

    client->subscribe(topic_configuration.c_str(), [&](const String & topic, const String & payload) {
      receive(Inbound::CONFIG, payload);
    });
    esp_task_wdt_reset();

    client->subscribe(topic_firmware.c_str(), [&](const String & topic, const String & payload) {
      receive(Inbound::FIRMWARE, payload);
    });
    esp_task_wdt_reset();

    client->subscribe(topic_command.c_str(), [&](const String & topic, const String & payload) {
      receive(Inbound::COMMAND, payload);
    });
    esp_task_wdt_reset();

    client->subscribe(topic_control.c_str(), [&](const String & topic, const String & payload) {
      receive(Inbound::CONTROL, payload, topic.substring(topic_control.length() - 1).c_str());
    });
    esp_task_wdt_reset();

    client->subscribe(topic_tunnel_write.c_str(), [&](const String & topic, const String & payload) {
      DynamicJsonDocument doc(1024);
      DeserializationError error = deserializeJson(doc, payload);
      if (error) {
        return;
      }

      std::string incomingId = doc["connection_id"].as<std::string>();
      const bool wantUdp = doc["udp"].as<bool>();

      handleTunnelCloses();

      // NEW: selection logic using tunnel array (no log statements here)
      int useIndex = -1;

      // 1) find an active tunnel that matches the incoming id (reuse)
      for (int i = 0; i < Fridgecloud::TUNNEL_COUNT; ++i) {
        if (tunnelActive(tunnels[i]) && tunnels[i].connectionId == incomingId) {
          useIndex = i;
          tunnels[i].openedAt = xTaskGetTickCount();
          break;
        }
      }

      // 1.5) Check if we have to disconnect anyways
      if (doc["disconnected"]) {
        if (useIndex == -1) {
            return;
        }

        tunnels[useIndex].client.stop();
        if (tunnels[useIndex].isUdp) {
          tunnels[useIndex].udp.stop();
          tunnels[useIndex].isUdp = false;
        }
        tunnels[useIndex].openedAt = 0;
        return;
      }

      // 2) if none found, find a free tunnel to use
      if (useIndex == -1) {
        for (int i = 0; i < Fridgecloud::TUNNEL_COUNT; ++i) {
          if (!tunnelActive(tunnels[i])) {
            useIndex = i;
            tunnels[i].connectionId = incomingId;
            tunnels[i].sequence = 0;
            tunnels[i].isUdp = false;
            tunnels[i].openedAt = xTaskGetTickCount();
            break;
          }
        }
      }

      // 3) if still none, find the oldest open tunnel, close it and reuse
      if (useIndex == -1) {
        int oldestIndex = 0;
        unsigned long oldestTime = tunnels[0].openedAt;
        for (int i = 1; i < Fridgecloud::TUNNEL_COUNT; ++i) {
          if (tunnels[i].openedAt < oldestTime) {
            oldestTime = tunnels[i].openedAt;
            oldestIndex = i;
          }
        }
        tunnels[oldestIndex].client.stop();
        if (tunnels[oldestIndex].isUdp) {
          tunnels[oldestIndex].udp.stop();
          tunnels[oldestIndex].isUdp = false;
        }
        handleTunnelCloses();

        useIndex = oldestIndex;
        tunnels[useIndex].connectionId = incomingId;
        tunnels[useIndex].sequence = 0;
        tunnels[useIndex].openedAt = xTaskGetTickCount();
      }

      auto &tunnel = tunnels[useIndex];
      const char* host = doc["host"].as<const char*>();
      uint16_t port = static_cast<uint16_t>(doc["port"].as<int>());

      // UDP relay path (O-KAM camera P2P). Datagrams carry their own host/port
      // each write, so we just send to whatever peer the cloud names.
      if (wantUdp) {
        if (!tunnel.isUdp) {
          tunnel.udp.begin(0);   // bind an ephemeral local UDP port
          tunnel.isUdp = true;
        }
        tunnel.openedAt = xTaskGetTickCount();
        std::vector<uint8_t> decoded = base64::decode(doc["payload"].as<std::string>());
        if (!decoded.empty() && host != nullptr) {
          tunnel.udp.beginPacket(host, port);
          tunnel.udp.write(reinterpret_cast<const uint8_t*>(decoded.data()), decoded.size());
          tunnel.udp.endPacket();
        }
        return;
      }

      // A host that does not answer holds this for the 3 s connect timeout.
      if (!tunnel.client.connected()) {
        if (radio_work) {
          return;
        }
        // ensure host pointer is stable and port uses full 16-bit range
        if (!tunnel.client.connect(host, port)) {
          return;
        }
        tunnel.client.setTimeout(50);
        tunnel.openedAt = xTaskGetTickCount();
      }

      if (tunnel.client.connected()) {
        // decode into a vector and write all bytes at once
        std::vector<uint8_t> decoded = base64::decode(doc["payload"].as<std::string>());
        if (!decoded.empty()) {
          tunnel.client.write(reinterpret_cast<const uint8_t*>(decoded.data()), decoded.size());
        }
      }
    });

    // One fetch per connection: one built for an earlier one has not gone out.
    // Its reply carries the configuration, so one queued before the drop
    // would only repeat an older state after it.
    {
      BoxLock lock(box);
      pending_fetch.clear();
      pending_config.clear();
      pending_direct.clear();
    }
    fetch_sent = false;
    connected_since = millis();
    fetch_due = true;

    Serial.println("Connected to mqtt server");
  }

  void Fridgecloud::receive(Inbound::Kind kind, const String& payload, std::string output) {
    BoxLock lock(box);
    if(kind == Inbound::CONFIG) {
      inbound_config = payload;
      inbound_config_set = true;
      return;
    }
    if(kind == Inbound::FIRMWARE) {
      inbound_firmware = payload;
      inbound_firmware_set = true;
      return;
    }
    if(kind == Inbound::COMMAND && isRebootCommand(payload)) {
      // Not left waiting for the loop task: a reboot is what helps when it is
      // stuck.
      g_remote_reboot = REMOTE_REBOOT_ASKED;
      reboot_requested = true;
      return;
    }
    while(!inbox.empty() && (inbox.size() >= MAX_INBOX_LEN || inbox_bytes + payload.length() > MAX_INBOX_BYTES)) {
      Serial.println("inbox full, oldest message dropped");
      inbox_bytes -= inbox.front().payload.length();
      inbox.pop_front();
    }
    inbox_bytes += payload.length();
    inbox.push_back({kind, std::move(output), payload});
  }

  // The configuration first and the firmware last: a download keeps the loop
  // task until the reboot.
  void Fridgecloud::dispatch() {
    // A menu flow's radio work is over once the loop task gets here again.
    radio_work = false;
    if(fetch_due.exchange(false)) {
      std::string message = fetchMessage();
      BoxLock lock(box);
      pending_fetch = std::move(message);
    }
    for(;;) {
      Inbound message;
      {
        BoxLock lock(box);
        if(inbound_config_set) {
          message = {Inbound::CONFIG, "", std::move(inbound_config)};
          inbound_config_set = false;
        }
        else if(!inbox.empty()) {
          inbox_bytes -= inbox.front().payload.length();
          message = std::move(inbox.front());
          inbox.pop_front();
        }
        else if(inbound_firmware_set) {
          message = {Inbound::FIRMWARE, "", std::move(inbound_firmware)};
          inbound_firmware_set = false;
        }
        else {
          return;
        }
      }
      handle(message);
    }
  }

  void Fridgecloud::handle(Inbound& message) {
    switch(message.kind) {
      case Inbound::CONFIG:
        Serial.println("new config");
        // Whichever copy won, the cloud has heard: its copy, its echo of ours, or the reply to a fetch that carried ours.
        noteConfigChanged(0);
        config_subject.next(message.payload);
        break;

      case Inbound::FIRMWARE: {
        String firmwareVersion = trimFirmwareVersion(message.payload);
        Serial.println("loading firmware: " + firmwareVersion);
#ifndef NO_FIRMWARE_UPDATE
        if(firmwareVersion.length() > 0 && firmwareVersion != FIRMWARE_VERSION) {
          updateFirmware(firmwareVersion.c_str());
          // Only an attempt that did not end in a reboot gets here, so the
          // diary shows the updates that did not land.
          log("message-device-firmware-update");
          ui.push<TextDisplay>(tr(Text::UPDATE_FAILED), 1, nullptr, UPDATE_FAILED_SHOWN_MS);
          ui.wake();
          // The server repeats the instruction, later each time. A repeat that
          // came in meanwhile is left to the next one, so that regulation gets
          // its turn before the outputs go off again.
          BoxLock lock(box);
          if(inbound_firmware_set && trimFirmwareVersion(inbound_firmware) == firmwareVersion) {
            inbound_firmware_set = false;
          }
        }
#endif
        break;
      }

      case Inbound::COMMAND: {
        StaticJsonDocument<1024> doc;
        if(deserializeJson(doc, message.payload)) {
          Serial.println("error parsing received command");
          break;
        }
        command_subject.next(doc);
        break;
      }

      case Inbound::CONTROL:
        control_subject.next(std::pair<std::string, std::string>(message.output, message.payload.c_str()));
        break;
    }
  }

  std::string Fridgecloud::fetchMessage() {
    DynamicJsonDocument message_json(FETCH_DOCUMENT_SIZE);
    message_json["firmware_id"] = FIRMWARE_VERSION;
    if(config_reporter) {
      // Nested as an object rather than a string, so the cloud reads it the way
      // it reads the configuration topic.
      DynamicJsonDocument configuration(FETCH_DOCUMENT_SIZE / 2);
      if(!deserializeJson(configuration, config_reporter()) && configuration.is<JsonObject>()) {
        message_json["configuration"] = configuration.as<JsonObject>();
        // How long ago, not when: a clock that is off by a constant still dates the change right on the server's.
        const time_t now = time(nullptr);
        if(config_changed_at >= CLOCK_SET && now >= config_changed_at) {
          message_json["configuration_age"] = (uint32_t)(now - config_changed_at);
        }
      }
    }

    std::string payload;
    serializeJson(message_json, payload);
    // A packet the client cannot send would cost the firmware id with it; the
    // configuration is the part that can wait for a later connection.
    if(message_json.overflowed() || payload.size() + topic_fetch.length() + 16 > MAX_PACKET_SIZE) {
      payload.clear();
      StaticJsonDocument<JSON_OBJECT_SIZE(1) + 32> firmware_only;
      firmware_only["firmware_id"] = FIRMWARE_VERSION;
      serializeJson(firmware_only, payload);
    }
    return payload;
  }

  // Sends what the loop task left for one topic. A message that fails is not
  // sent again: the fetch is built anew on the next connection, and a
  // configuration goes along with it.
  bool Fridgecloud::publishPending(std::string& pending, const String& topic) {
    std::string payload;
    {
      BoxLock lock(box);
      payload.swap(pending);
    }
    if(payload.empty()) {
      return false;
    }
    if(!client->publish(topic.c_str(), payload.c_str())) {
      Serial.printf("failed to publish to %s\n", topic.c_str());
      notePublishFailure();
      return false;
    }
    publish_failure_count = 0;
    return true;
  }

  void Fridgecloud::log(std::string message, unsigned int severity) {
    BoxLock lock(box);
    if(log_queue.size() >= MAX_LOG_QUEUE_LEN) {
      return;
    }
    log_queue.push({std::move(message), severity});
  }

  size_t Fridgecloud::logQueueSize() {
    BoxLock lock(box);
    return log_queue.size();
  }

  void Fridgecloud::netLoop() {
    // Feed the WDT at the start of our loop so a temporarily blocking
    // MQTT/WiFiClient write (errno 11 / EAGAIN on a stuck send buffer) does
    // not push the task past the task watchdog and reboot the device.
    esp_task_wdt_reset();

    if(WiFi.isConnected() != wifi_connected) {
      wifi_connected = !wifi_connected;
      Serial.printf("[wifi] state changed: %s\n", wifi_connected ? "connected" : "disconnected");
      resetConnection();
    }

    // While the radio is busy elsewhere, an existing connection is kept up,
    // but no new one is attempted.
    if(!radio_work || client->isMqttConnected()) {
      client->loop();
    }
    esp_task_wdt_reset();

    if(connected != client->isMqttConnected()) {
      connected = client->isMqttConnected();
      if(connected) {
        Serial.println("(re)connected to mqtt server.");
        publish_failure_count = 0;
        connect();
      }
      else {
        Serial.println("lost connection to mqtt server.");
      }
    }
    if(!connected) {
      return;
    }

    handleTunnelCloses();
    handleTunnelReads();
    esp_task_wdt_reset();

    if(publishPending(pending_fetch, topic_fetch)) {
      fetch_sent = true;
    }
    // The fetch first: the server answers it with the configuration and
    // repeats maintenance, and only waits for it a few seconds.
    if(fetch_sent || millis() - connected_since >= FETCH_FIRST_MS) {
      publishLogs();
      uploadStatus();
    }
    publishPending(pending_config, topic_configuration);
    publishDirectStatus();

    if(reboot_requested) {
      bool flushed;
      {
        BoxLock lock(box);
        flushed = log_queue.empty();
      }
      if(flushed) {
        Serial.println("reboot command received, restarting...");
        Serial.flush();
        ESP.restart();
      }
    }
  }

  void Fridgecloud::publishLogs() {
    for(;;) {
      const std::pair<std::string, unsigned int>* entry;
      {
        BoxLock lock(box);
        if(log_queue.empty()) {
          return;
        }
        entry = &log_queue.front();
      }

      StaticJsonDocument<JSON_OBJECT_SIZE(2) + 32> message_json;
      message_json["severity"] = entry->second;
      message_json["message"] = entry->first.c_str();
      char buf[384];
      serializeJson(message_json, buf, sizeof(buf));

      if(!client->publish(topic_log.c_str(), buf)) {
        notePublishFailure();
        return;
      }
      Serial.println(entry->first.c_str());
      {
        BoxLock lock(box);
        log_queue.pop();
      }
      publish_failure_count = 0;
      esp_task_wdt_reset();
    }
  }

  void Fridgecloud::publishDirectStatus() {
    std::vector<std::pair<String, String>> values;
    {
      BoxLock lock(box);
      values.swap(pending_direct);
    }
    for(const auto& value : values) {
      esp_task_wdt_reset();
      client->publish(value.first.c_str(), value.second);
    }
  }

  void Fridgecloud::notePublishFailure() {
    // After a few consecutive publish failures we assume the underlying
    // TCP socket is wedged (typical symptom: WiFiClient::write() returning
    // errno 11 "No more processes" every second because the LWIP send
    // buffer is full and the peer never ACKs). Force the MQTT client to
    // drop the broken socket so EspMQTTClient opens a fresh one on its
    // next reconnection attempt. Without this the broken socket can stay
    // stuck for minutes, each publish call blocking ~10s and eventually
    // triggering a task-watchdog reboot.
    if(++publish_failure_count >= MAX_PUBLISH_FAILURES) {
      Serial.println("forcing mqtt reconnect after repeated publish failures");
      client->forceDisconnect();
      publish_failure_count = 0;
      connected = false;
    }
  }

  void Fridgecloud::resetConnection() {
    Serial.println("resetting cloud connection");
    connected = false;
    publish_failure_count = 0;

    for(auto &tunnel : tunnels) {
      tunnel.client.stop();
      if (tunnel.isUdp) {
        tunnel.udp.stop();
        tunnel.isUdp = false;
      }
      tunnel.connectionId = "";
      tunnel.sequence = 0;
      tunnel.openedAt = 0;
    }

    if(client) {
      // A new Wi-Fi link starts the backoff afresh: attempts made from a
      // socket's or a camera's setup network while one was paired say nothing
      // about the home network.
      client->resetReconnectBackoff();
      client->forceDisconnect();
    }
  }

  bool Fridgecloud::updateStatus(JsonDocument &status) {
    time_t now;
    struct tm * ptm;
    struct tm timeinfo;
    static bool overflow = false;

    if(!custom_mqtt) {
      if(++current_sample >= SAMPLE_INTERVAL) {
        size_t buffered;
        {
          BoxLock lock(box);
          buffered = status_buffer.size();
        }
        if(buffered >= MAX_BUFFER_LEN) {
          if(!overflow) {
            overflow = true;
            log("message-buffer-overflow", 1);
          }
          current_sample = 0;
          return false;
        }
        else {
          overflow = false;
        }

        auto epochTime = getTime();

        if(epochTime > 1000000000) { // ignore invalid system time
          status["timestamp"] = epochTime;

          char buf[512];
          size_t len = serializeJson(status, buf, sizeof(buf));
          BoxLock lock(box);
          status_buffer.emplace_back(buf, len);
          buffered = status_buffer.size();
        }

        current_sample = 0;
        Serial.println(buffered);

        return true;
      }
      return false;
    }
    else {
      std::vector<std::pair<String, String>> values;
      for(auto kv : status["sensors"].as<JsonObject>()) {
        String value = kv.value();
        values.emplace_back(topic_status + "/sensors/" + kv.key().c_str(), value);
      }
      for(auto kv : status["outputs"].as<JsonObject>()) {
        String value = kv.value();
        values.emplace_back(topic_status + "/outputs/" + kv.key().c_str(), value);
      }
      BoxLock lock(box);
      pending_direct.swap(values);
      return true;
    }
  }

  void Fridgecloud::uploadStatus() {
    for(;;) {
      const std::string* sample;
      {
        BoxLock lock(box);
        if(status_buffer.empty()) {
          return;
        }
        sample = &status_buffer.front();
      }
      // A single publish() can block ~10s when the socket is stuck
      // (errno 11 EAGAIN). Feed the WDT between iterations.
      esp_task_wdt_reset();
      if(!client->publish(topic_bulk.c_str(), sample->c_str())) {
        Serial.println("mqtt publish error");
        esp_task_wdt_reset();
        notePublishFailure();
        return;
      }
      {
        BoxLock lock(box);
        status_buffer.pop_front();
      }
      publish_failure_count = 0;
    }
  }

  void Fridgecloud::updateConfig(const char* data) {
    const time_t now = time(nullptr);
    // A change with no trustworthy time is undated, also over an older dated one: the cloud's copy then wins.
    noteConfigChanged(now >= CLOCK_SET ? now : 0);
    if(!connected) { return; }
    Serial.println("sending config to cloud");
    BoxLock lock(box);
    pending_config = data;
  }

  void Fridgecloud::noteConfigChanged(time_t at) {
    if(at == config_changed_at) {
      return;
    }
    config_changed_at = at;
    if(at) {
      fg::settings().setStr("config_at", std::to_string((long long)at).c_str());
    }
    else {
      fg::settings().erase("config_at");
    }
    fg::settings().commit();
  }

  void Fridgecloud::updateFirmware(std::string fw_id) {
    std::string update_url = api_url.c_str();
    update_url += "/device/firmware/";
    update_url += fw_id;
    update_url += "/firmware.bin";
    Serial.println(update_url.c_str());

    updateFirmwareFromUrl(update_url);
  }

  void Fridgecloud::updateFirmwareFromUrl(std::string update_url) {
    beginRadioWork();
    update_subject.next(true);

    WiFiClientSecure secure;
    HTTPClient http;

    Serial.println("Updating FW from URL:");
    Serial.println(update_url.c_str());

    beginHttp(http, secure, update_url);

    int httpResponseCode = http.GET();
    if (httpResponseCode == HTTP_CODE_OK) {
      Serial.print("HTTP Response code: ");
      Serial.println(httpResponseCode);

      // length of the image, -1 when the server sends no Content-Length header
      const int len = http.getSize();

      // Erase only as much OTA partition as we will actually write. Passing
      // UPDATE_SIZE_UNKNOWN (0xFFFFFFFF) forces a ~5-10s upfront full-2MB
      // erase during which TCP can stall and the OTA download fails on flaky
      // links. When Content-Length is missing fall back to the full erase.
      bool writable = Update.begin(len < 0 ? UPDATE_SIZE_UNKNOWN : (size_t)len);

      // create buffer for read
      uint8_t buff[128] = { 0 };

      // get tcp stream
      WiFiClient * stream = http.getStreamPtr();

      size_t received = 0;
      uint8_t percent = 0;
      const uint32_t started = millis();
      uint32_t last_byte = started;
      uint32_t last_frame = 0;
      auto display = ui.push<UpdateDisplay>();
      while(writable && http.connected() && (len < 0 || received < (size_t)len)) {
        // A peer that vanished without closing leaves the connection up for
        // good, and nothing regulates or answers the knob in here.
        const uint32_t now = millis();
        if(now - last_byte > DOWNLOAD_STALL_MS || now - started > DOWNLOAD_MAX_MS) {
          Serial.printf("update: given up after %u bytes\n", (unsigned)received);
          break;
        }
        // A frame takes longer to draw than many a packet to write.
        if(now - last_frame >= DOWNLOAD_FRAME_MS) {
          last_frame = now;
          ui.loop();
        }
        if(const size_t size = stream->available()) {
          // read up to 128 byte
          const size_t c = stream->readBytes(buff, ((size > sizeof(buff)) ? sizeof(buff) : size));
          writable = Update.write(buff, c) == c;
          if(c > 0) {
            received += c;
            last_byte = millis();
          }
          if(len > 0 && percent != received * 100 / (size_t)len) {
            percent = received * 100 / (size_t)len;
            Serial.printf("update: %u%%\n", (unsigned)percent);
            display->setPercent(percent);
            ui.wake(); // no step: one would reach the screen below
          }
        }
        delay(1);
        esp_task_wdt_reset();
      }

      // Only a whole image is handed over. Without a length the end of the
      // connection has to do, and the image's own checksum, which
      // Update.end() verifies, is what tells a cut one.
      const bool whole = writable && (len < 0 ? received > 0 && !http.connected() : received == (size_t)len);
      if (whole && Update.end(true)) { //true to set the size to the current progress
        Serial.println("Update done.\nRebooting...\n");
        ESP.restart();
      }
      Update.printError(Serial);
      Update.abort();
      ui.pop();
    }
    else {
      Serial.print("Error code: ");
      Serial.println(httpResponseCode);
    }
    // Free resources
    http.end();
    update_subject.next(false);
    radio_work = false;
  }

  std::string Fridgecloud::requestPairingCode() {
    WiFiClientSecure secure;
    HTTPClient http;
    std::string url = api_url.c_str();
    url += "/device/claimcode";
    beginHttp(http, secure, url);
    http.addHeader("Content-Type", "application/json");
    DynamicJsonDocument request(1024);
    request["device_id"] = device_id;
    request["password"] = mqtt_password;
    std::stringstream stream;
    serializeJson(request, stream);
    auto res = http.POST(stream.str().c_str());
    Serial.println(res);
    if(res == 200) {
      auto res_txt = http.getString();
      DynamicJsonDocument doc(1024);
      DeserializationError error = deserializeJson(doc, res_txt);
      if (error) {
        Serial.println("error parsing received command");
        return "";
      }
      std::string claim_code = doc["claim_code"].as<std::string>();
      return claim_code;
    }
    return "";
  }

  // Asks the cloud whether "change server" has to prompt for the join password:
  // 204 means it takes devices without one, 403 that it takes no new devices.
  // Anything else - 401, a server from before the HEAD route (404), no answer -
  // asks for the password as every build before this one did.
  Fridgecloud::RegistrationGate Fridgecloud::registrationGate(std::string api_url) {
    WiFiClientSecure secure;
    HTTPClient http;
    std::string url = api_url + "/device/register";
    beginHttp(http, secure, url);
    auto res = http.sendRequest("HEAD");
    http.end();
    Serial.println(res);
    if(res == 204) return RegistrationGate::OPEN;
    if(res == 403) return RegistrationGate::CLOSED;
    return RegistrationGate::PASSWORD;
  }

  bool Fridgecloud::registerWithCloud(std::string api_url, std::string password) {
    WiFiClientSecure secure;
    HTTPClient http;
    SettingsManager provisioning(NVS_PART, "fg_provisioning");

    std::string url = api_url + "/device/register";
    beginHttp(http, secure, url);
    http.addHeader("Content-Type", "application/json");
    DynamicJsonDocument request(1024);
    request["registration_password"] = password;
    request["device_type"] = HWTYPE;
    request["device_id"] = provisioning.getStr("device_id");
    request["username"] = provisioning.getStr("mqtt_user");
    request["password"] = provisioning.getStr("mqtt_password");
    std::stringstream stream;
    serializeJson(request, stream);
    auto res = http.POST(stream.str().c_str());
    Serial.println(res);
    if(res == 201) {
      auto res_txt = http.getString();
      DynamicJsonDocument doc(1024);
      DeserializationError error = deserializeJson(doc, res_txt);
      if (error) {
        Serial.println("error parsing received command");
      }
      else {
        std::string update_url = api_url.c_str();
        update_url += "/device/firmware/";
        update_url += doc["fw"].as<const char*>();
        update_url += "/firmware.bin";
        Serial.println(update_url.c_str());

        updateFirmwareFromUrl(update_url);
      }
    }
    return false;
  }


  void Fridgecloud::handleTunnelCloses() {
    if (!ui.isIdle()) {
      return;
    }

    for (int i = 0; i < Fridgecloud::TUNNEL_COUNT; ++i) {
        auto &t = tunnels[i];
        // UDP relays are connectionless — never auto-close them here; the cloud
        // tears them down explicitly with a {disconnected:true} tunnel_write.
        if (!t.isUdp && !t.client.connected() && t.openedAt > 0) {
          t.openedAt = 0;
          StaticJsonDocument<JSON_OBJECT_SIZE(3) + 32> message_json;
          message_json["connection_id"] = t.connectionId.c_str();
          message_json["sequence"] = t.sequence++;
          message_json["disconnected"] = true;

          char buf[128];
          serializeJson(message_json, buf, sizeof(buf));

          // Each publish() can block for the configured WiFiClient write
          // timeout. Feed the WDT between iterations so closing multiple
          // tunnels at once can never trip the task watchdog.
          esp_task_wdt_reset();
          client->publish(topic_tunnel_read.c_str(), buf);
          esp_task_wdt_reset();
        }
    }
  }

  void Fridgecloud::handleTunnelReads() {
    if (!ui.isIdle()) {
      return;
    }

    int packetCount = 0;
    for (int i = 0; i < Fridgecloud::TUNNEL_COUNT; ++i) {
        auto &t = tunnels[i];

        // UDP relay: forward each inbound datagram whole, tagged with the peer
        // host/port so the cloud-side P2P client can follow the camera's ports.
        if (t.isUdp && t.openedAt > 0) {
          static uint8_t udpBuf[1500];
          int sz;
          // Drain aggressively (UDP_PACKET_PER_LOOP_COUNT >> the TCP cap): an
          // undrained datagram is a lost datagram, and every loss stalls the
          // camera's sliding window.
          while ((sz = t.udp.parsePacket()) > 0 && packetCount <= UDP_PACKET_PER_LOOP_COUNT) {
            int len = t.udp.read(udpBuf, sizeof(udpBuf));
            if (len <= 0) break;
            std::string peerHost = t.udp.remoteIP().toString().c_str();
            uint16_t peerPort = t.udp.remotePort();
            std::string payloadEncoded = base64::encode(udpBuf, len);

            DynamicJsonDocument message_json(payloadEncoded.size() + 128);
            message_json["connection_id"] = t.connectionId.c_str();
            message_json["length"] = len;
            message_json["sequence"] = t.sequence++;
            message_json["udp"] = true;
            message_json["host"] = peerHost.c_str();
            message_json["port"] = peerPort;
            message_json["payload"] = payloadEncoded.c_str();

            std::string buf;
            serializeJson(message_json, buf);
            esp_task_wdt_reset();
            bool ok = client->publish(topic_tunnel_read.c_str(), buf.c_str());
            esp_task_wdt_reset();
            if (!ok) { notePublishFailure(); break; }
            packetCount++;
          }
          continue;
        }

        if (t.client.connected()) {
          char buffer[TUNNEL_PAYLOAD_LEN];
          size_t len = 0;
          while (t.client.available() && packetCount <= TUNNEL_PACKET_PER_LOOP_COUNT) {
            int c = t.client.read();
            buffer[len++] = static_cast<char>(c);

            if (len >= TUNNEL_PAYLOAD_LEN - 1 || (!t.client.available() && len > 0)) {
              std::string payloadEncoded = base64::encode(reinterpret_cast<const uint8_t*>(buffer), len);

              StaticJsonDocument<JSON_OBJECT_SIZE(4) + 32> message_json;
              message_json["connection_id"] = t.connectionId.c_str();
              message_json["length"] = static_cast<int>(len);
              message_json["sequence"] = t.sequence++;
              message_json["payload"] = payloadEncoded.c_str();

              char buf[384];
              serializeJson(message_json, buf, sizeof(buf));

              // Tunnel forwarding can issue up to TUNNEL_PACKET_PER_LOOP_COUNT
              // publishes in a row; without WDT feeds between them a stuck
              // socket would have the cumulative budget to reboot us.
              esp_task_wdt_reset();
              bool ok = client->publish(topic_tunnel_read.c_str(), buf);
              esp_task_wdt_reset();
              if (!ok) {
                t.client.stop();
                notePublishFailure();
                break;
              }

              packetCount++;
              len = 0;
            }
          }
        }
      }
  }
}
