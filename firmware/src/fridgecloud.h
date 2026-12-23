#pragma once

#include <atomic>
#include <memory>
#include <queue>
#include <deque>
#include <vector>
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>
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

  // The cloud connection. It runs on two tasks: netLoop() on a task of its own
  // does everything that waits on the network - the MQTT client, the tunnels,
  // every publish - and dispatch() on the loop task hands what arrived to the
  // hardware type. Between them there are only queues, under `box`, so a
  // broker that does not answer never holds up regulation or the display.
  class Fridgecloud {

    static constexpr unsigned int MAX_BUFFER_LEN = 120;
    static constexpr unsigned int SAMPLE_INTERVAL = 5;

    static constexpr unsigned int MAX_LOG_QUEUE_LEN = 32;
    static constexpr unsigned int MAX_INBOX_LEN = 6;
    static constexpr size_t MAX_INBOX_BYTES = 8192;
    // How long readings and log lines wait after a connect for the fetch the
    // loop task builds, so that the fetch goes out first.
    static constexpr uint32_t FETCH_FIRST_MS = 5000;

    // How long a firmware download may go without a byte, and how long it may
    // take in all. The outputs are off meanwhile. The server sends a lost
    // segment again at doubling gaps, so an outage of about 20 s can already
    // cost the attempt; the rollout repeats it.
    static constexpr uint32_t DOWNLOAD_STALL_MS = 30 * 1000;
    static constexpr uint32_t DOWNLOAD_MAX_MS = 15 * 60 * 1000;
    static constexpr uint32_t DOWNLOAD_FRAME_MS = 100;
    static constexpr uint32_t UPDATE_FAILED_SHOWN_MS = 10 * 1000;

    static constexpr unsigned int MAX_PACKET_SIZE = 4096;
    static constexpr unsigned int FETCH_DOCUMENT_SIZE = 4096;

    std::unique_ptr<EspMQTTClient> client;

    // Guards the queues below, never anything that waits on the network.
    SemaphoreHandle_t box;
    std::queue<std::pair<std::string, unsigned int>> log_queue;

    // What arrived for the hardware type, until the loop task takes it. That
    // can take minutes - a menu flow, a firmware download - while the
    // connection stays up. A configuration and a firmware id are kept, the
    // latest of each; commands and control values queue, and the oldest go
    // when there are too many (cam_relay repeats every 30 s).
    struct Inbound {
      enum Kind : uint8_t { CONFIG, FIRMWARE, COMMAND, CONTROL } kind;
      std::string output;   // the control topic's output
      String payload;
    };
    std::deque<Inbound> inbox;
    size_t inbox_bytes = 0;
    String inbound_config;
    String inbound_firmware;
    bool inbound_config_set = false;
    bool inbound_firmware_set = false;

    // Waiting for the network task: latest wins.
    std::string pending_fetch;
    std::string pending_config;
    std::vector<std::pair<String, String>> pending_direct;
    // The network task's own: whether this connection's fetch went out yet.
    bool fetch_sent = false;
    uint32_t connected_since = 0;
    // A menu flow that takes the radio to a setup network, or a firmware
    // download, is running: no connection attempts and no tunnels meanwhile -
    // a second TLS handshake beside it does not fit the heap.
    static std::atomic<bool> radio_work;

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
    // learns it without anyone touching the hardware, and one that holds an
    // older copy than a change made here while it was away takes the change.
    std::function<std::string()> config_reporter;

    // When the settings were last changed on the device itself, by its clock,
    // until a configuration from the cloud shows the cloud has heard: 0 for
    // none, and for a change made while the clock could not be trusted, which
    // the cloud's copy then wins over. In NVS (`config_at`), so a change made
    // offline is still dated after a reboot. The loop task's own.
    time_t config_changed_at = 0;
    // A clock below this was never set: the RTC lost its battery, or a type
    // without one has had no SNTP since it booted.
    static constexpr time_t CLOCK_SET = 1767225600;  // 2026-01-01
    void noteConfigChanged(time_t at);

    bool custom_mqtt = false;

    // std::deque so the drain path in uploadStatus() can pop the head in O(1)
    // instead of std::vector::erase(begin()) shifting up to MAX_BUFFER_LEN
    // strings every iteration. Only the network task removes entries, and
    // adding one leaves the others where they are, so it publishes the head
    // without holding the lock.
    std::deque<std::string> status_buffer;

    UserInterface& ui;

    std::atomic<bool> connected{false};
    bool wifi_connected = false;
    unsigned int current_sample = 0;

    // Set on (re)connecting: the loop task builds the fetch message, because the
    // settings it carries belong to that task.
    std::atomic<bool> fetch_due{false};

    // Set when a remote reboot command arrives. The restart waits for the
    // network task to flush the pending log messages.
    std::atomic<bool> reboot_requested{false};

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

    void receive(Inbound::Kind kind, const String& payload, std::string output = "");
    void handle(Inbound& message);
    std::string fetchMessage();
    bool publishPending(std::string& pending, const String& topic);
    void publishLogs();
    void publishDirectStatus();
    void uploadStatus();
    void resetConnection();
    void handleTunnelCloses();
    void handleTunnelReads();
    void notePublishFailure();

  public:
    Fridgecloud(UserInterface& ui) : box(xSemaphoreCreateMutex()), ui(ui) {}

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

    // Set by the loop task when radio work starts; its next dispatch() ends it.
    static void beginRadioWork() { radio_work = true; }

    std::string requestPairingCode();
    void init();
    void connect();
    bool updateStatus(JsonDocument &status);
    void updateConfig(const char* data);
    void log(std::string message, unsigned int severity = 0);

    // On the network task, over and over.
    void netLoop();
    // On the loop task, every pass: runs the hardware type's handlers for what
    // arrived.
    void dispatch();
    // Both in turn, for a firmware that runs everything on one task.
    void loop() { netLoop(); dispatch(); }

    void updateFirmware(std::string fw_id);
    void updateFirmwareFromUrl(std::string update_url);
    enum class RegistrationGate { PASSWORD, OPEN, CLOSED };
    RegistrationGate registrationGate(std::string url);
    bool registerWithCloud(std::string url, std::string password);
    inline bool directMode() { return custom_mqtt; }
    inline bool isConnected() const { return connected; }
    /** Lines waiting to be published; the queue drops what comes past MAX_LOG_QUEUE_LEN.
     *  Under `box`: the network task pops while the loop task asks. */
    size_t logQueueSize();
    static constexpr size_t logQueueCapacity() { return MAX_LOG_QUEUE_LEN; }
  };

}
