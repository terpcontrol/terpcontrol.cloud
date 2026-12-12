#ifndef ESP_MQTT_CLIENT_H
#define ESP_MQTT_CLIENT_H

#include <ArduinoOTA.h>
#include <PubSubClient.h>
#include <vector>

#ifdef ESP8266

  #include <ESP8266WiFi.h>
  #include <ESP8266WebServer.h>
  #include <ESP8266mDNS.h>
  #include <ESP8266HTTPUpdateServer.h>

  #define DEFAULT_MQTT_CLIENT_NAME "ESP8266"
  #define ESPHTTPUpdateServer ESP8266HTTPUpdateServer
  #define ESPmDNS ESP8266mDNS
  #define WebServer ESP8266WebServer

#else // for ESP32

  #include <WiFiClient.h>
  #include <WiFiClientSecure.h>
  #include <WebServer.h>
  #include <ESPmDNS.h>
  #include "ESP32HTTPUpdateServer.h"

  #define DEFAULT_MQTT_CLIENT_NAME "ESP32"
  #define ESPHTTPUpdateServer ESP32HTTPUpdateServer

#endif

// The longest wait between two connection attempts while the broker stays
// unreachable. Every wait gets up to a quarter more at random, so a fleet that
// lost the broker together does not come back in one burst.
#define MQTT_RECONNECT_MAX_DELAY_MS (60 * 1000)

// A TLS handshake that has not finished by then is abandoned. The framework's
// default is 120 s, and a broker that accepts connections but never answers
// held every attempt that long.
#define MQTT_TLS_HANDSHAKE_TIMEOUT_S 30

void onConnectionEstablished(); // MUST be implemented in your sketch. Called once everythings is connected (Wifi, mqtt).

typedef std::function<void()> ConnectionEstablishedCallback;
typedef std::function<void(const String &message)> MessageReceivedCallback;
typedef std::function<void(const String &topicStr, const String &message)> MessageReceivedCallbackWithTopic;
typedef std::function<void()> DelayedExecutionCallback;

class EspMQTTClient
{
private:
  // Wifi related
  bool _handleWiFi;
  bool _wifiConnected;
  bool _connectingToWifi;
  unsigned long _lastWifiConnectiomAttemptMillis;
  unsigned long _nextWifiConnectionAttemptMillis;
  unsigned int _wifiReconnectionAttemptDelay;
  const char* _wifiSsid;
  const char* _wifiPassword;
  WiFiClient _wifiClient;
#ifndef ESP8266
  // Optional TLS transport. Stays unused unless enableTLS() is called, so the
  // default plaintext path is byte-for-byte unchanged for existing clients.
  WiFiClientSecure _wifiClientSecure;
  bool _tlsEnabled = false;
#endif
  // Points at whichever transport PubSubClient is actually driving, so socket
  // teardown (forceDisconnect) acts on the live client regardless of TLS.
  Client* _activeClient = &_wifiClient;

  // MQTT related
  bool _mqttConnected;
  unsigned long _nextMqttConnectionAttemptMillis;
  unsigned int _mqttReconnectionAttemptDelay;
  const char* _mqttServerIp;
  const char* _mqttUsername;
  const char* _mqttPassword;
  const char* _mqttClientName;
  short _mqttServerPort;
  bool _mqttCleanSession;
  char* _mqttLastWillTopic;
  char* _mqttLastWillMessage;
  bool _mqttLastWillRetain;
  unsigned int _failedMQTTConnectionAttemptCount;

  // A broker connection attempt - DNS, TCP, TLS handshake, CONNECT/CONNACK -
  // runs in a task of its own, so a broker that accepts the connection but
  // never answers cannot hold the loop task. While it runs, the socket and
  // _mqttClient belong to that task: nothing else may touch them.
  enum ConnectOutcome : uint8_t { CONNECT_RUNNING, CONNECT_SUCCEEDED, CONNECT_FAILED };
  TaskHandle_t _connectTask = nullptr;
  volatile ConnectOutcome _connectOutcome = CONNECT_FAILED;
  volatile UBaseType_t _connectStackLeft = 0;
  bool _abandonConnect = false;
  unsigned long _connectStartedMillis = 0;

  PubSubClient _mqttClient;

  struct TopicSubscriptionRecord {
    String topic;
    MessageReceivedCallback callback;
    MessageReceivedCallbackWithTopic callbackWithTopic;
  };
  std::vector<TopicSubscriptionRecord> _topicSubscriptionList;

  // HTTP/OTA update related
  char* _updateServerAddress;
  char* _updateServerUsername;
  char* _updateServerPassword;
  WebServer* _httpServer;
  ESPHTTPUpdateServer* _httpUpdater;
  bool _enableOTA;

  // Delayed execution related
  struct DelayedExecutionRecord {
    unsigned long targetMillis;
    DelayedExecutionCallback callback;
  };
  std::vector<DelayedExecutionRecord> _delayedExecutionList;

  // General behaviour related
  ConnectionEstablishedCallback _connectionEstablishedCallback;
  bool _enableSerialLogs;
  unsigned int _connectionEstablishedCount; // Incremented before each _connectionEstablishedCallback call

public:
  EspMQTTClient(
    // port and client name are swapped here to prevent a collision with the MQTT w/o auth constructor
    const short mqttServerPort = 1883,
    const char* mqttClientName = DEFAULT_MQTT_CLIENT_NAME);

  /// Wifi + MQTT with no MQTT authentification
  EspMQTTClient(
    const char* wifiSsid,
    const char* wifiPassword,
    const char* mqttServerIp,
    const char* mqttClientName = DEFAULT_MQTT_CLIENT_NAME,
    const short mqttServerPort = 1883);

  /// Wifi + MQTT with MQTT authentification
  EspMQTTClient(
    const char* wifiSsid,
    const char* wifiPassword,
    const char* mqttServerIp,
    const char* mqttUsername,
    const char* mqttPassword,
    const char* mqttClientName = DEFAULT_MQTT_CLIENT_NAME,
    const short mqttServerPort = 1883);

  /// Only MQTT handling (no wifi), with MQTT authentification
  EspMQTTClient(
    const char* mqttServerIp,
    const short mqttServerPort,
    const char* mqttUsername,
    const char* mqttPassword,
    const char* mqttClientName = DEFAULT_MQTT_CLIENT_NAME);

  /// Only MQTT handling without MQTT authentification
  EspMQTTClient(
    const char* mqttServerIp,
    const short mqttServerPort,
    const char* mqttClientName = DEFAULT_MQTT_CLIENT_NAME);

  ~EspMQTTClient();

  // Optional functionality
  void enableDebuggingMessages(const bool enabled = true); // Allow to display useful debugging messages. Can be set to false to disable them during program execution
  void enableHTTPWebUpdater(const char* username, const char* password, const char* address = "/"); // Activate the web updater, must be set before the first loop() call.
  void enableHTTPWebUpdater(const char* address = "/"); // Will set user and password equal to _mqttUsername and _mqttPassword
  void enableOTA(const char *password = NULL, const uint16_t port = 0); // Activate OTA updater, must be set before the first loop() call.
  void enableMQTTPersistence(); // Tell the broker to establish a persistent connection. Disabled by default. Must be called before the first loop() execution
  void enableLastWillMessage(const char* topic, const char* message, const bool retain = false); // Must be set before the first loop() call.

#ifndef ESP8266
  // Switch the MQTT transport to TLS. Must be called before the first loop().
  // A CA certificate is required so the broker is authenticated; without one
  // this returns false and leaves the plaintext transport in place rather than
  // silently disabling verification. ESP32 only.
  bool enableTLS(const char* caCertPem);
#endif

  /// Main loop, to call at each sketch loop()
  void loop();

  // MQTT related
  bool setMaxPacketSize(const uint16_t size); // Pubsubclient >= 2.8; override the default value of MQTT_MAX_PACKET_SIZE
  bool publish(const String &topic, const String &payload, bool retain = false);
  // Called with true before and false after each publish: one can block for
  // seconds on a congested uplink, and the application may want to keep
  // something going meanwhile (local change).
  typedef void (*BlockingHook)(bool entering);
  static void setBlockingHook(BlockingHook hook) { _blockingHook = hook; }
  bool subscribe(const String &topic, MessageReceivedCallback messageReceivedCallback, uint8_t qos = 0);
  bool subscribe(const String &topic, MessageReceivedCallbackWithTopic messageReceivedCallback, uint8_t qos = 0);
  bool unsubscribe(const String &topic);   //Unsubscribes from the topic, if it exists, and removes it from the CallbackList.
  void setKeepAlive(uint16_t keepAliveSeconds); // Change the keepalive interval (15 seconds by default)
  inline void setMqttClientName(const char* name) { _mqttClientName = name; }; // Allow to set client name manually (must be done in setup(), else it will not work.)
  inline void setMqttServer(const char* server, const char* username = "", const char* password = "", const short port = 1883) { // Allow setting the MQTT info manually (must be done in setup())
    _mqttServerIp   = server;
    _mqttUsername   = username;
    _mqttPassword   = password;
    _mqttServerPort = port;
  };

  // Wifi related
  void setWifiCredentials(const char* wifiSsid, const char* wifiPassword);

  // Other
  void executeDelayed(const unsigned long delay, DelayedExecutionCallback callback);

  inline bool isConnected() const { return isWifiConnected() && isMqttConnected(); }; // Return true if everything is connected
  inline bool isWifiConnected() const { return _wifiConnected; }; // Return true if wifi is connected
  inline bool isMqttConnected() const { return _mqttConnected; }; // Return true if mqtt is connected

  // Force-disconnect the MQTT client (closes the underlying TCP socket).
  // Useful to recover from a half-open / stuck socket where writes block forever.
  // The library's main loop() will reconnect automatically after the regular
  // reconnection delay.
  void disconnect();

  // Hard-close the underlying TCP socket without writing an MQTT DISCONNECT
  // packet. Use this when writes are already failing with EAGAIN/ENOMEM;
  // PubSubClient::disconnect() itself may otherwise block/retry in write().
  // During a connection attempt the socket is the attempt's: its outcome is
  // discarded instead, and the next attempt follows after the regular delay.
  void forceDisconnect();

  // Bound how long the MQTT layer (PubSubClient) may wait on a single
  // socket read (CONNACK, keepalive PINGRESP, ...). Default is 15s, a large
  // share of the task watchdog once other blocking calls in the same loop
  // iteration add to it.
  inline void setSocketTimeout(uint16_t seconds) { _mqttClient.setSocketTimeout(seconds); };

  // Bound how long the transport may block: the TCP connect, and on the TLS
  // client a write that makes no progress (full send buffer). The plain
  // client's write retries EAGAIN up to 10 times whatever is set here. Set on
  // both clients by their own type: through a Client* it reached
  // Stream::setTimeout, a read timeout in milliseconds, and left the TLS
  // client at its 30 s default.
  void setWriteTimeout(uint32_t seconds);
  inline unsigned int getConnectionEstablishedCount() const { return _connectionEstablishedCount; }; // Return the number of time onConnectionEstablished has been called since the beginning.

  inline const char* getMqttClientName() { return _mqttClientName; };
  inline const char* getMqttServerIp() { return _mqttServerIp; };
  inline short getMqttServerPort() { return _mqttServerPort; };

  // Default to onConnectionEstablished, you might want to override this for special cases like two MQTT connections in the same sketch
  inline void setOnConnectionEstablishedCallback(ConnectionEstablishedCallback callback) { _connectionEstablishedCallback = callback; };

  // The delay before the first reconnection attempt, 15 seconds by default. It
  // doubles with every failed attempt, up to MQTT_RECONNECT_MAX_DELAY_MS.
  inline void setMqttReconnectionAttemptDelay(const unsigned int milliseconds) { _mqttReconnectionAttemptDelay = milliseconds; };

  // Allow to set the minimum delay between each WiFi reconnection attempt. 60 seconds by default.
  inline void setWifiReconnectionAttemptDelay(const unsigned int milliseconds) { _wifiReconnectionAttemptDelay = milliseconds; };

private:
  bool handleWiFi();
  bool handleMQTT();
  void onWiFiConnectionEstablished();
  void onWiFiConnectionLost();
  void onMQTTConnectionEstablished();
  void onMQTTConnectionLost();

  void connectToWifi();
  bool connectToMqttBroker();
  void startMqttConnectionAttempt();
  void finishMqttConnectionAttempt();
  unsigned long reconnectionDelay() const;
  static void connectTaskEntry(void* param);
  static BlockingHook _blockingHook;
  void processDelayedExecutionRequests();
  bool mqttTopicMatch(const String &topic1, const String &topic2);
  void mqttMessageReceivedCallback(char* topic, uint8_t* payload, unsigned int length);
};

#endif
