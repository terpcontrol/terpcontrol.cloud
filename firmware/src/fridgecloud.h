#pragma once

#include <memory>
#include <queue>
#include <deque>
#include <EspMQTTClient.h>
#include <HTTPClient.h>
#include <WiFiUdp.h>

#include "fghmi.h"
#include "settings.h"
#include "observeable.h"
#include "ArduinoJson.h"
#include <array>
#include <functional>
#include <string>

#define NVS_PART "nvs_ro"

#define UUID_LEN 128
#define TUNNEL_PAYLOAD_LEN 128
#define TUNNEL_PACKET_PER_LOOP_COUNT 5
// UDP relay (Terp Cam camera P2P): a snapshot is a burst of ~30 datagrams and the
// socket buffer is tiny, so the relay must drain far more per loop than the TCP
// tunnels — an undrained datagram is a lost one, and each loss stalls the
// camera's sliding window.
#define UDP_PACKET_PER_LOOP_COUNT 40

namespace fg {

  class Fridgecloud {

    static constexpr unsigned int MAX_BUFFER_LEN = 120;
    static constexpr unsigned int SAMPLE_INTERVAL = 5;
    static constexpr unsigned int UPLOAD_INTERVAL = 1;

    static constexpr unsigned int MAX_LOG_QUEUE_LEN = 32;

    static constexpr unsigned int MAX_PACKET_SIZE = 4096;
    static constexpr unsigned int FETCH_DOCUMENT_SIZE = 4096;

    std::unique_ptr<EspMQTTClient> client;
    std::queue<std::pair<std::string, unsigned int>> log_queue;

    String topic_configuration;
    String topic_fetch;
    String topic_status;
    String topic_bulk;
    String topic_log;
    String topic_firmware;
    String topic_command;
    String topic_control;
    String topic_tunnel_read;
    String topic_tunnel_write;


    std::string device_id;
    std::string mqtt_user;
    std::string mqtt_password;
    std::string mqtt_host;
    std::string mqtt_port;
    std::string mqtt_ca_cert;
    std::string api_url;
    bool mqtt_tls = false;

    Subject<const String &> config_subject;
    Subject<JsonDocument> command_subject;
    Subject<bool> update_subject;
    Subject<std::pair<std::string,std::string>> control_subject;

    // The settings the device runs, as the document it would publish after a
    // change on its own menu. Sent along with every fetch, so a cloud that holds
    // no configuration for the device - a fresh registration, a restored backup -
    // learns it without anyone touching the hardware. The cloud keeps it only
    // while it has none of its own; one it already holds is never replaced.
    std::function<std::string()> config_reporter;

    bool custom_mqtt = false;

    // std::deque so the drain path in uploadStatus() can pop the head in O(1)
    // instead of std::vector::erase(begin()) shifting up to MAX_BUFFER_LEN
    // strings every iteration.
    std::deque<std::string> status_buffer;

    UserInterface& ui;

    bool connected = false;
    unsigned int current_sample = 0;

    // Set when a remote reboot command arrives. The restart is deferred to
    // loop() so any pending log messages are flushed before the device resets.
    bool reboot_requested = false;

    // Count of consecutive failed client->publish() calls. When the socket
    // is stuck (LWIP send buffer full, errno 11) every publish blocks ~10s
    // and returns false. After MAX_PUBLISH_FAILURES we force-disconnect the
    // MQTT client to recover instead of starving the task watchdog.
    static constexpr unsigned int MAX_PUBLISH_FAILURES = 3;
    unsigned int publish_failure_count = 0;

    static constexpr int TUNNEL_COUNT = 3;
    struct Tunnel {
      WiFiClient client;
      // UDP tunnelling (for the Terp Cam camera's P2P transport): datagrams are
      // relayed whole with their peer host/port preserved, since UDP is
      // connectionless and the P2P client talks to several camera ports.
      WiFiUDP udp;
      bool isUdp = false;
      std::string connectionId = "";
      unsigned int sequence = 0;
      TickType_t openedAt = 0;
    };
    std::array<Tunnel, TUNNEL_COUNT> tunnels;

    // A slot is in use if its TCP socket is connected or it holds an open UDP relay.
    // Non-const because WiFiClient::connected() is not a const method.
    inline bool tunnelActive(Tunnel& t) {
      return t.client.connected() || (t.isUdp && t.openedAt > 0);
    }

  public:
    Fridgecloud(UserInterface& ui) : ui(ui) {}

    template<class F> void onConfig(F&& callback) {
      config_subject.subscribe(callback);
    }

    template<class F> void reportConfigWith(F&& reporter) {
      config_reporter = reporter;
    }

    template<class F> void onCommand(F&& callback) {
      command_subject.subscribe(callback);
    }

    template<class F> void onUpdate(F&& callback) {
      update_subject.subscribe(callback);
    }

    template<class F> void onControl(F&& callback) {
      control_subject.subscribe(callback);
    }

    std::string requestPairingCode();
    void init();
    void connect();
    bool updateStatus(JsonDocument &status);
    void uploadStatus();
    void updateConfig(const char* data);
    void log(std::string message, unsigned int severity = 0);
    void loop();
    void resetConnection();
    void updateFirmware(std::string fw_id);
    void updateFirmwareFromUrl(std::string update_url);
    enum class RegistrationGate { PASSWORD, OPEN, CLOSED };
    RegistrationGate registrationGate(std::string url);
    bool registerWithCloud(std::string url, std::string password);
    void handleTunnelCloses();
    void handleTunnelReads();
    void publishFetchMessage();
    void notePublishFailure();
    inline bool directMode() { return custom_mqtt; }
    inline bool isConnected() const { return connected; }
    /** Lines waiting to be published; the queue drops what comes past MAX_LOG_QUEUE_LEN. */
    inline size_t logQueueSize() const { return log_queue.size(); }
    static constexpr size_t logQueueCapacity() { return MAX_LOG_QUEUE_LEN; }
  };

}
