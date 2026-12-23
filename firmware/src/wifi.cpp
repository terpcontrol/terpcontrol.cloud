#include "wifi.h"
#include "lanscan.h"
#include "terpcam.h"
#include "busyui.h"

#include "settings.h"
#include <esp_task_wdt.h>
#include <esp_wifi.h>

#include <WiFiClient.h>
#include <DNSServerAsync.h>
#include <WebServer.h>
#include <ESPmDNS.h>
#include "ESP32HTTPUpdateServer.h"
#include <Update.h>

#include <ArduinoJson.h>
#include <EEPROM.h>
#include <algorithm>
#include <array>
#include <sstream>
#include <cctype>
#include <HTTPClient.h>

#include "fridgecloud.h"
#include "rebootwatchdog.h"

#include "html_compressed/index.html.h"

using fg::tr;
using fg::Text;

#define WIFI_SCAN_TIMEOUT 30000

static constexpr TickType_t SMART_SOCKET_RESEND_PERIOD = configTICK_RATE_HZ * 60;
static constexpr TickType_t SMART_SOCKET_MIN_SEND_INTERVAL = configTICK_RATE_HZ * 30;
static constexpr TickType_t SMART_SOCKET_FAILURE_BACKOFF = configTICK_RATE_HZ * 300;
static constexpr uint8_t SMART_SOCKET_FAILURES_BEFORE_BACKOFF = 3;
// An OFF that did not get through is what keeps a CO2 valve open, so its
// backoff starts here and doubles up to the one above, and the diary is told
// only after this many tries, about a minute of them. The failed ONs between
// them count too: on a short timer the OFFs alone never get that far.
static constexpr TickType_t SMART_SOCKET_OFF_BACKOFF = configTICK_RATE_HZ * 10;
static constexpr uint8_t SMART_SOCKET_OFF_FAILURES_TOLD = 9;

// A socket that keeps refusing commands has most likely been handed a different
// DHCP address. After this many failed commands it is looked up on the network
// again by its hardware id, instead of staying unreachable until somebody
// notices and pairs it a second time.
static constexpr uint8_t SMART_SOCKET_FAILURES_BEFORE_SEARCH = 10;
// Walking the subnet is not free, so one search covers every stale socket at
// once and no further search starts for a while afterwards.
static constexpr TickType_t SMART_SOCKET_SEARCH_COOLDOWN = configTICK_RATE_HZ * 900;
// Upper bound on the time one wifiTick() may spend commanding sockets. With a
// full table and an unreachable socket costing seconds, an exhaustive pass
// would starve the control loop.
static constexpr TickType_t SMART_SOCKET_TICK_BUDGET = configTICK_RATE_HZ * 2;
// Same idea for the pre-update flush, which runs in one go rather than per tick.
static constexpr TickType_t SMART_SOCKET_FLUSH_BUDGET = configTICK_RATE_HZ * 20;
// How often a reachable socket is asked for its hardware id: often enough that a
// row pointing at the wrong socket is noticed within minutes, rare enough next
// to the resend period to cost nothing worth measuring.
static constexpr TickType_t SMART_SOCKET_ID_PROBE_INTERVAL = configTICK_RATE_HZ * 600;
// A log message is serialised into a fixed 384 byte buffer, so every reported
// value has to stay well inside that. An address may be a 64 character
// hostname, which is what caps a socket_list chunk at three entries and bounds
// the role summary explicitly.
static constexpr size_t SOCKETS_PER_REPORT_CHUNK = 3;
static constexpr size_t MAX_REPORTED_VALUE_LEN = 288;
// A row is reported again when its state changes, but no more often than this.
// Without the re-report a socket that stopped answering would keep its last
// reported state forever; without the limit an output oscillating around its
// threshold would fill the log queue with tables.
static constexpr TickType_t SMART_SOCKET_REPORT_MIN_INTERVAL = configTICK_RATE_HZ * 30;
// Longest a cloud override or a socket timer may name. Both are bounded so the
// tick arithmetic below cannot overflow, and so a mistyped duration cannot
// outlive the reason for it by days.
static constexpr uint32_t SOCKET_HOLD_MAX_SECONDS = 86400;
// Longest address a row may carry. Three rows have to fit one log message, and
// the address is the only field of a row without a bound of its own — 40
// characters hold every IPv4 and every IPv6 literal (39 at most) and a short
// hostname.
static constexpr size_t SOCKET_ADDRESS_MAX_LEN = 40;
// One report row at its longest: a role name, the Tasmota MAC, the address, the
// state and an override or timer column, with a separator before each. The
// assertion is what stops a longer role name or a sixth column from quietly
// truncating a chunk into JSON the cloud cannot parse.
static constexpr size_t SOCKET_ROW_MAX_LEN = 15 + 12 + SOCKET_ADDRESS_MAX_LEN + 3 + 19 + 4;
static_assert(SOCKETS_PER_REPORT_CHUNK * (SOCKET_ROW_MAX_LEN + 1) <= MAX_REPORTED_VALUE_LEN,
              "a socket_list chunk has to fit inside what one log message carries");


namespace fg {
  // The display fits 21 characters per line at this text size and Adafruit_GFX
  // wraps whatever is longer by itself, so a line only has to report how many
  // rows it took for the next one to know where it starts. Values are printed
  // whole rather than shortened: an ssid or a url is only useful if all of it
  // is on the screen.
  static constexpr uint8_t CHARS_PER_LINE = SCREEN_WIDTH / 6;
  static constexpr uint8_t LINE_HEIGHT = 8;

  static uint8_t printWrapped(const std::string& text, uint8_t y) {
    UserInterface::display.setCursor(0, y);
    UserInterface::display.write(text.c_str());
    uint8_t rows = (text.size() + CHARS_PER_LINE - 1) / CHARS_PER_LINE;
    return y + (rows ? rows : 1) * LINE_HEIGHT;
  }

  PhoneSetupDash::PhoneSetupDash(std::string ip, std::function<void(void)> callback, std::string ssid) :
    ssid(ssid), ip(ip), callback(callback) {}


  // Two steps when the device is its own access point - join it, then open the
  // page - and only the second when the phone is already on the same network.
  // The starting row keeps either block off the top edge of the display.
  void PhoneSetupDash::draw() {
    UserInterface::display.setTextColor(SSD1306_WHITE); // Draw white text
    UserInterface::display.setTextSize(1);

    uint8_t y = ssid.empty() ? 24 : 12;

    if(!ssid.empty()) {
      y = printWrapped(tr(Text::CONNECT_TO_WIFI), y);
      y = printWrapped(ssid, y) + 4;
    }

    y = printWrapped(tr(Text::OPEN_IN_BROWSER), y);

    // An address of full length does not fit on one line behind the scheme.
    // Breaking between the two keeps it whole and typeable; letting the line
    // wrap on its own would strand the last digit or two on the next row.
    std::string url = "http://" + ip;
    if(url.size() > CHARS_PER_LINE) {
      y = printWrapped("http://", y);
      printWrapped(ip, y);
    }
    else {
      printWrapped(url, y);
    }
  }

  void PhoneSetupDash::prev() {}
  void PhoneSetupDash::next() {}
  void PhoneSetupDash::enter() {
    callback();
  }
  void PhoneSetupDash::hold() {}

  WifiStaDash::WifiStaDash(std::string ssid, std::string ip, float rssi, std::function<void(void)> callback) :
    ssid(ssid), ip(ip), rssi(rssi), callback(callback) {}


  void WifiStaDash::draw() {
    UserInterface::display.setTextColor(SSD1306_WHITE); // Draw white text
    UserInterface::display.setTextSize(1);

    std::stringstream value_print;
    value_print << tr(Text::CURRENT_CONNECTION);
    UserInterface::display.setCursor(1, 1);
    UserInterface::display.write(value_print.str().c_str());

    value_print.str(std::string());
    value_print << "SSID: " << ssid;
    UserInterface::display.setCursor(1, 15);
    UserInterface::display.write(value_print.str().c_str());

    value_print.str(std::string());
    value_print << "RSSI: " << rssi;
    UserInterface::display.setCursor(1, 25);
    UserInterface::display.write(value_print.str().c_str());

    value_print.str(std::string());
    value_print << "IP:   " << ip;
    UserInterface::display.setCursor(1, 35);
    UserInterface::display.write(value_print.str().c_str());
  }

  void WifiStaDash::prev() {}
  void WifiStaDash::next() {}
  void WifiStaDash::enter() {
    callback();
  }
  void WifiStaDash::hold() {}
}



#define GPIO_OUT_W1TS_REG (DR_REG_GPIO_BASE + 0x0008)
#define GPIO_OUT_W1TC_REG (DR_REG_GPIO_BASE + 0x000c)

#define DEFAULT_SSID_PREFIX "TERP_"
#define DEFAULT_HOSTNAME "terpcontrol"

static const std::array<std::string, 2> SMART_SOCKET_SSID_PREFIXES = {
  "cozylife-",
  "tasmota-",
};

// Terp Control Cam: the shipped unit is a VStarcam OEM ("Terp Cam Pro"). In setup
// mode it broadcasts an open AP "@IPC-<n>" and exposes the VStarcam CGI API on
// TCP 81 at 192.168.168.1 (creds admin/888888). Provisioning mirrors
// provisionSmartSocket: join the AP, drive set_wifi.cgi to move it onto the home
// network, and remember its P2P device id (DID). Once on the home wifi the camera
// firewalls down to the proprietary P2P transport, or - where pairing switched it
// on - to its own RTSP stream, so we key on the DID; the server pulls stills over
// the relay or the stream (enableTerpCamStream). The protocol notes are kept
// internally.
static const std::string TERP_CAM_SSID_PREFIX = "terpcam-";      // legacy placeholder
static const std::string TERP_CAM_AP_PREFIX = "@IPC-";           // real VStarcam setup AP
static const char* TERP_CAM_AP_BASE = "http://192.168.168.1:81"; // CGI server in AP mode
// The camera's published factory password. Only used to talk to a camera that
// still has it: pairing replaces it with a per-camera secret straight away.
static const char* TERP_CAM_AUTH = "loginuse=admin&loginpas=888888";
static const char* TERP_CAM_URL_NVS_KEY = "terpcam_url";         // legacy (RTSP url)
static const char* TERP_CAM_DID_NVS_KEY = "webcam_did";          // its printed id (realdeviceid)
static const char* TERP_CAM_IP_NVS_KEY = "webcam_ip";            // last address it answered on
static const char* TERP_CAM_UID_NVS_KEY = "webcam_uid";          // its P2P id (VSTH...)

std::string primary_ssid;
std::string primary_password;
std::string secondary_ssid;
std::string secondary_password;

bool loadWifiCredentials();
void saveWifiCredentials();
void InitalizeHTTPServer();
void startServerConfigPortal();
void stopServerConfigPortal();
std::vector<std::string> scanWifiNetworks();
bool isHexSegment(const std::string& value, size_t expected_len);
bool isSmartSocketSsid(const std::string& value);
std::vector<std::string> scanSmartSocketSsids();
std::string smartSocketDisplayName(const std::string& ssid);
std::string sanitizeSettingString(const std::string& value);
std::string trimSpaces(const std::string& value);
std::string urlEncode(const std::string& value);
bool httpGet(const char* url, std::string* response = nullptr);
bool parseSmartSocketIp(const std::string& body, std::string& socket_ip);
void delayWithWatchdog(uint32_t delay_ms);
bool provisionSmartSocket(const std::string& socket_role, const std::string& home_ssid, const std::string& home_password, std::string& socket_ip, std::string& error_message, const std::function<void(const char*)>& progress_callback);
bool isSocketRoleConnected(const std::string& role);
static std::string legacySocketRoleKey(const std::string& role);
static std::string legacySocketUserKey(const std::string& role);
static std::string legacySocketPasswordKey(const std::string& role);
static std::string defaultSocketAuthQuery();
static std::string readSocketId(const std::string& ip, const std::string& auth_query);
static void ensureSmartSocketsLoaded();
static void persistSmartSockets();
static bool canStoreAnotherSocket();
const std::vector<std::string>& getSocketRolesList();
std::vector<std::string> getSocketRoleOptions();
static std::string connectedSocketRolesCsv();
static void reportSocketsHardwareInfo();
static void reportSocketStateChanges();
static bool isTerpCamSsid(const std::string& value);
static bool isKnownSocketRole(const std::string& role);
static bool isDeployedSocketRole(const std::string& role);
static bool socketRoleRunsOnTimer(const std::string& role);
boolean createConfigurationAP();
bool connectToWifi(std::string ssid, std::string password);
static void switchLoadsOffForRadioWork();
static void pairingTxPowerLow();
static void pairingTxPowerFull();
static bool pairingTxPowerIsLow();
static void beforeSetupApVanishes();
static void afterSetupApVanished();

// Whether the station is configured for another network than the home one.
// Read from the station's own configuration, not from WiFi.SSID(): that is
// the access point's record, empty when it cannot be read (a link just lost)
// and possibly for a hidden network, which would send a device home every
// 30 s from the network it is on.
static bool stationLeftHome() {
  wifi_config_t cfg;
  if(esp_wifi_get_config(WIFI_IF_STA, &cfg) != ESP_OK) return false;
  return strncmp(reinterpret_cast<const char*>(cfg.sta.ssid), primary_ssid.c_str(), sizeof(cfg.sta.ssid)) != 0;
}


void handleNotFound();
void handleRoot();
void handleGetScan();
String formatBytes(size_t bytes);
String toStringIp(IPAddress ip);
String GetEncryptionType(byte thisType);
boolean isIp(String str);
void handleConfig();
void handleServerConfig();
boolean captivePortal();



// DNS server
const byte DNS_PORT = 53;
DNSServer dnsServer;

// Web server
WebServer server(80);

/* Soft AP network parameters */
IPAddress apIP(172, 20, 0, 1);
IPAddress netMsk(255, 255, 255, 0);

std::string ssid = "";
std::string ip = "";

unsigned long currentMillis = 0;
unsigned long startMillis;

/** Current WLAN status */
short status = WL_IDLE_STATUS;
bool server_active = false;

bool wifi_configured = false;

// One paired smart socket. Any number of them may share a role: every socket
// of a role is driven with the same target state, so a grow with four heaters
// on four sockets needs no extra roles.
struct SmartSocket {
  std::string role;
  std::string id;        // Tasmota MAC (uppercase hex); empty until learned
  std::string ip;
  std::string user;      // empty -> default admin
  std::string password;  // empty -> default (provisioning mqtt password)

  // What the roles that run on a timer repeat: on for so long, that often.
  // Stored with the row, so it survives a restart.
  uint32_t timer_on_s = 0;
  uint32_t timer_every_s = 0;
  TickType_t timer_cycle_tick = 0;

  // A cloud override, in RAM only. It is consulted before the timer and before
  // the role's target and dies with its expiry or with a reboot, which is what
  // stops anything outside the firmware holding a socket indefinitely.
  bool override_active = false;
  bool override_on = false;
  TickType_t override_until_tick = 0;

  bool initialized = false;
  bool last_target = false;
  // The socket took an OFF and was sent no ON since. While it is not, a socket
  // that should be off may still be on.
  bool off_confirmed = false;
  uint8_t missed_offs = 0;            // in a row, spaces the retries
  bool id_probed = false;
  // Whether the socket took the last command. A socket that stops answering
  // reports an unknown state rather than the last one it was told.
  bool state_known = false;
  TickType_t last_send_tick = 0;
  TickType_t disabled_until_tick = 0;
  TickType_t id_probe_tick = 0;
  uint8_t consecutive_failures = 0;   // drives the send backoff
  uint8_t failures_since_seen = 0;    // drives the network search
  bool failure_told = false;          // the diary has it, until a command gets through
  // What the last report said about this row, so a change can send the table
  // again. See socketReportSignature().
  uint8_t reported_signature = 0xFF;
};

static std::vector<SmartSocket> smart_sockets;
static bool smart_sockets_loaded = false;
// Counts every change the loop task makes to the table: rows added, removed or
// moved, a row re-addressed or commanded by hand. The network task syncs the
// table under the lock but lets go of it for each request; what it learnt from
// a request is only still true of the row when this has not moved meanwhile,
// and it may only write it while it holds the lock again (syncStillValid).
static uint32_t smart_sockets_epoch = 0;
// Every socket is driven off, whatever its role, timer or override says, from
// the moment a firmware update starts until the hardware type reports its
// outputs again - only after an update that did not land.
static bool smart_sockets_forced_off = false;
// A socket test pulses a socket by hand; the sync leaves the table alone while
// it runs, or it would cut the pulse short.
static bool smart_socket_test_running = false;
// The row the network task has a power request out for, -1 for none. Written
// by the network task only; the OTA flush waits for it.
static volatile int smart_socket_in_flight = -1;
static SmartSocketOutputStates smart_socket_output_states;
static bool smart_socket_outputs_reported = false;
static fg::Fridgecloud* smart_socket_cloud_handle = nullptr;
static fg::UserInterface* ui_handle = nullptr;

// Server the firmware image was built for. Also offered as the starting point
// when a new one is entered, so only the part that differs has to be typed.
static const char* DEFAULT_API_URL = "#API_URL_EXTERNAL#";

// Where a smart socket answers while it serves its pairing access point.
static const char* SMART_SOCKET_AP_IP = "192.168.4.1";

// Set while the server form is served over the home network. The form is
// answered from an HTTP handler, which does not have the cloud at hand.
static fg::Fridgecloud* server_config_cloud = nullptr;
static bool server_config_active = false;
static TickType_t server_config_opened = 0;

// The form stays reachable for this long. It is unauthenticated - whoever can
// reach it can point the device at any server - so it closes on its own
// instead of listening until the next reboot when nobody submits anything.
static constexpr TickType_t SERVER_CONFIG_TIMEOUT = configTICK_RATE_HZ * 600;

static fg::LanScan socket_search;
static TickType_t socket_search_allowed_tick = 0;
static bool socket_search_changed = false;

// An override of the module's own light output, held like a socket's: in RAM,
// with an expiry, so a reboot hands the light back to the day cycle.
static bool light_output_override_active = false;
static bool light_output_override_on = false;
static TickType_t light_output_override_until_tick = 0;
// What the last report said about that hold, so that its end - by expiry or by
// `auto` - is reported like a socket row's.
static uint8_t light_hold_reported_signature = 0;
// When the socket table was last reported, which is what the re-report on a
// state change is spaced out against.
static TickType_t last_socket_report_tick = 0;
// The next pass reports the table whatever the spacing says. Set by an override
// command - a hold sent again with another length changes nothing the signature
// sees, and whoever sent it is waiting to see it taken - and by a report that
// had to wait for the connection.
static bool socket_report_due = false;

static TickType_t socketRoleMinSendInterval(const std::string& role);
static std::string socketAuthQuery(const SmartSocket& socket);
static bool sendSocketPower(const SmartSocket& socket, bool turn_on);
static bool socketOverrideHolds(SmartSocket& socket);
static bool socketTarget(SmartSocket& socket, bool& drive);
static uint8_t socketReportSignature(SmartSocket& socket);
static void noteSocketCommandSent(SmartSocket& socket);
static void syncSmartSockets();
static void tickAuxDeviceSearch();
static std::vector<std::string> socketAuthQueries();
static bool applyDiscoveredSocketHost(const fg::LanScan::Host& host);
static SmartSocket* findSocketById(const std::string& id, const SmartSocket* except);
static bool releaseStaleSocketAddress(const std::string& ip, const SmartSocket* owner);
static void finishSocketSearch(unsigned matched);
static std::string smartSocketLabel(size_t index);

bool initializeWifi() {
  WiFi.persistent(false);
  WiFi.disconnect();
  WiFi.setAutoReconnect(true);
  WiFi.setAutoConnect(true);

  //handleRoot();

  WiFi.setHostname(DEFAULT_HOSTNAME); // Set the DHCP hostname assigned to ESP station.

  if (loadWifiCredentials()) // Load WLAN credentials for WiFi Settings
  {
    Serial.println(F("Valid Credentials found."));
    wifi_configured = true;
    WiFi.mode(WIFI_STA);

    Serial.println(primary_ssid.c_str());

    if(connectToWifi(primary_ssid, primary_password)) {
      return true;
    }
  }
  else {
    Serial.println(F("NO Valid Credentials found."));
  }
  return true;
}

void wifiTick() {
  static TickType_t last_conncheck = xTaskGetTickCount();
  static TickType_t last_reconnect_attempt = 0;

  if(server_active) {
    server.handleClient();
  }

  // Nothing else can be on top of the url screen while the form is open: it
  // only reacts to the click that closes it, so popping it here is safe.
  if(server_config_active && xTaskGetTickCount() - server_config_opened > SERVER_CONFIG_TIMEOUT) {
    stopServerConfigPortal();
    ui_handle->pop();
  }

  if(wifi_configured && xTaskGetTickCount() - last_conncheck > 30000) {
    last_conncheck = xTaskGetTickCount();
    if(!wifiIsConnected()) {
      Serial.printf("[wifi] disconnected, status=%d\n", WiFi.status());
      WiFi.mode(WIFI_STA);
      WiFi.setAutoReconnect(true);
      WiFi.reconnect();
      last_reconnect_attempt = xTaskGetTickCount();
    }
    else if(stationLeftHome()) {
      // Joining a camera's or a socket's open setup AP sets the station to it,
      // and a reconnect returns there. Every such join runs inside a menu
      // action, never while this runs, so another network here is one left
      // behind - and from it the device reaches no cloud.
      Serial.println("[wifi] station set to another network than home, going back");
      connectToWifi(primary_ssid, primary_password);
    }
    else if(last_reconnect_attempt > 0) {
      Serial.println("[wifi] reconnected");
      last_reconnect_attempt = 0;
    }
  }

  // If the SDK auto-reconnect has not recovered after a while, restart the
  // station interface and issue a fresh begin().  Keep this path infrequent:
  // WiFi.begin() is blocking-ish and can starve other loop work if spammed.
  if(wifi_configured && !wifiIsConnected() && last_reconnect_attempt > 0 &&
     xTaskGetTickCount() - last_reconnect_attempt > 120000) {
    Serial.println("[wifi] reconnect timeout, restarting STA");
    WiFi.disconnect(false, false);
    WiFi.mode(WIFI_OFF);
    delay(100);
    WiFi.mode(WIFI_STA);
    WiFi.setAutoReconnect(true);
    WiFi.setAutoConnect(true);
    if(primary_password != "") {
      WiFi.begin(primary_ssid.c_str(), primary_password.c_str());
    }
    else {
      WiFi.begin(primary_ssid.c_str());
    }
    last_reconnect_attempt = xTaskGetTickCount();
  }

  reportSocketStateChanges();

  fg::terpCamReportPending(smart_socket_cloud_handle);
  tickAuxDeviceSearch();
}

bool wifiNetTickWanted() {
  // Read without the lock, as a hint: a device without sockets need not ask
  // for it every 50 ms.
  return smart_socket_outputs_reported && !smart_sockets.empty();
}

bool wifiNetTick() {
  if(smart_socket_outputs_reported && !smart_socket_test_running) {
    syncSmartSockets();
  }
  return fg::busyui::netHolds();
}

// A socket test started meanwhile also bumps nothing: it is checked here.
static bool syncStillValid(uint32_t epoch) {
  return epoch == smart_sockets_epoch && fg::busyui::netHolds() && !smart_socket_test_running;
}

void wifiReportSmartSocketOutputs(const SmartSocketOutputStates& states) {
  smart_socket_output_states = states;
  smart_socket_outputs_reported = true;
  smart_sockets_forced_off = false;
}

void wifiForceAllSmartSocketsOff() {
  // Called synchronously when a firmware update starts. The OTA download
  // holds the lock until reboot, so the network task will not sync the
  // sockets again to flush the cached state. We therefore
  // push the OFF command to every socket right here, bypassing the rate
  // limiter / resend throttle. The cached state and per-role sync state are
  // also marked OFF so control resumes consistently if the update aborts
  // (updateFirmwareFromUrl returns without rebooting on failure).
  //
  // The table is read from NVS first: an update can arrive before anything else
  // has had a reason to load it, and an empty table would silently leave every
  // socket-driven output on for the whole download.
  ensureSmartSocketsLoaded();

  SmartSocketOutputStates off;  // all fields default to false
  smart_socket_output_states = off;
  smart_socket_outputs_reported = true;
  // Each request below lets the network task in, and its sync must not switch
  // back on what this switches off: a pump on its timer, an override.
  smart_sockets_forced_off = true;
  for(auto& socket : smart_sockets) {
    socket.override_active = false;
  }
  // A request the sync has out right now was decided before: its result is
  // dropped, and its row gets another OFF once it is through.
  ++smart_sockets_epoch;
  const int in_flight = smart_socket_in_flight;

  // Bounded like the regular control pass: a table full of unreachable sockets
  // would otherwise hold the update up for minutes. Whatever is not reached
  // here still switches itself off — every socket is provisioned with a
  // PulseTime watchdog that expires once our resends stop.
  const TickType_t deadline = xTaskGetTickCount() + SMART_SOCKET_FLUSH_BUDGET;
  const auto sendOff = [](SmartSocket& socket) {
    esp_task_wdt_reset();
    socket.state_known = sendSocketPower(socket, false);
    socket.off_confirmed = socket.off_confirmed || socket.state_known;
  };
  for(auto& socket : smart_sockets) {
    sendOff(socket);
    socket.last_target = false;
    socket.last_send_tick = xTaskGetTickCount();
    socket.initialized = true;
    socket.consecutive_failures = 0;
    socket.disabled_until_tick = 0;
    // Sockets past the budget keep their previous sync state on purpose: an
    // aborted update then still sees a state change (or a resend) for them,
    // instead of a cached OFF that matches a socket which is really still on.
    if((int32_t)(deadline - xTaskGetTickCount()) <= 0) {
      break;
    }
  }
  if(in_flight >= 0 && (size_t)in_flight < smart_sockets.size()) {
    // Its request may land after the OFF above. Two connect and read timeouts
    // are as long as it can take.
    for(int waited = 0; smart_socket_in_flight == in_flight && waited < 7000; waited += 100) {
      delayWithWatchdog(100);
    }
    smart_sockets[(size_t)in_flight].off_confirmed = false;
    sendOff(smart_sockets[(size_t)in_flight]);
  }
  // One lost on the way is sent again: the next chance comes only after the
  // download, and a socket added by its address has no PulseTime to end it.
  for(int again = 0; again < 2; ++again) {
    for(auto& socket : smart_sockets) {
      if(!socket.off_confirmed && (int32_t)(deadline - xTaskGetTickCount()) > 0) {
        sendOff(socket);
      }
    }
  }
  esp_task_wdt_reset();
}

// The table holds one row per physical socket, so a hardware id belongs to at
// most one of them.
static SmartSocket* findSocketById(const std::string& id, const SmartSocket* except) {
  if(id.empty()) {
    return nullptr;
  }
  for(auto& socket : smart_sockets) {
    if(&socket != except && socket.id == id) {
      return &socket;
    }
  }
  return nullptr;
}

// An address belongs to one socket at a time. When a row is shown to sit at an
// address, every other row still storing it has a stale one — a socket was
// re-paired, or DHCP handed its lease to somebody else — and keeping it would
// switch, and eventually adopt the identity of, a socket that is not its own.
// The row loses the address instead: with a hardware id the network search
// finds its socket again, and without one the empty address is what tells the
// user it has to be entered anew.
static bool releaseStaleSocketAddress(const std::string& ip, const SmartSocket* owner) {
  if(ip.empty()) {
    return false;
  }

  bool released = false;
  for(auto& socket : smart_sockets) {
    if(&socket == owner || socket.ip != ip) {
      continue;
    }
    Serial.printf("[smart-socket] %s is not at %s any more\n", socket.role.c_str(), ip.c_str());
    socket.ip.clear();
    socket.initialized = false;
    socket.disabled_until_tick = 0;
    socket.failures_since_seen = SMART_SOCKET_FAILURES_BEFORE_SEARCH;
    released = true;
    if(smart_socket_cloud_handle != nullptr) {
      smart_socket_cloud_handle->log(std::string("message-smart-socket-address-lost:") + socket.role, 1);
    }
  }
  return released;
}

// Asks the socket at a row's address who it is: an occasional extra request,
// on a row that has just been commanded successfully.
//
// It learns the hardware id of anything paired before this firmware or added by
// address from the cloud, which starts without one — and without an id a socket
// cannot be found again once its address changes. It also keeps checking a row
// that has one, because a command succeeding says nothing about who answered
// it: addresses move (DHCP, a socket re-paired after a factory reset), and a
// row pointing at the wrong one would keep switching, and eventually take the
// identity of, a socket that belongs to another row.
static void verifySocketIdentity(SmartSocket& socket) {
  const TickType_t now = xTaskGetTickCount();
  if(socket.id_probed && (now - socket.id_probe_tick) < SMART_SOCKET_ID_PROBE_INTERVAL) {
    return;
  }
  socket.id_probed = true;
  socket.id_probe_tick = now;

  const uint32_t epoch = smart_sockets_epoch;
  const std::string id = readSocketId(socket.ip, socketAuthQuery(socket));
  if(!syncStillValid(epoch) || id.empty() || id == socket.id) {
    return;
  }

  // Either this row knows its socket and something else answers its address, or
  // it knows none and what answers is a socket another row already stands for.
  // Both mean the address is not this row's; the id is what it is found by, so
  // the address is what goes.
  if(!socket.id.empty() || findSocketById(id, &socket) != nullptr) {
    Serial.printf("[smart-socket] %s at %s answers as %s\n",
                  socket.role.c_str(), socket.ip.c_str(), id.c_str());
    socket.ip.clear();
    socket.initialized = false;
    // Nothing is going to fail its way up to a search: the row has no address
    // left to fail a command on.
    socket.failures_since_seen = SMART_SOCKET_FAILURES_BEFORE_SEARCH;
    if(smart_socket_cloud_handle != nullptr) {
      smart_socket_cloud_handle->log(std::string("message-smart-socket-address-lost:") + socket.role, 1);
    }
    persistSmartSockets();
    reportSocketsHardwareInfo();
    return;
  }

  socket.id = id;
  persistSmartSockets();
  reportSocketsHardwareInfo();
}

// Whether a row is told its target at the next chance rather than with the
// periodic resend: it changed, or the last OFF may not have got through.
static bool socketTargetPending(const SmartSocket& socket, bool target_on) {
  return !socket.initialized || socket.last_target != target_on || (!target_on && !socket.off_confirmed);
}

// False once the table changed during the request: `socket` may be gone.
static bool syncSmartSocket(SmartSocket& socket, bool target_on) {
  const TickType_t now = xTaskGetTickCount();
  const bool pending = socketTargetPending(socket, target_on);
  const bool periodic_resend = socket.initialized && (now - socket.last_send_tick >= SMART_SOCKET_RESEND_PERIOD);

  // Tick comparisons are signed differences throughout: xTaskGetTickCount()
  // wraps every ~49 days, and comparing absolute values would leave a socket
  // backed off for weeks across the wrap. A backoff that failed ONs started
  // does not hold up the OFF that follows them.
  if(!target_on && socket.last_target) {
    socket.disabled_until_tick = now;
    socket.consecutive_failures = 0;
    socket.missed_offs = 0;
  }
  if((int32_t)(socket.disabled_until_tick - now) > 0) {
    return true;
  }

  if(!pending && !periodic_resend) {
    return true;
  }

  // Do not hammer HTTP smart sockets when an output oscillates around its
  // threshold (notably PID heater output >0 / ==0). During a bad uplink this
  // quickly exhausts LWIP sockets/buffers and shows up as errno 11 / socket
  // 105, followed by a LoadProhibited panic in WiFiClient/HTTPClient.
  if(socket.initialized && (now - socket.last_send_tick < socketRoleMinSendInterval(socket.role))) {
    return true;
  }

  // Noted before the request: what comes of it is dropped when the table
  // changes meanwhile, but the socket may have switched on all the same.
  if(target_on) {
    socket.off_confirmed = false;
    socket.missed_offs = 0;
  }
  const uint32_t epoch = smart_sockets_epoch;
  smart_socket_in_flight = (int)(&socket - smart_sockets.data());
  const bool ok = sendSocketPower(socket, target_on);
  smart_socket_in_flight = -1;
  if(!syncStillValid(epoch)) {
    return false;
  }
  socket.state_known = ok;
  socket.last_send_tick = now;
  if(ok) {
    socket.off_confirmed = !target_on;
    socket.missed_offs = 0;
    socket.consecutive_failures = 0;
    socket.failures_since_seen = 0;
    socket.failure_told = false;
    verifySocketIdentity(socket);
    if(!syncStillValid(epoch)) {
      return false;
    }
  }
  else {
    if(socket.consecutive_failures < 255) {
      ++socket.consecutive_failures;
    }
    if(socket.failures_since_seen < 255) {
      ++socket.failures_since_seen;
    }
    const bool off_missed = !target_on && !socket.off_confirmed;
    if(off_missed && socket.missed_offs < 255) {
      ++socket.missed_offs;
    }
    // Counted from the end of the request, so that a socket that times out
    // leaves the others of the table their turn.
    socket.last_send_tick = xTaskGetTickCount();
    if(socket.consecutive_failures >= SMART_SOCKET_FAILURES_BEFORE_BACKOFF) {
      // A single command lost on the Wi-Fi is sent again by itself and is
      // nothing to tell a grower. A socket that misses several in a row is,
      // once, until it answers again.
      if(!socket.failure_told && smart_socket_cloud_handle != nullptr &&
         (!off_missed || socket.failures_since_seen >= SMART_SOCKET_OFF_FAILURES_TOLD)) {
        socket.failure_told = true;
        std::string message = std::string("message-smart-socket-cmd-failed:") + socket.role + ":" + (target_on ? "on" : "off");
        smart_socket_cloud_handle->log(message, 1);
      }
      TickType_t backoff = SMART_SOCKET_FAILURE_BACKOFF;
      if(off_missed) {
        const int doublings = std::min((socket.missed_offs - 1) / SMART_SOCKET_FAILURES_BEFORE_BACKOFF, 5);
        backoff = std::min(SMART_SOCKET_FAILURE_BACKOFF, SMART_SOCKET_OFF_BACKOFF << doublings);
      }
      Serial.printf("[smart-socket] backing off role=%s ip=%s failures=%u for=%us\n",
                    socket.role.c_str(), socket.ip.c_str(), (unsigned)socket.failures_since_seen,
                    (unsigned)(backoff / configTICK_RATE_HZ));
      socket.disabled_until_tick = socket.last_send_tick + backoff;
      socket.consecutive_failures = 0;
    }
  }
  socket.last_target = target_on;
  socket.initialized = true;
  return true;
}

static bool socketTargetForRole(const std::string& role) {
  if(role == "dehumidifier") return smart_socket_output_states.dehumidifier_on;
  if(role == "heater") return smart_socket_output_states.heater_on;
  if(role == "light") return smart_socket_output_states.light_on;
  if(role == "secondary_light") return smart_socket_output_states.secondary_light_on;
  if(role == "co2") return smart_socket_output_states.co2_on;
  if(role == "humidifier") return smart_socket_output_states.humidifier_on;
  // Exhaust and dehumidifier are one output under two names - dehumidifying or
  // cooling, as the mode decides: a fridge's socket is called dehumidifier, a
  // tent's exhaust.
  if(role == "exhaust") return smart_socket_output_states.dehumidifier_on;
  if(role == "circulation" || role == "fan") return smart_socket_output_states.running;
  // A pump and a custom timer run on the row's own timer, a manual socket only
  // on an override, and a socket with no role is not driven at all.
  return false;
}

// Whether an override is holding this row right now. An expired one is
// forgotten rather than left to the tick comparison: the tick counter wraps
// every ~49 days, and a deadline long in the past would eventually read as
// being in the future again.
static bool socketOverrideHolds(SmartSocket& socket) {
  if(!socket.override_active) {
    return false;
  }
  if((int32_t)(socket.override_until_tick - xTaskGetTickCount()) > 0) {
    return true;
  }
  socket.override_active = false;
  return false;
}

// Where in its cycle a timed socket is. The cycle start is carried forward a
// whole period at a time, so the unsigned difference stays smaller than one
// period and the ~49 day tick wrap goes unnoticed.
static bool socketTimerTarget(SmartSocket& socket) {
  if(socket.timer_on_s == 0 || socket.timer_every_s == 0) {
    return false;
  }
  const TickType_t period = (TickType_t)socket.timer_every_s * configTICK_RATE_HZ;
  TickType_t elapsed = xTaskGetTickCount() - socket.timer_cycle_tick;
  if(elapsed >= period) {
    socket.timer_cycle_tick += period * (elapsed / period);
    elapsed = xTaskGetTickCount() - socket.timer_cycle_tick;
  }
  return elapsed < (TickType_t)socket.timer_on_s * configTICK_RATE_HZ;
}

// What a socket should be doing, in the order the three answers override each
// other: a cloud override first, then the row's timer, then the target its role
// follows - except a heater in air that is already far too warm, which is off. `drive` says whether there is an answer at all — a socket with no
// role and no override is one nobody assigned, so the module leaves it alone
// and its own watchdog decides what happens to it.
static bool socketTarget(SmartSocket& socket, bool& drive) {
  drive = true;
  if(smart_sockets_forced_off) {
    return false;
  }
  // The heater is cut once the air is well above its target, however the
  // control loop ends up, and an override is one more way a heater socket
  // could be held on - for up to a day, whatever the temperature does. So it
  // is cut with the rest. The override itself stays, and the socket follows it
  // again once the air has cooled.
  if(socket.role == "heater" && smart_socket_output_states.heater_too_warm) {
    return false;
  }
  if(socketOverrideHolds(socket)) {
    return socket.override_on;
  }
  if(socketRoleRunsOnTimer(socket.role)) {
    return socketTimerTarget(socket);
  }
  if(socket.role.empty()) {
    drive = false;
    return false;
  }
  return socketTargetForRole(socket.role);
}

// A socket nobody drives knows nothing about itself: the module stops
// commanding it, so what it does next is between it and its own watchdog.
static void releaseUndrivenSocket(SmartSocket& socket) {
  socket.initialized = false;
  socket.state_known = false;
}

static void syncSmartSockets() {
  static size_t resend_cursor = 0;

  if(smart_sockets.empty()) {
    return;
  }

  // Every socket here is an HTTP request to a possibly-unreachable device, and
  // an unreachable one costs seconds. Bound the pass and feed the WDT between
  // sockets, so a table full of timeouts can neither hold the network task up
  // for long nor panic the task watchdog.
  const TickType_t deadline = xTaskGetTickCount() + SMART_SOCKET_TICK_BUDGET;

  // Changed targets first. The CO2 valve is opened and closed again within a
  // couple of seconds, and a plain round-robin over a full table would stretch
  // that pulse well past its intended length.
  for(auto& socket : smart_sockets) {
    bool drive = true;
    const bool target = socketTarget(socket, drive);
    if(!drive) {
      releaseUndrivenSocket(socket);
      continue;
    }
    if(!socketTargetPending(socket, target)) {
      continue;
    }
    esp_task_wdt_reset();
    if(!syncSmartSocket(socket, target)) {
      return;
    }
    esp_task_wdt_reset();
    if((int32_t)(deadline - xTaskGetTickCount()) <= 0) {
      return;
    }
  }

  // Then the periodic resend, round-robin so that running out of budget always
  // leaves a different part of the table for the next pass.
  for(size_t i = 0; i < smart_sockets.size(); ++i) {
    if(resend_cursor >= smart_sockets.size()) {
      resend_cursor = 0;
    }
    SmartSocket& socket = smart_sockets[resend_cursor++];
    bool drive = true;
    const bool target = socketTarget(socket, drive);
    if(!drive) {
      releaseUndrivenSocket(socket);
      continue;
    }
    esp_task_wdt_reset();
    if(!syncSmartSocket(socket, target)) {
      return;
    }
    esp_task_wdt_reset();
    if((int32_t)(deadline - xTaskGetTickCount()) <= 0) {
      return;
    }
  }
}

float rssi = 0;

std::string ui_ssid;
std::string ui_password;
std::vector<std::string> scanned_ssids;
std::vector<std::string> scanned_smart_socket_ssids;
std::string custom_mqtt_server;
std::string custom_mqtt_user;
std::string custom_mqtt_port;
std::string custom_mqtt_pass;
std::string custom_mqtt_id;
uint8_t custom_mqtt_enabled;

// Tasmota PulseTime watchdog value per role. Values follow the Tasmota
// encoding: 1..111 = 0.1s steps, 112..64900 = (value - 100) seconds.
// The controller resends Power commands every ~60s, so the timeout has to
// outlive normal operation but expire quickly enough to avoid damage when
// the controller drops off the network. Each Power command restarts the
// timer (per Tasmota docs).
uint16_t socketRolePulseTimeValue(const std::string& role) {
  if(role == "heater") return 400;            // 300s
  if(role == "dehumidifier") return 700;      // 600s
  if(role == "humidifier") return 700;        // 600s
  if(role == "co2") return 220;               // 120s
  if(role == "pump") return 220;              // 120s
  if(role == "light") return 1900;            // 1800s
  if(role == "secondary_light") return 1900;  // 1800s
  // Air keeps moving when the module falls silent: a fan left running is the
  // harmless end of a controller that stopped talking, where a fan switched
  // off in a closed tent is not.
  if(role == "exhaust") return 1900;          // 1800s
  if(role == "circulation") return 1900;      // 1800s
  if(role == "fan") return 1900;              // 1800s
  return 400;                                 // 300s default
}

// The seconds each role's socket is given, as `hardware-info:socket_pulse`
// reports them: Tasmota's own encoding turned back into seconds.
static uint32_t socketRolePulseSeconds(const std::string& role) {
  const uint16_t value = socketRolePulseTimeValue(role);
  return value > 111 ? (uint32_t)(value - 100) : (uint32_t)value / 10;
}

// Minimum interval between two HTTP commands for a role. The 30s default
// throttles outputs that oscillate around their threshold (e.g. the heater
// PID) to avoid exhausting LWIP sockets. CO2 is exempt: it fires at most one
// ON+OFF pair per ~120s injection window, so it needs a short interval to
// deliver its ~2s valve pulse (the OFF must follow the ON within seconds).
static TickType_t socketRoleMinSendInterval(const std::string& role) {
  // A role that runs on a timer is exempt for the same reason as CO2: its ON
  // is a pulse of seconds, and a 30s floor would stretch it past its length.
  if(role == "co2" || socketRoleRunsOnTimer(role)) return configTICK_RATE_HZ * 1;  // 1s
  return SMART_SOCKET_MIN_SEND_INTERVAL;                                           // 30s
}

static std::string defaultSocketAuthQuery() {
  // The default auth segment is constant for the lifetime of the device — the
  // MQTT password is set at provisioning and never rotates. Cache its
  // URL-encoded form on first valid use.
  static std::string cached_auth_query;
  if(cached_auth_query.empty()) {
    std::string mqtt_password = sanitizeSettingString(fg::settings().getStr("mqtt_pass"));
    if(mqtt_password.empty()) {
      fg::SettingsManager provisioning(NVS_PART, "fg_provisioning");
      mqtt_password = sanitizeSettingString(provisioning.getStr("mqtt_password"));
    }
    if(!mqtt_password.empty()) {
      cached_auth_query = "user=admin&password=" + urlEncode(mqtt_password) + "&";
    }
  }
  return cached_auth_query;
}

// Per-socket auth. Foreign sockets (added by address from the cloud) carry
// their own credentials; everything paired through the AP flow uses the default
// admin/mqtt_pass set during provisioning.
static std::string socketAuthQuery(const SmartSocket& socket) {
  if(socket.password.empty()) {
    return defaultSocketAuthQuery();
  }
  return "user=" + urlEncode(socket.user.empty() ? "admin" : socket.user) + "&password=" + urlEncode(socket.password) + "&";
}

// The distinct credential sets in use, for a network search that has to try
// them against unknown hosts.
static std::vector<std::string> socketAuthQueries() {
  std::vector<std::string> queries;
  const std::string fallback = defaultSocketAuthQuery();
  if(!fallback.empty()) {
    queries.push_back(fallback);
  }
  for(const auto& socket : smart_sockets) {
    const std::string query = socketAuthQuery(socket);
    if(!query.empty()) {
      queries.push_back(query);
    }
  }
  return queries;
}

static bool sendSocketPower(const SmartSocket& socket, bool turn_on) {
  const std::string auth_query = socketAuthQuery(socket);
  if(socket.ip.empty() || auth_query.empty()) {
    return false;
  }

  // Big enough for the whole request: a socket's own credentials are up to 48
  // characters each, and url-encoding can triple that.
  char url[512];
  snprintf(url, sizeof(url), "http://%s/cm?%scmnd=%s",
           socket.ip.c_str(),
           auth_query.c_str(),
           turn_on ? "Power%20On" : "Power%20Off");
  return httpGet(url);
}

// Tasmota reports its MAC in `Status 5`; that is what a socket is recognised by
// once its address has changed.
static std::string readSocketId(const std::string& ip, const std::string& auth_query) {
  if(ip.empty() || auth_query.empty()) {
    return std::string();
  }

  char url[512];
  snprintf(url, sizeof(url), "http://%s/cm?%scmnd=Status%%205", ip.c_str(), auth_query.c_str());
  std::string body;
  if(!httpGet(url, &body)) {
    return std::string();
  }

  const auto mac = body.find("\"Mac\":\"");
  if(mac == std::string::npos) {
    return std::string();
  }
  return fg::socketIdFromMac(body.c_str() + mac + 7);
}

bool sendSmartSocketPower(const std::string& role, bool turn_on) {
  bool ok = true;
  for(const auto& socket : smart_sockets) {
    if(socket.role != role) {
      continue;
    }
    esp_task_wdt_reset();
    ok = sendSocketPower(socket, turn_on) && ok;
  }
  return ok;
}

// Gives a row its role and address, from the cloud or from pairing. What was
// known of its state is no longer true of it, and a hold was meant for the
// socket or the job it had: a humidifier held on must not become an open CO2
// valve.
static void assignSocket(SmartSocket& socket, const std::string& role, const std::string& ip) {
  if(socket.role != role || socket.ip != ip) {
    socket.override_active = false;
  }
  socket.role = role;
  socket.ip = ip;
  socket.initialized = false;
  socket.off_confirmed = false;
  socket.missed_offs = 0;
  socket.consecutive_failures = 0;
  socket.failures_since_seen = 0;
  socket.failure_told = false;
  socket.disabled_until_tick = 0;
}

// A socket that was just commanded by hand is in a known state and its backoff
// is stale. `last_target` deliberately stays untouched, so the control loop
// still sees a pending change and re-asserts what it actually wants.
static void noteSocketCommandSent(SmartSocket& socket) {
  ++smart_sockets_epoch;
  socket.last_send_tick = xTaskGetTickCount();
  socket.initialized = true;
  socket.consecutive_failures = 0;
  socket.failures_since_seen = 0;
  socket.failure_told = false;
  socket.disabled_until_tick = 0;
}

// The German names the app uses; English keeps showing the role ids.
static std::string socketRoleLabel(const std::string& role) {
  if(fg::language() == fg::Lang::EN) return role;
  static const std::array<std::pair<const char*, const char*>, 12> names = {{
    {"dehumidifier", "Entfeuchter"}, {"heater", "Heizung"}, {"light", "Licht"},
    {"secondary_light", "Zweites Licht"}, {"co2", "CO2"}, {"humidifier", "Befeuchter"},
    {"exhaust", "Abluft"}, {"circulation", "Umluft"}, {"fan", "L" L_ue "fter"},
    {"pump", "Pumpe"}, {"custom_timer", "Eigener Timer"}, {"manual", "Manuell"},
  }};
  for(const auto& name : names) {
    if(role == name.first) return name.second;
  }
  return role;
}

// "3 slight 34CD": position, short role and the tail of the hardware id — two
// sockets sharing a role have to stay apart on a 21-character display.
static std::string smartSocketLabel(size_t index) {
  const SmartSocket& socket = smart_sockets[index];
  std::string label = std::to_string(index + 1) + " ";

  if(socket.role == "dehumidifier") label += tr(Text::ROLE_SHORT_DEHUMIDIFIER);
  else if(socket.role == "secondary_light") label += tr(Text::ROLE_SHORT_SEC_LIGHT);
  else if(socket.role == "heater") label += tr(Text::ROLE_SHORT_HEATER);
  else if(socket.role == "custom_timer") label += tr(Text::ROLE_SHORT_CUSTOM_TIMER);
  else label += socketRoleLabel(socket.role);

  if(socket.id.size() >= 4) {
    label += " " + socket.id.substr(socket.id.size() - 4);
  }
  return label;
}

static void showSmartSocketTestSelection(unsigned preselected_index) {
  if(smart_sockets.empty()) {
    ui_handle->push<fg::TextDisplay>(tr(Text::NO_SOCKET_PAIRED), 1, []() {
      ui_handle->pop();
    });
    return;
  }

  std::vector<std::string> options;
  options.push_back(tr(Text::BACK));
  for(size_t i = 0; i < smart_sockets.size(); ++i) {
    options.push_back(smartSocketLabel(i));
  }

  if(preselected_index >= options.size()) {
    preselected_index = 0;
  }

  auto picker = ui_handle->push<fg::SelectInput>(tr(Text::TEST_SOCKET), preselected_index, options, [](unsigned selected) {
    ui_handle->pop();

    if(selected == 0 || selected > smart_sockets.size()) {
      return;
    }

    const size_t socket_index = selected - 1;
    const unsigned index_for_return = selected;

    std::vector<std::string> actions = {tr(Text::BACK), tr(Text::TURN_ON), tr(Text::TURN_OFF)};
    auto picker = ui_handle->push<fg::SelectInput>(smartSocketLabel(socket_index), 0, actions, [socket_index, index_for_return](unsigned action_selected) {
      ui_handle->pop();

      if(action_selected == 0) {
        showSmartSocketTestSelection(index_for_return);
        return;
      }

      bool ok = false;
      if(socket_index < smart_sockets.size()) {
        ok = sendSocketPower(smart_sockets[socket_index], action_selected == 1);
        smart_sockets[socket_index].off_confirmed = ok && action_selected != 1;
        if(ok) {
          noteSocketCommandSent(smart_sockets[socket_index]);
        }
      }

      ui_handle->push<fg::TextDisplay>(ok ? tr(Text::COMMAND_SENT) : tr(Text::COMMAND_FAILED), 1, [index_for_return]() {
        ui_handle->pop();
        showSmartSocketTestSelection(index_for_return);
      });
    });
    picker->markCurrent(false);
  });
  picker->markCurrent(false);
}

// Manual counterpart to the background search. It blocks for as long as the
// sweep takes, which is why the background one waits for an idle display
// instead: somebody standing in this menu has asked for it and is watching,
// and the pairing flow above already blocks for longer than this.
static void runSocketSearchNow() {
  if(!wifiIsConnected()) {
    ui_handle->push<fg::TextDisplay>(tr(Text::NO_WIFI), 1, []() { ui_handle->pop(); });
    return;
  }
  if(smart_sockets.empty()) {
    ui_handle->push<fg::TextDisplay>(tr(Text::NO_SOCKET_PAIRED), 1, []() { ui_handle->pop(); });
    return;
  }

  socket_search.stop();
  if(!socket_search.start(socketAuthQueries())) {
    ui_handle->push<fg::TextDisplay>(tr(Text::SEARCH_FAILED), 1, []() { ui_handle->pop(); });
    return;
  }

  ui_handle->push<fg::TextDisplay>(tr(Text::SEARCHING));
  ui_handle->loop();

  unsigned matched = 0;
  socket_search_changed = false;
  while(!socket_search.tick([&matched](const fg::LanScan::Host& host) {
    matched += applyDiscoveredSocketHost(host) ? 1 : 0;
  })) {
    esp_task_wdt_reset();
  }
  finishSocketSearch(matched);

  ui_handle->pop();
  char message[32];
  snprintf(message, sizeof(message), tr(Text::SOCKETS_FOUND), matched, (unsigned)smart_sockets.size());
  ui_handle->push<fg::TextDisplay>(message, 1, []() {
    ui_handle->pop();
  });
}

static void runConnectSocketFlow() {
  if(!canStoreAnotherSocket()) {
    ui_handle->push<fg::TextDisplay>(tr(Text::SOCKET_LIMIT_REACHED), 1, []() {
      ui_handle->pop();
    });
    return;
  }

  ui_handle->push<fg::TextDisplay>(tr(Text::SCANNING));
  ui_handle->loop();

  scanned_smart_socket_ssids = scanSmartSocketSsids();
  std::vector<std::string> socket_options;
  socket_options.reserve(scanned_smart_socket_ssids.size() + 1);
  socket_options.push_back(tr(Text::BACK));
  for(const auto& socket_ssid : scanned_smart_socket_ssids) {
    socket_options.push_back(smartSocketDisplayName(socket_ssid));
  }

  ui_handle->pop();

  if(scanned_smart_socket_ssids.empty()) {
    ui_handle->push<fg::TextDisplay>(tr(Text::NO_SMART_SOCKET_FOUND), 1, []() {
      ui_handle->pop();
    });
    return;
  }

  auto picker = ui_handle->push<fg::SelectInput>(tr(Text::SELECT_SOCKET), 0, socket_options, [=](unsigned selected) {
    ui_handle->pop();

    if(selected == 0) {
      return;
    }

    std::string socket_ssid = scanned_smart_socket_ssids[selected - 1];
    if(!isSmartSocketSsid(socket_ssid)) {
      ui_handle->push<fg::TextDisplay>(tr(Text::INVALID_SOCKET), 1, []() {
        ui_handle->pop();
      });
      return;
    }

    std::vector<std::string> role_options = getSocketRoleOptions();
    auto picker = ui_handle->push<fg::SelectInput>(tr(Text::SELECT_ROLE), 0, role_options, [=](unsigned role_selected) {
      ui_handle->pop();

      if(role_selected == 0) {
        return;
      }

      const std::vector<std::string>& roles = getSocketRolesList();
      std::string socket_role = roles[role_selected];

      // From here the loop stands still while the radio joins the socket's
      // AP, provisions it and rejoins home: as for a camera.
      switchLoadsOffForRadioWork();
      ui_handle->push<fg::TextDisplay>(tr(Text::CONNECTING));
      ui_handle->loop();

      const std::string home_ssid = primary_ssid;
      const std::string home_password = primary_password;

      if(connectToWifi(socket_ssid, "")) {
        ui_handle->pop();
        ui_handle->push<fg::TextDisplay>(tr(Text::CONNECTED));
        ui_handle->loop();

        std::string socket_ip;
        std::string error_message;
        auto update_status = [](const char* message) {
          ui_handle->pop();
          ui_handle->push<fg::TextDisplay>(message);
          ui_handle->loop();
        };

        bool provisioned = provisionSmartSocket(socket_role, home_ssid, home_password, socket_ip, error_message, update_status);

        ui_handle->pop();
        if(provisioned) {
          ui_handle->push<fg::TextDisplay>(tr(Text::SOCKET_READY), 1, [socket_ip]() {
            Serial.print("smart socket ready: ");
            Serial.println(socket_ip.c_str());
            ui_handle->pop();
          });
        }
        else {
          ui_handle->push<fg::TextDisplay>(error_message.c_str(), 1, []() {
            ui_handle->pop();
          });
        }
      }
      else {
        // The failed join left the station set to the socket's open AP, and
        // the reconnect in wifiTick would join exactly that one.
        connectToWifi(home_ssid, home_password);
        ui_handle->pop();
        ui_handle->push<fg::TextDisplay>(tr(Text::CONN_FAILED), 1, []() {
          ui_handle->pop();
        });
      }
    });
    picker->markCurrent(false);
  });
  picker->markCurrent(false);
}

void showSmartSocketsUi(fg::UserInterface* ui, fg::Fridgecloud* cloud) {
  using namespace fg;
  ui_handle = ui;
  smart_socket_cloud_handle = cloud;
  ensureSmartSocketsLoaded();

  auto menu = ui->push<SelectMenu>(tr(Text::SMART_SOCKETS));
  menu->addBack(ui);

  menu->addOption(tr(Text::TEST_SOCKET), []() {
    showSmartSocketTestSelection(0);
  });

  menu->addOption(tr(Text::CONNECT_SOCKET), []() {
    if(!wifi_configured) {
      ui_handle->push<TextDisplay>(tr(Text::WIFI_NOT_CONFIGURED), 1, []() {
        ui_handle->pop();
      });
      return;
    }
    runConnectSocketFlow();
  });

  menu->addOption(tr(Text::FIND_SOCKETS), []() {
    runSocketSearchNow();
  });

  menu->addOption(tr(Text::SOCKET_DISCONNECT), []() {
    if(smart_sockets.empty()) {
      ui_handle->push<TextDisplay>(tr(Text::NO_SOCKET_PAIRED), 1, []() {
        ui_handle->pop();
      });
      return;
    }

    std::vector<std::string> disconnect_options;
    disconnect_options.push_back(tr(Text::BACK));
    for(size_t i = 0; i < smart_sockets.size(); ++i) {
      disconnect_options.push_back(smartSocketLabel(i));
    }

    auto picker = ui_handle->push<SelectInput>(tr(Text::DISCONNECT_SOCKET), 0, disconnect_options, [](unsigned selected) {
      ui_handle->pop();

      if(selected == 0 || selected > smart_sockets.size()) {
        return;
      }

      wifiRemoveSmartSocket(smart_sockets[selected - 1].role, (int)(selected - 1));

      ui_handle->push<TextDisplay>(tr(Text::SOCKET_DISCONNECTED), 1, []() {
        ui_handle->pop();
      });
    });
    picker->markCurrent(false);
  });
}

static bool isTerpCamSsid(const std::string& value) {
  if(value.rfind(TERP_CAM_SSID_PREFIX, 0) != 0) {
    return false;
  }

  // Same "<6 hex>-<4 hex>" suffix convention as the smart sockets.
  std::string suffix = value.substr(TERP_CAM_SSID_PREFIX.size());
  auto divider_pos = suffix.find('-');
  if(divider_pos == std::string::npos || suffix.find('-', divider_pos + 1) != std::string::npos) {
    return false;
  }

  return isHexSegment(suffix.substr(0, divider_pos), 6) && isHexSegment(suffix.substr(divider_pos + 1), 4);
}

// The real camera advertises the VStarcam setup AP "@IPC-<n>".
static bool isOkamCamSsid(const std::string& value) {
  return value.rfind(TERP_CAM_AP_PREFIX, 0) == 0;
}

// Pull `var <name>="value";` out of a VStarcam CGI response.
static std::string parseCamVar(const std::string& body, const char* name) {
  std::string needle = std::string("var ") + name + "=";
  auto pos = body.find(needle);
  if(pos == std::string::npos) {
    return "";
  }
  pos += needle.size();
  // value is either "quoted" or a bare token terminated by ';'
  if(pos < body.size() && body[pos] == '"') {
    auto end = body.find('"', pos + 1);
    if(end == std::string::npos) return "";
    return body.substr(pos + 1, end - pos - 1);
  }
  auto end = body.find(';', pos);
  return body.substr(pos, end == std::string::npos ? std::string::npos : end - pos);
}

// From get_wifi_scan_result.cgi, find the WPA authtype (ap_security) advertised
// for `ssid`. VStarcam's set_wifi.cgi authtype uses the same table as the scan's
// ap_security (4 = WPA2/AES). Returns 4 (the common case) when not found.
static int parseCamWifiAuthtype(const std::string& body, const std::string& ssid) {
  std::string needle = std::string("=\"") + ssid + "\"";
  size_t pos = 0;
  while((pos = body.find(needle, pos)) != std::string::npos) {
    // walk back to the ap_ssid[<idx>] token that owns this match
    auto lb = body.rfind('[', pos);
    auto rb = body.find(']', lb == std::string::npos ? 0 : lb);
    if(lb != std::string::npos && rb != std::string::npos && rb > lb) {
      std::string idx = body.substr(lb + 1, rb - lb - 1);
      std::string sec_key = "ap_security[" + idx + "]=";
      auto sp = body.find(sec_key);
      if(sp != std::string::npos) {
        sp += sec_key.size();
        return atoi(body.c_str() + sp);
      }
    }
    pos += needle.size();
  }
  return 4;
}

// Where the camera's CGI server answers on its setup AP.
static const IPAddress TERP_CAM_AP_IP(192, 168, 168, 1);

// Switch the camera's own RTSP stream on, under `password`, while it is still
// on its setup AP: that is the one place it takes the command, with the factory
// login, and once on the home Wi-Fi it accepts no command at all - its stream
// is all it serves there. A camera that has no such stream ignores the command,
// and pairing goes on the P2P way. On success the camera's admin login is given
// the same password (the stream's account is a separate one), `mac` is the
// camera's MAC as this device sees it - how its stream is told from another
// camera's later - and `auth` is the login the rest of the pairing uses.
static bool enableTerpCamStream(const std::string& password, std::string& mac, std::string& auth) {
  const std::string set_users = std::string(TERP_CAM_AP_BASE) + "/set_users.cgi?" + TERP_CAM_AUTH + "&pwd_change_realtime=1&";
  httpGet((set_users + "ExUser=admin&ExPwd=" + password + "&ExUserSwitch=1&").c_str());
  bool streams = false;
  for(int i = 0; i < 10 && !streams; i++) {
    delayWithWatchdog(500);
    streams = fg::terpCamStreamAnswers(TERP_CAM_AP_IP, 1000);
  }
  if(!streams) return false;
  mac = fg::terpCamMacOf(TERP_CAM_AP_IP);

  // Best effort: whether the camera took it shows only in a service it closes
  // once it is on the home Wi-Fi. Where its CGI server checks the login, the
  // rest of the pairing has to use the new one; where it does not, either works.
  httpGet((set_users + "user3=admin&pwd3=" + password + "&app_id=10000&").c_str());
  const std::string new_auth = "loginuse=admin&loginpas=" + password;
  std::string status;
  const bool accepted = httpGet((std::string(TERP_CAM_AP_BASE) + "/get_status.cgi?" + new_auth).c_str(), &status) &&
                        status.find("realdeviceid") != std::string::npos;
  auth = accepted ? new_auth : TERP_CAM_AUTH;
  Serial.printf("[cam] stream on, MAC %s, setup login %s\n", mac.c_str(), accepted ? "new" : "default");
  return true;
}

// The setup AP a camera opens: `@IPC-` and the digits of its printed id.
static std::string terpCamApSsid(const std::string& did) {
  std::string digits;
  for(char c : did) {
    if(isdigit((unsigned char)c)) digits += c;
  }
  return digits.empty() ? std::string() : TERP_CAM_AP_PREFIX + digits;
}

// Reset the camera over its setup AP: switch its stream off (undoing
// enableTerpCamStream) and restore its factory settings, so it is left as it
// came. On the home Wi-Fi a streaming camera takes no command at all, and one
// the P2P reset cannot reach is no better off. A power cycle does not help - it
// rejoins the home Wi-Fi - and only its reset button puts it back on its setup
// AP, so this scans for that AP once. Only the camera that names itself `did`
// there is reset. Leaves the device on its home Wi-Fi either way.
static bool resetTerpCamOverAp(const std::string& did) {
  const std::string ssid = terpCamApSsid(did);
  if(ssid.empty()) return false;
  bool visible = false;
  for(const auto& network : scanWifiNetworks()) visible = visible || network == ssid;
  if(!visible || !connectToWifi(ssid, "")) {
    if(!WiFi.isConnected()) connectToWifi(primary_ssid, primary_password);
    return false;
  }
  std::string status;
  // It only answers once it has finished booting into the AP.
  for(int i = 0; i < 10 && status.empty(); i++) {
    if(!httpGet((std::string(TERP_CAM_AP_BASE) + "/get_status.cgi?" + TERP_CAM_AUTH).c_str(), &status)) status.clear();
    if(status.empty()) delayWithWatchdog(2000);
  }
  bool ok = false;
  if(sanitizeSettingString(parseCamVar(status, "realdeviceid")) == did) {
    const std::string pwd = sanitizeSettingString(fg::settings().getStr(fg::TERP_CAM_PWD_NVS_KEY));
    for(const std::string& auth : { std::string(TERP_CAM_AUTH), "loginuse=admin&loginpas=" + pwd }) {
      if(ok) break;
      ok = httpGet((std::string(TERP_CAM_AP_BASE) + "/set_users.cgi?" + auth +
                    "&pwd_change_realtime=1&ExUser=admin&ExPwd=" + fg::TERP_CAM_DEFAULT_PASSWORD + "&ExUserSwitch=0&").c_str());
      // The camera reboots on it, often before it answers.
      if(ok) {
        beforeSetupApVanishes();
        httpGet((std::string(TERP_CAM_AP_BASE) + "/restore_factory.cgi?" + auth + "&").c_str());
        afterSetupApVanished();
      }
    }
  }
  connectToWifi(primary_ssid, primary_password);
  return ok;
}

// Provision the Terp Cam (a VStarcam OEM) camera onto the home wifi (caller must already be
// joined to the camera AP). Reads the camera's P2P DID, drives set_wifi.cgi, then
// returns to the home network. Mirrors provisionSmartSocket. On success `did` holds
// the camera's realdeviceid, which the server uses to reach it over P2P.
// `outcome` is what the display says once it is done: ready, or - for a camera
// read off its own stream - that the device has not found it on its network yet,
// or that it found nothing on that network at all.
bool provisionTerpCam(const std::string& home_ssid, const std::string& home_password,
                      std::string& did, std::string& error_message, const char*& outcome,
                      const std::function<void(const char*)>& progress_callback) {
  auto emit_status = [&](const char* message) {
    Serial.println(message);
    if(progress_callback) progress_callback(message);
  };

  const std::string home_ssid_clean = sanitizeSettingString(home_ssid);
  const std::string home_password_clean = sanitizeSettingString(home_password);

  bool reconnected_to_home = false;
  auto reconnect_home = [&]() {
    if(reconnected_to_home) return true;
    emit_status(tr(Text::RECONNECT_WIFI));
    // The router may be far away; only the camera next to the module is
    // reached with the pairing's low transmit power.
    pairingTxPowerFull();
    if(!connectToWifi(home_ssid_clean, home_password_clean)) return false;
    reconnected_to_home = true;
    return true;
  };
  auto fail_with_reconnect = [&](const char* message) {
    error_message = message;
    if(!reconnect_home()) error_message = tr(Text::RECONNECT_FAIL);
    return false;
  };

  outcome = tr(Text::CAM_READY);
  emit_status(tr(Text::READ_CAM_ID));
  delayWithWatchdog(1500);
  std::string status_body;
  std::string status_url = std::string(TERP_CAM_AP_BASE) + "/get_status.cgi?" + TERP_CAM_AUTH;
  if(!httpGet(status_url.c_str(), &status_body)) {
    return fail_with_reconnect(tr(Text::CAM_NOT_REACHABLE));
  }
  did = sanitizeSettingString(parseCamVar(status_body, "realdeviceid"));
  if(did.empty()) {
    did = sanitizeSettingString(parseCamVar(status_body, "deviceid"));
  }
  if(did.empty()) {
    return fail_with_reconnect(tr(Text::CAM_ID_FAIL));
  }
  // The P2P id is what the camera answers discovery with. Knowing it from the
  // start means the controller never mistakes another camera on this network -
  // the one this replaces, a neighbour's - for this one.
  const std::string uid = fg::terpCamCanonicalUid(parseCamVar(status_body, "deviceid"));

  emit_status(tr(Text::CAM_STREAM));
  const std::string password = fg::terpCamGeneratePassword();
  std::string mac;
  std::string auth = TERP_CAM_AUTH;
  const bool streams = enableTerpCamStream(password, mac, auth);

  // The camera burns its clock into every picture by default; the cloud stores
  // stills without overlays and draws the time on display. A streaming camera
  // takes no command once it is on the home Wi-Fi, so its OSD is switched off
  // here, on the setup AP, with the login the rest of the pairing uses; a P2P
  // camera is told again when it is secured. Fire and forget: a camera that
  // ignores it only keeps its timestamp.
  httpGet((std::string(TERP_CAM_AP_BASE) + "/camera_control.cgi?" + auth + "&param=10&value=0&").c_str());

  // The camera announces itself out loud ("connecting to wireless", "WiFi
  // connected") after every power cut and Wi-Fi drop - nobody wants that in a
  // grow tent. Muted here for the same reason and in the same way as the OSD:
  // the speaker's output volume, and the cue-tone volume some firmwares keep
  // apart from it. Both fire and forget; a camera that has only one of them
  // answers the other with an error, and one that has neither keeps talking.
  httpGet((std::string(TERP_CAM_AP_BASE) + "/camera_control.cgi?" + auth + "&param=25&value=0&").c_str());
  httpGet((std::string(TERP_CAM_AP_BASE) + "/trans_cmd_string.cgi?" + auth + "&cmd=2106&command=6&cueToneVolume=0&").c_str());

  emit_status(tr(Text::SCAN_CAM_WIFI));
  std::string scan_url = std::string(TERP_CAM_AP_BASE) + "/wifi_scan.cgi?" + auth;
  httpGet(scan_url.c_str());
  delayWithWatchdog(3000);
  std::string scan_body;
  std::string scan_result_url = std::string(TERP_CAM_AP_BASE) + "/get_wifi_scan_result.cgi?" + auth;
  httpGet(scan_result_url.c_str(), &scan_body);
  int authtype = parseCamWifiAuthtype(scan_body, home_ssid_clean);

  emit_status(tr(Text::JOIN_HOME_WIFI));
  // set_wifi.cgi applies immediately and drops the AP, so this GET usually times
  // out — that is the success signal, not a failure. The PSK param is wpa_psk
  // (underscore); the WPA mode goes in authtype (encrypt is WEP-only).
  std::string set_url = std::string(TERP_CAM_AP_BASE) + "/set_wifi.cgi?" + auth
                      + "&enable=1&ssid=" + urlEncode(home_ssid_clean)
                      + "&channel=0&mode=0&authtype=" + std::to_string(authtype)
                      + "&encrypt=0&keyformat=0&defkey=0"
                      + "&key1=&key1_bits=0&key2=&key2_bits=0&key3=&key3_bits=0&key4=&key4_bits=0"
                      + "&wpa_psk=" + urlEncode(home_password_clean);
  beforeSetupApVanishes();
  httpGet(set_url.c_str());   // return value ignored: the AP drops before replying
  afterSetupApVanished();

  if(!reconnect_home()) {
    error_message = tr(Text::RECONNECT_FAIL);
    return false;
  }

  fg::settings().setStr(TERP_CAM_DID_NVS_KEY, did.c_str());
  fg::settings().erase(TERP_CAM_IP_NVS_KEY);        // where the previous camera answered
  if(uid.empty()) fg::settings().erase(TERP_CAM_UID_NVS_KEY);  // discovery reads it instead
  else fg::settings().setStr(TERP_CAM_UID_NVS_KEY, uid.c_str());
  if(streams) {
    fg::settings().setStr(fg::TERP_CAM_PWD_NVS_KEY, password.c_str());
    fg::settings().setStr(fg::TERP_CAM_STREAM_NVS_KEY, "1");
    if(mac.empty()) fg::settings().erase(fg::TERP_CAM_MAC_NVS_KEY);
    else fg::settings().setStr(fg::TERP_CAM_MAC_NVS_KEY, mac.c_str());
  }
  else {
    fg::settings().erase(fg::TERP_CAM_PWD_NVS_KEY);   // a freshly paired camera has the default
    fg::settings().erase(fg::TERP_CAM_STREAM_NVS_KEY);
    fg::settings().erase(fg::TERP_CAM_MAC_NVS_KEY);
  }
  fg::settings().commit();

  if(streams) {
    // The password goes before the id it belongs to, as the P2P way reports it.
    if(smart_socket_cloud_handle != nullptr) {
      smart_socket_cloud_handle->log("hardware-info:webcam_pwd=" + password, 0);
      smart_socket_cloud_handle->log("hardware-info:webcam_rtsp=on", 0);
    }
    emit_status(tr(Text::FIND_CAM));
    // A camera that is not found here is still paired, and the device goes on
    // looking from its idle loop. Said on the last screen, which waits for OK;
    // where nothing else on the network answered either, it names a guest Wi-Fi
    // or client isolation as the possible cause - a hint, since a device alone
    // on its Wi-Fi with its camera unplugged looks the same. Nothing is said of
    // it when the camera is found.
    if(fg::terpCamFindStream(smart_socket_cloud_handle, 120000)) emit_status(tr(Text::CAM_FOUND));
    else outcome = fg::terpCamLanIsolated() ? tr(Text::CAM_WIFI_ISOLATED) : tr(Text::CAM_NOT_FOUND_YET);
  }
  else {
    // Replace the manufacturer's published password now that the camera is on the
    // network. Not while it was still on its setup AP: it does not apply the
    // change until it is provisioned, and over P2P it takes effect at once.
    if(smart_socket_cloud_handle != nullptr) smart_socket_cloud_handle->log("hardware-info:webcam_rtsp=off", 0);
    emit_status(tr(Text::SECURE_CAM));
    emit_status(fg::terpCamSecure(smart_socket_cloud_handle) ? tr(Text::CAM_SECURED) : tr(Text::CAM_KEPT_DEFAULT_PW));
  }
  if(smart_socket_cloud_handle != nullptr) {
    smart_socket_cloud_handle->log("message-terp-cam-connected", 0);
    smart_socket_cloud_handle->log(std::string("hardware-info:webcam_did=") + did, 0);
    smart_socket_cloud_handle->log("hardware-info:webcam_uid=" + (uid.empty() ? std::string("none") : uid), 0);
  }

  emit_status(tr(Text::CAM_CONFIGURED));
  delayWithWatchdog(1500);
  return true;
}

// Forget everything stored about the paired camera and tell the cloud, so the
// module is left as if no camera had ever been paired.
static void forgetTerpCam() {
  fg::settings().erase(TERP_CAM_DID_NVS_KEY);
  fg::settings().erase(TERP_CAM_IP_NVS_KEY);    // and where it used to answer
  fg::settings().erase(TERP_CAM_UID_NVS_KEY);   // and who it was on the wire
  fg::settings().erase(fg::TERP_CAM_PWD_NVS_KEY);   // reset restores the default
  fg::settings().erase(fg::TERP_CAM_STREAM_NVS_KEY);
  fg::settings().erase(fg::TERP_CAM_MAC_NVS_KEY);
  fg::settings().erase(TERP_CAM_URL_NVS_KEY);   // clear legacy slot too
  fg::settings().commit();

  if(smart_socket_cloud_handle != nullptr) {
    // Report every slot as cleared — otherwise a device that once had the legacy
    // RTSP url keeps advertising it, and the cloud keeps asking for relays to a
    // camera the module no longer knows.
    smart_socket_cloud_handle->log("hardware-info:webcam_did=none", 0);
    smart_socket_cloud_handle->log("hardware-info:webcam_uid=none", 0);
    smart_socket_cloud_handle->log("hardware-info:webcam_ip=none", 0);
    smart_socket_cloud_handle->log("hardware-info:webcam_url=none", 0);
    smart_socket_cloud_handle->log("hardware-info:webcam_rtsp=off", 0);
  }
}

void showTerpCamUi(fg::UserInterface* ui, fg::Fridgecloud* cloud) {
  using namespace fg;
  ui_handle = ui;
  smart_socket_cloud_handle = cloud;

  auto menu = ui->push<SelectMenu>("Terp Cam");
  menu->addBack(ui);

  menu->addOption(tr(Text::CONNECT_CAM), []() {
    if(!wifi_configured) {
      ui_handle->push<TextDisplay>(tr(Text::WIFI_NOT_CONFIGURED), 1, []() {
        ui_handle->pop();
      });
      return;
    }

    // Only one camera per module: refuse to provision a second one while a
    // camera is still connected (the user must disconnect it first).
    if(!sanitizeSettingString(fg::settings().getStr(TERP_CAM_DID_NVS_KEY)).empty()) {
      ui_handle->push<TextDisplay>(tr(Text::CAM_ALREADY_CONNECTED), 1, []() {
        ui_handle->pop();
      });
      return;
    }

    switchLoadsOffForRadioWork();
    // Scanned and joined with low transmit power: every exit of this callback
    // goes back to full power, and the home Wi-Fi is always rejoined at full.
    struct TxPowerRestore { ~TxPowerRestore() { pairingTxPowerFull(); } } tx_power_restore;
    pairingTxPowerLow();
    ui_handle->push<TextDisplay>(tr(Text::SCANNING));
    ui_handle->loop();

    auto find_cam_ssid = []() {
      for(const auto& network_ssid : scanWifiNetworks()) {
        if(isOkamCamSsid(network_ssid) || isTerpCamSsid(network_ssid)) return network_ssid;
      }
      return std::string();
    };
    std::string cam_ssid = find_cam_ssid();
    if(cam_ssid.empty()) {
      // A camera farther away than the low power reaches: once more at full.
      pairingTxPowerFull();
      cam_ssid = find_cam_ssid();
    }

    ui_handle->pop();
    if(cam_ssid.empty()) {
      ui_handle->push<TextDisplay>(tr(Text::NO_CAM_FOUND), 1, []() {
        ui_handle->pop();
      });
      return;
    }

    ui_handle->push<TextDisplay>(tr(Text::CONNECTING));
    ui_handle->loop();

    const std::string home_ssid = primary_ssid;
    const std::string home_password = primary_password;

    // Join the camera's open AP, provision it onto the home wifi, remember the DID.
    // A join that fails at low power is tried once more at full power.
    bool joined = connectToWifi(cam_ssid, "");
    if(!joined && pairingTxPowerIsLow()) {
      pairingTxPowerFull();
      joined = connectToWifi(cam_ssid, "");
    }
    if(!joined) {
      // The failed join left the station set to the camera's open AP, and the
      // reconnect in wifiTick would join exactly that one: the device stayed
      // on it, offline, until it was power-cycled.
      pairingTxPowerFull();
      connectToWifi(home_ssid, home_password);
      ui_handle->pop();
      ui_handle->push<TextDisplay>(tr(Text::CONN_FAILED), 1, []() { ui_handle->pop(); });
      return;
    }

    ui_handle->pop();
    ui_handle->push<TextDisplay>(tr(Text::CONNECTED));
    ui_handle->loop();

    std::string did;
    std::string error_message;
    auto update_status = [](const char* message) {
      ui_handle->pop();
      ui_handle->push<TextDisplay>(message);
      ui_handle->loop();
    };

    const char* outcome = nullptr;
    bool provisioned = provisionTerpCam(home_ssid, home_password, did, error_message, outcome, update_status);

    ui_handle->pop();
    if(provisioned) {
      ui_handle->push<TextDisplay>(outcome, 1, [did]() {
        Serial.print("terp cam ready: ");
        Serial.println(did.c_str());
        ui_handle->pop();
      });
    }
    else {
      ui_handle->push<TextDisplay>(error_message.c_str(), 1, []() {
        ui_handle->pop();
      });
    }
  });

  menu->addOption(tr(Text::DISCONNECT_CAM), []() {
    if(sanitizeSettingString(fg::settings().getStr(TERP_CAM_DID_NVS_KEY)).empty()) {
      // No camera id, but an interrupted pairing or an older build can still have
      // left the camera's other keys behind. Clear them anyway, so disconnecting
      // always leaves the module as if no camera had ever been paired.
      forgetTerpCam();
      ui_handle->push<TextDisplay>(tr(Text::NO_CAM_CONNECTED), 1, []() {
        ui_handle->pop();
      });
      return;
    }

    // Disconnecting loses the camera pairing (it has to be re-provisioned from
    // its AP), so confirm first — same idiom as the "sockets will be cleared" flow.
    std::vector<std::string> confirm_options = {tr(Text::CANCEL), tr(Text::DISCONNECT)};
    auto picker = ui_handle->push<fg::SelectInput>(tr(Text::CONFIRM_DISCONNECT_CAM), 0, confirm_options, [](unsigned selected) {
      ui_handle->pop();
      if(selected == 0) {
        return;
      }

      // Factory-reset the camera so it drops back to its `@IPC-<n>` setup AP and
      // can be paired again. Without this it stays joined to a network it is no
      // longer paired with, and the only way back is the physical reset button.
      //
      // Over the LAN where the camera takes it (P2P), else over its setup AP when
      // it happens to be there. Best effort on purpose: a camera that is powered
      // off or out of range must not make disconnecting impossible, so the module
      // forgets it either way. When neither reached it, the user is told to press
      // the camera's reset button and confirms with OK - no waiting for the AP
      // (Chris, 2026-11-27).
      const std::string did = sanitizeSettingString(fg::settings().getStr(TERP_CAM_DID_NVS_KEY));
      switchLoadsOffForRadioWork();
      ui_handle->push<TextDisplay>(tr(Text::RESETTING_CAM), 0, [](){});
      ui_handle->loop();
      // The P2P reset logs its own outcome; the one over the AP is logged here.
      const bool reset_over_lan = !fg::terpCamStreams() && fg::terpCamFactoryReset(smart_socket_cloud_handle);
      const bool reset_ok = reset_over_lan || resetTerpCamOverAp(did);
      ui_handle->pop();

      if(!reset_over_lan && smart_socket_cloud_handle != nullptr) {
        smart_socket_cloud_handle->log(reset_ok ? "message-cam-reset:ok" : "message-cam-reset:no-response", reset_ok ? 0 : 1);
      }
      forgetTerpCam();
      ui_handle->push<TextDisplay>(reset_ok ? tr(Text::CAM_RESET)
                                            : tr(Text::CAM_RESET_BY_HAND),
                                   1, []() { ui_handle->pop(); });
    });
    picker->markCurrent(false);
  });

  menu->addOption(tr(Text::SHOW_ID), []() {
    std::string did = sanitizeSettingString(fg::settings().getStr(TERP_CAM_DID_NVS_KEY));
    if(did.empty()) {
      did = tr(Text::NONE);
    }
    ui_handle->push<TextDisplay>(did.c_str(), 1, []() {
      ui_handle->pop();
    });
  });
}

void showWifiUi(fg::UserInterface* ui, fg::Fridgecloud* cloud, bool with_system_entries) {
  using namespace fg;

  ui_handle = ui;

  auto menu = ui->push<SelectMenu>(tr(Text::WIFI_CONNECTION));

  menu->addBack(ui);

  if(wifi_configured) {

    menu->addOption(tr(Text::SHOW_WIFI_STATUS), [ui](){
      ui->push<WifiStaDash>(WiFi.SSID().c_str(), WiFi.localIP().toString().c_str(), static_cast<float>(WiFi.RSSI()), [ui]() {
        ui->pop();
      });
    });

    menu->addOption(tr(Text::CLEAR_SAVED_WIFI), [ui](){
      auto perform_clear = []() {
        resetCredentials();
        ui_handle->push<TextDisplay>(tr(Text::WIFI_CONNECTION_CLEARED));
        ui_handle->loop();
        vTaskDelay(10000 / portTICK_PERIOD_MS);
        ESP.restart();
      };

      bool any_socket_configured = false;
      const std::vector<std::string>& roles = getSocketRolesList();
      for(size_t i = 0; i < roles.size(); ++i) {
        if(roles[i] == "back") continue;
        if(isSocketRoleConnected(roles[i])) {
          any_socket_configured = true;
          break;
        }
      }

      if(!any_socket_configured) {
        perform_clear();
        return;
      }

      std::vector<std::string> confirm_options = {tr(Text::CANCEL), tr(Text::CLEAR_ANYWAY)};
      auto picker = ui_handle->push<fg::SelectInput>(tr(Text::SOCKETS_WILL_BE_CLEARED), 0, confirm_options, [perform_clear](unsigned selected) {
        ui_handle->pop();
        if(selected == 1) {
          perform_clear();
        }
      });
      picker->markCurrent(false);
    });

#ifdef ENABLE_CUSTOM_MQTT
    menu->addOption(tr(Text::CUSTOM_CONNECTION), [ui, cloud](){
      custom_mqtt_server = fg::settings().getStr("mqtt_server");
      custom_mqtt_user = fg::settings().getStr("mqtt_user");
      custom_mqtt_port = fg::settings().getStr("mqtt_port");
      custom_mqtt_pass = fg::settings().getStr("mqtt_pass");
      custom_mqtt_id = fg::settings().getStr("mqtt_id");
      custom_mqtt_enabled = fg::settings().getU8("mqtt_enabled");

      if(custom_mqtt_port == "") {
        custom_mqtt_port = "1883";
      }
      if(custom_mqtt_id == "") {
        custom_mqtt_id = "plantalytix";
      }

      auto mqttmenu = ui_handle->push<SelectMenu>(tr(Text::CUSTOM_CONNECTION));
      mqttmenu->addBack(ui);

      if(custom_mqtt_enabled) {
        mqttmenu->addOption(tr(Text::DISCONNECT), [ui](){
          ui_handle->pop();
          fg::settings().setU8("mqtt_enabled", 0);
          ESP.restart();
        });
      }
      else {
        mqttmenu->addOption(tr(Text::MQTT_SERVER), [ui](){
          ui_handle->push<TextEntry>(tr(Text::MQTT_SERVER), custom_mqtt_server, [](std::string _mqtt_server) {
            custom_mqtt_server = _mqtt_server;
            ui_handle->pop();
          });
        });
        mqttmenu->addOption(tr(Text::MQTT_USER), [ui](){
          ui_handle->push<TextEntry>(tr(Text::MQTT_USER), custom_mqtt_user, [](std::string _mqtt_user) {
            custom_mqtt_user = _mqtt_user;
            ui_handle->pop();
          });
        });
        mqttmenu->addOption(tr(Text::MQTT_PORT_LABEL), [ui](){
          ui_handle->push<TextEntry>(tr(Text::MQTT_PORT_LABEL), custom_mqtt_port, [](std::string _mqtt_port) {
            custom_mqtt_port = _mqtt_port;
            ui_handle->pop();
          });
        });
        mqttmenu->addOption(tr(Text::MQTT_PASSWORD), [ui](){
          ui_handle->push<TextEntry>(tr(Text::MQTT_PASSWORD), custom_mqtt_pass, [](std::string _mqtt_pass) {
            custom_mqtt_pass = _mqtt_pass;
            ui_handle->pop();
          });
        });
        mqttmenu->addOption(tr(Text::MQTT_IDENTIFIER), [ui](){
          ui_handle->push<TextEntry>(tr(Text::MQTT_IDENTIFIER), custom_mqtt_id, [](std::string _mqtt_id) {
            custom_mqtt_id = _mqtt_id;
            ui_handle->pop();
          });
        });
        mqttmenu->addOption(tr(Text::CONNECT), [ui](){
          ui_handle->pop();
          fg::settings().setStr("mqtt_server", custom_mqtt_server.c_str());
          fg::settings().setStr("mqtt_user", custom_mqtt_user.c_str());
          fg::settings().setStr("mqtt_pass", custom_mqtt_pass.c_str());
          fg::settings().setStr("mqtt_port", custom_mqtt_port.c_str());
          fg::settings().setStr("mqtt_id", custom_mqtt_id.c_str());

          auto client = new EspMQTTClient(
            custom_mqtt_server.c_str(),  // MQTT Broker server ip
            atoi(custom_mqtt_port.c_str()),              // The MQTT port, default to 1883. this line can be omitted
            custom_mqtt_user.c_str(),   // Can be omitted if not needed
            custom_mqtt_pass.c_str(),   // Can be omitted if not needed
            "fridge"     // Client name that uniquely identify your device
          );

          TickType_t connection_timeout = xTaskGetTickCount();
          while(xTaskGetTickCount() - connection_timeout < configTICK_RATE_HZ * 5.0) {
            client->loop();
            if(client->isMqttConnected()) {
              fg::settings().setU8("mqtt_enabled", 1);
              ui_handle->push<TextDisplay>(tr(Text::CONNECTED), 1, []() {
                ESP.restart();
              });
              while(1) { ui_handle->loop(); }
            }
          }
          ui_handle->push<TextDisplay>(tr(Text::CONNECTION_FAILED), 1, []() {
            ui_handle->pop();
          });
        });
      }
    });
#endif

  if(!custom_mqtt_enabled) {

      menu->addOption(tr(Text::CHANGE_SERVER), [=](){
        auto servermenu = ui_handle->push<SelectMenu>(tr(Text::CHANGE_SERVER));
        servermenu->addBack(ui);

        servermenu->addOption(tr(Text::USE_MOBILE_PHONE), [=](){
          if(!wifiIsConnected()) {
            ui_handle->push<TextDisplay>(tr(Text::NO_WIFI_CONNECTION), 1, [](){
              ui_handle->pop();
            });
            return;
          }

          server_config_cloud = cloud;
          startServerConfigPortal();
          ui_handle->push<PhoneSetupDash>(WiFi.localIP().toString().c_str(), [](){
            stopServerConfigPortal();
            ui_handle->pop();
          });
        });

        servermenu->addOption(tr(Text::USE_DISPLAY), [=](){
          ui_handle->push<TextEntry>(tr(Text::SERVER_URL), DEFAULT_API_URL, [=](std::string url) {
            ui_handle->pop();

            auto join = [=](std::string password) {
              ui_handle->push<TextDisplay>(tr(Text::CONNECTING));
              ui_handle->loop();

              cloud->registerWithCloud(url, password);

              ui_handle->pop();
              ui_handle->push<TextDisplay>(tr(Text::SERVER_CONN_FAILED), 1, []() {
                ui_handle->pop();
              });
              ui_handle->loop();
            };

            // Only a cloud that has a join password gets asked for one.
            ui_handle->push<TextDisplay>(tr(Text::CHECKING));
            ui_handle->loop();
            auto gate = cloud->registrationGate(url);
            ui_handle->pop();

            if(gate == Fridgecloud::RegistrationGate::OPEN) {
              join("");
            }
            else if(gate == Fridgecloud::RegistrationGate::CLOSED) {
              ui_handle->push<TextDisplay>(tr(Text::REGISTRATION_CLOSED), 1, []() {
                ui_handle->pop();
              });
            }
            else {
              ui_handle->push<TextEntry>(tr(Text::JOIN_PASSWORD), [=](std::string password) {
                ui_handle->pop();
                join(password);
              });
            }
          });
        });
      });

      menu->addOption(tr(Text::CONNECT_TO_PORTAL), [=](){
        ui_handle->push<TextDisplay>(tr(Text::CONNECTING));
        ui_handle->loop();
        std::string code = cloud->requestPairingCode();
        ui_handle->pop();
        if(code.size()) {
          ui_handle->push<TextDisplay>(code.c_str(), tr(Text::PAIRING_CODE), 2, [](){
            ui_handle->pop();
          });
        }
        else {
          ui_handle->push<TextDisplay>(tr(Text::CLOUD_CONN_FAILED), 1, [](){
            ui_handle->pop();
          });
        }
      });
    }

  }

  else {

    menu->addOption(tr(Text::USE_MOBILE_PHONE), [ui](){
      createConfigurationAP();
      ui->push<PhoneSetupDash>(ip, [ui]() {
        ui->pop();
      }, ssid);
    });

    menu->addOption(tr(Text::USE_DISPLAY), [=](){
      ui_handle->push<TextDisplay>(tr(Text::SCANNING));
      ui_handle->loop();
      scanned_ssids = scanWifiNetworks();
      scanned_ssids.insert(scanned_ssids.begin(), tr(Text::BACK));
      ui_handle->pop();
      auto picker = ui_handle->push<fg::SelectInput>(tr(Text::SELECT_NETWORK), 0, scanned_ssids, [=](unsigned selected) {
        ui_handle->pop();
        // Row 0 is "back", not a network.
        if(selected != 0) {
          primary_ssid = scanned_ssids[selected].c_str();
          ui_handle->push<TextEntry>(tr(Text::ENTER_PASSWORD), [=](std::string password) {
            primary_password = password.c_str();
            Serial.println(primary_ssid.c_str());
            Serial.println(primary_password.c_str());
            ui_handle->pop();
            ui_handle->push<TextDisplay>(tr(Text::CONNECTING));
            ui_handle->loop();
            if(connectToWifi(primary_ssid, primary_password)) {
              ui_handle->pop();
              Serial.println(primary_ssid.c_str());
              Serial.println(primary_password.c_str());

              saveWifiCredentials();
              ui_handle->push<TextDisplay>(tr(Text::WIFI_CONNECTED), 1, []() {
                ESP.restart();
              });
            }
            else {
              ui_handle->pop();
              ui_handle->push<TextDisplay>(tr(Text::CONNECTION_FAILED), 1, []() {
                ui_handle->pop();
              });
            }
          });

        }
      });
      picker->markCurrent(false);
    });

  }

  if(with_system_entries) {
    menu->addOption(tr(Text::REBOOT), [ui](){
      ui_handle->push<TextDisplay>(tr(Text::REBOOTING), 1, []() {
        ESP.restart();
      }, 1500);
    });

    menu->addOption(tr(Text::CONN_LOSS_REBOOT), [ui](){
      showRebootWatchdogUi(ui);
    });
  }

}


std::string randomSsid() {
  std::string ssid(DEFAULT_SSID_PREFIX);
  srand(time(NULL));
  for(auto i = 0; i < 6; i++) {
    auto c = random(16);
    if(c < 10) {
      ssid.push_back('0' + c);
    }
    else {
      ssid.push_back('A' + c);
    }
  }
  return ssid;
}

void handleNotFound() {
  server.sendHeader("Location", "/");
  server.send(302, "text/plain", "redirect to captive portal");
}

// One route table for both jobs. The page in flash carries the wifi card and
// the server card and asks GET /server which of them it is showing, so the
// root url is the only one a phone is ever given - as the AP portal or as the
// server form, depending on what the device is doing when it is opened.
void InitalizeHTTPServer() {
  static bool routes_added = false;
  if(!routes_added) {
    server.on("/", handleRoot);
    server.on("/config", handleConfig);
    server.on("/scan", handleGetScan);
    server.on("/server", handleServerConfig);
    server.onNotFound ( handleNotFound );
    routes_added = true;
  }

  server.begin();
}

// Opens that page on the home network, so a phone can type the server url and
// the join password instead of the knob.
void startServerConfigPortal() {
  InitalizeHTTPServer();
  server_active = true;
  server_config_active = true;
  server_config_opened = xTaskGetTickCount();
}

void stopServerConfigPortal() {
  server_config_active = false;
  server_active = false;
  server.stop();
}

boolean createConfigurationAP()
{
  WiFi.disconnect();
  WiFi.mode(WIFI_AP_STA);
  Serial.print(F("Initalize SoftAP "));
  ssid = randomSsid();

  if (WiFi.softAP(ssid.c_str()))
  {
    delay(2000);
    //WiFi.softAPConfig(apIP, apIP, netMsk);

    // Asked of the radio rather than taken from apIP: that constant only
    // applies through the softAPConfig call above, which is not made, so the
    // AP actually comes up on the default address. The screen prints this to
    // be typed into a browser, so it has to be the address that answers.
    ip = WiFi.softAPIP().toString().c_str();

    dnsServer.start();
    Serial.println(F("successful."));
    InitalizeHTTPServer();
    server_active = true;
    return true;
  }
  else {
    Serial.println(F("Soft AP Error."));
    return false;
  }
}

bool connectToWifi(std::string ssid, std::string password) {
  Serial.print(F("Connecting to wifi network "));
  Serial.println(ssid.c_str());
  delay(1000);
  WiFi.setAutoReconnect(true);
  WiFi.setAutoConnect(true);

  if(wifiIsConnected()) {
    WiFi.disconnect(false, false);
    while(wifiIsConnected()) {
      vTaskDelay(1000 / portTICK_PERIOD_MS);
      status = WiFi.status();
      Serial.println(F("Status:"));
      Serial.println(status);
    }
  }
  //WiFi.scanDelete();

  if(password != "") {
    WiFi.begin(ssid.c_str(), password.c_str());
  }
  else {
    WiFi.begin(ssid.c_str());
  }

  Serial.println(F("Status:"));
  Serial.println(status);

  wl_status_t status = WL_IDLE_STATUS;
  unsigned int timeout = 0;

  do {
    delay(10);
    status = WiFi.status();
    switch(status) {
      case WL_NO_SHIELD :
      case WL_IDLE_STATUS :
      case WL_CONNECTED :
      case WL_SCAN_COMPLETED :
      case WL_DISCONNECTED :
        break;
      case WL_NO_SSID_AVAIL :
      case WL_CONNECT_FAILED :
      case WL_CONNECTION_LOST :
      default:
        Serial.println(F("Connection failed."));
        Serial.println(status);
        WiFi.disconnect(false, false);
        return false;
    }

    if(timeout++ > 1000) {
      Serial.println(F("Connection timeout."));
      WiFi.disconnect(false, false);
      return false;
    }
    delay(10);
    esp_task_wdt_reset();
  } while(status != WL_CONNECTED);

  Serial.println(F("Connection successful."));
  Serial.println("IP address: ");
  Serial.print(WiFi.localIP());
  Serial.print(" / ");
  Serial.println(WiFi.macAddress());
  WiFi.setAutoConnect(true);
  return true;
}

bool wifiIsConfigured() {
  return wifi_configured;
}

bool wifiIsConnected() {
  auto wifi_status = WiFi.status();
  switch(wifi_status) {
    case WL_CONNECTED :
      return true;
    case WL_NO_SHIELD :
    case WL_IDLE_STATUS :
    case WL_SCAN_COMPLETED :
    case WL_DISCONNECTED :
    case WL_NO_SSID_AVAIL :
    case WL_CONNECT_FAILED :
    case WL_CONNECTION_LOST :
    default:
      return false;
  }
}




bool loadWifiCredentials()
{
  // fg::settings().setStr("pssid", "TESTNET");
  // fg::settings().setStr("ppassword", "aaaaaaaa");
  if(fg::settings().has("pssid")) {
    primary_ssid = fg::settings().getStr("pssid");
    primary_password = fg::settings().getStr("ppassword");
    secondary_ssid = fg::settings().getStr("sssid");
    secondary_password = fg::settings().getStr("spassword");
    return true;
  }
  else {
    return false;
  }
}

/** Store WLAN credentials to EEPROM */

void saveWifiCredentials() {
  Serial.println("saving credentials");
  Serial.println(primary_ssid.c_str());
  Serial.println(primary_password.c_str());
  fg::settings().setStr("pssid", primary_ssid.c_str());
  fg::settings().setStr("ppassword", primary_password.c_str());
  fg::settings().commit();
}

void resetCredentials() {
  fg::settings().erase("pssid");

  smart_socket_outputs_reported = false;
  smart_sockets.clear();
  ++smart_sockets_epoch;
  smart_sockets_loaded = true;
  persistSmartSockets();   // erases every slot and the legacy per-role keys

  fg::settings().erase("sock_oth1");
  fg::settings().erase("sock_oth2");
  fg::settings().erase("sock_oth3");
  fg::settings().erase("sock_misc");

  fg::settings().commit();
}

void handleRoot() {
  // Sent as-is from flash; the browser inflates it, so the device needs
  // neither a decoder nor a buffer for the expanded page.
  server.sendHeader("Cache-Control", "no-cache, no-store, must-revalidate");
  server.sendHeader("Pragma", "no-cache");
  server.sendHeader("Expires", "-1");
  server.sendHeader("Content-Encoding", "gzip");
  server.send_P(200, "text/html", reinterpret_cast<PGM_P>(INDEX_HTML_GZ), INDEX_HTML_GZ_SIZE);

  server.client().stop();
}

/** Wifi config page handler */
void handleConfig() {
  String body = server.arg("plain");
  Serial.println(body);

  StaticJsonDocument<200> config_data;
  if(auto error = deserializeJson(config_data, body)) {
    Serial.print(F("deserializeJson() failed: "));
    Serial.println(error.f_str());
    return;
  }

  primary_ssid = trimSpaces(config_data["primary"]["ssid"].as<std::string>());
  primary_password = config_data["primary"]["password"].as<std::string>();

  bool connected = connectToWifi(primary_ssid, primary_password);

  if(connected) {
    saveWifiCredentials();
    server.send ( 200, "text/html", "ok" );
    server.client().stop();
    delay(10000);
    ESP.restart();
  }
  else {
    server.send ( 200, "text/html", "error" );
    server.client().stop();
  }
}

/** Server url + join password handler, fed by the form on the phone.
 *  The GET doubles as the page's mode probe: it answers with the url to
 *  prefill while the server screen is open and with nothing when it is not,
 *  which is what lets both cards share the root url. The POST is refused
 *  outside that screen for the same reason the screen closes the listener. */
void handleServerConfig() {
  if(server.method() == HTTP_GET) {
    server.send(200, "text/plain", server_config_active ? DEFAULT_API_URL : "");
    return;
  }

  if(!server_config_active) {
    server.send(403, "text/plain", "error");
    return;
  }

  StaticJsonDocument<256> config_data;
  std::string url;
  if(!deserializeJson(config_data, server.arg("plain"))) {
    url = config_data["url"].as<std::string>();
  }

  if(url.empty()) {
    server.send(200, "text/plain", "error");
    return;
  }

  // Registering ends in a firmware update and a reboot, so the phone is
  // answered first - it would otherwise wait for a reply that never comes.
  // The display takes over from here.
  server.send(200, "text/plain", "ok");
  server.client().stop();
  stopServerConfigPortal();

  ui_handle->pop();
  ui_handle->push<fg::TextDisplay>(tr(Text::CONNECTING));
  ui_handle->loop();

  server_config_cloud->registerWithCloud(url, config_data["password"].as<std::string>());

  ui_handle->pop();
  ui_handle->push<fg::TextDisplay>(tr(Text::SERVER_CONN_FAILED), 1, []() {
    ui_handle->pop();
  });
  ui_handle->loop();
}

void handleGetScan() {
  auto ssids = scanWifiNetworks();
  StaticJsonDocument<1024> response;

  server.sendHeader("Cache-Control", "no-cache, no-store, must-revalidate");
  server.sendHeader("Pragma", "no-cache");
  server.sendHeader("Expires", "-1");

  for(auto ssid : ssids) {
    response.add(ssid);
  }

  std::stringstream stream;
  serializeJson(response, stream);

  server.send (200, "application/json", stream.str().c_str());
}


/** Is this an IP? */
boolean isIp(String str) {
  for (int i = 0; i < str.length(); i++) {
    int c = str.charAt(i);
    if (c != '.' && (c < '0' || c > '9')) {
      return false;
    }
  }
  return true;
}

String GetEncryptionType(byte thisType) {
  String Output = "";
   // read the encryption type and print out the name:
   switch (thisType) {
     case 5:
       Output = "WEP";
       return Output;
       break;
     case 2:
       Output = "WPA";
       return Output;
       break;
     case 4:
       Output = "WPA2";
       return Output;
       break;
     case 7:
       Output = "None";
       return Output;
       break;
     default:
     case 8:
       Output = "Auto";
       return Output;
      break;
   }
}

/** IP to String? */
String toStringIp(IPAddress ip) {
  String res = "";
  for (int i = 0; i < 3; i++) {
    res += String((ip >> (8 * i)) & 0xFF) + ".";
  }
  res += String(((ip >> 8 * 3)) & 0xFF);
  return res;
}

String formatBytes(size_t bytes) {            // lesbare Anzeige der Speichergrößen
   if (bytes < 1024) {
     return String(bytes) + " Byte";
   } else if (bytes < (1024 * 1024)) {
     return String(bytes / 1024.0) + " KB";
   } else  {
     return String(bytes / 1024.0 / 1024.0) + " MB";
   }
}

std::string sanitizeSettingString(const std::string& value) {
  return std::string(value.c_str());
}

// A space at either end of a network name is invisible wherever the name is
// shown, so one that arrives with the scan or off a router label is dropped
// rather than carried into a connection attempt nobody can see is wrong.
// Passwords are left alone: a space there may well be deliberate.
std::string trimSpaces(const std::string& value) {
  auto first = value.find_first_not_of(" \t");
  if(first == std::string::npos) {
    return "";
  }
  return value.substr(first, value.find_last_not_of(" \t") - first + 1);
}

std::string urlEncode(const std::string& value) {
  static const char* hex = "0123456789ABCDEF";
  std::string encoded;
  encoded.reserve(value.size() * 3);

  for(unsigned char c : value) {
    if((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_' || c == '.' || c == '~') {
      encoded.push_back(static_cast<char>(c));
    }
    else {
      encoded.push_back('%');
      encoded.push_back(hex[(c >> 4) & 0x0F]);
      encoded.push_back(hex[c & 0x0F]);
    }
  }

  return encoded;
}

bool httpGet(const char* url, std::string* response) {
  if(ESP.getFreeHeap() < HTTP_MIN_FREE_HEAP) {
    Serial.printf("[httpGet] skip (low heap free=%u largest=%u): %s\n",
                  (unsigned)ESP.getFreeHeap(),
                  (unsigned)ESP.getMaxAllocHeap(),
                  url);
    return false;
  }

  // Persistent so the internal Arduino Strings (_host, _uri, _protocol) get
  // reassigned in place across calls rather than reallocated each time —
  // similar-length URLs (like the Smart Socket commands we issue most often)
  // then reuse the existing String capacity. end() below still closes the
  // TCP socket cleanly every call, so no keep-alive / host-tracking
  // gymnastics are needed: Smart Socket commands alternate between hosts,
  // which would invalidate keep-alive on every call anyway.
  //
  // One per task that sends requests: the loop task and the network task.
  static HTTPClient loop_http;
  static HTTPClient net_http;
  HTTPClient& http = fg::busyui::onNetTask() ? net_http : loop_http;

  // Seconds against an address that does not answer; the other task goes on.
  fg::busyui::Blocking blocking;

  if(!http.begin(url)) {
    return false;
  }

  // Bound both the TCP connect and the read so an unreachable smart-socket
  // can never block a task long enough to trip the task watchdog.
  http.setConnectTimeout(3000);
  http.setTimeout(3000);
  int code = http.GET();
  if(response != nullptr && code > 0) {
    *response = std::string(http.getString().c_str());
  }
  http.end();

  return code >= 200 && code < 300;
}

bool parseSmartSocketIp(const std::string& body, std::string& socket_ip) {
  StaticJsonDocument<256> response;
  if(deserializeJson(response, body.c_str())) {
    return false;
  }

  std::string ip_field = response["IPAddress1"].as<std::string>();
  if(ip_field.empty()) {
    return false;
  }

  ip_field = sanitizeSettingString(ip_field);
  auto start = ip_field.find('(');
  auto end = ip_field.find(')', start == std::string::npos ? 0 : start + 1);

  std::string parsed = ip_field;
  if(start != std::string::npos && end != std::string::npos && end > start + 1) {
    parsed = ip_field.substr(start + 1, end - start - 1);
  }

  if(!isIp(parsed.c_str())) {
    return false;
  }

  socket_ip = parsed;
  return true;
}

void delayWithWatchdog(uint32_t delay_ms) {
  fg::busyui::Blocking blocking;
  uint32_t remaining = delay_ms;
  while(remaining > 0) {
    uint32_t step = remaining > 200 ? 200 : remaining;
    vTaskDelay(step / portTICK_PERIOD_MS);
    esp_task_wdt_reset();
    remaining -= step;
  }
}

static size_t socketCountForRole(const std::string& role) {
  size_t count = 0;
  for(const auto& socket : smart_sockets) {
    if(socket.role == role) {
      ++count;
    }
  }
  return count;
}

bool isSocketRoleConnected(const std::string& role) {
  return socketCountForRole(role) > 0;
}

// Pre-multi-socket storage: one address per role, plus its credentials. The
// table has replaced it, but it is still written (see persistSmartSockets) so
// that a firmware rollback finds the first socket of each role where it expects
// it instead of an empty configuration.
static std::string legacySocketRoleKey(const std::string& role) {
  // NVS key length is limited, keep all keys <= 15 chars.
  if(role == "dehumidifier") return "sock_dehum";
  if(role == "heater") return "sock_heat";
  if(role == "light") return "sock_light";
  if(role == "secondary_light") return "sock_slight";
  if(role == "co2") return "sock_co2";
  if(role == "other1") return "sock_oth1";
  if(role == "other2") return "sock_oth2";
  if(role == "other3") return "sock_oth3";
  return "sock_misc";
}

static std::string legacySocketUserKey(const std::string& role) {
  return "su_" + legacySocketRoleKey(role).substr(5);   // e.g. su_dehum, <= 15 chars
}

static std::string legacySocketPasswordKey(const std::string& role) {
  return "sp_" + legacySocketRoleKey(role).substr(5);   // e.g. sp_dehum, <= 15 chars
}

// One NVS key per socket rather than one blob for the whole table: a change
// then rewrites a few dozen bytes instead of the lot, which matters on a 16 KB
// NVS partition.
static std::string socketSlotKey(size_t slot) {
  return "sk" + std::to_string(slot);
}

// Room for one more socket. The count is the headline limit; the free NVS
// entries matter just as much, because writing to a full settings partition
// aborts inside the NVS driver instead of returning an error.
static bool canStoreAnotherSocket() {
  static constexpr size_t NVS_ENTRY_MARGIN = 24;
  return smart_sockets.size() < MAX_SMART_SOCKETS &&
         fg::settings().freeEntries() >= NVS_ENTRY_MARGIN;
}

static void persistSmartSockets() {
  for(size_t slot = 0; slot < MAX_SMART_SOCKETS; ++slot) {
    const std::string key = socketSlotKey(slot);
    if(slot >= smart_sockets.size()) {
      fg::settings().erase(key.c_str());
      continue;
    }

    const SmartSocket& socket = smart_sockets[slot];
    // Sized for the longest accepted record — a 64 character address plus 48
    // character credentials. An overflowing document would serialise to
    // truncated JSON and be dropped again on the next boot.
    StaticJsonDocument<512> record;
    record["r"] = socket.role;
    record["i"] = socket.id;
    record["a"] = socket.ip;
    if(!socket.user.empty()) {
      record["u"] = socket.user;
    }
    if(!socket.password.empty()) {
      record["p"] = socket.password;
    }
    // The timer belongs to the socket, so it comes back with it after a power
    // cut. An override deliberately does not.
    if(socket.timer_on_s > 0 && socket.timer_every_s > 0) {
      record["t"] = socket.timer_on_s;
      record["e"] = socket.timer_every_s;
    }

    char buffer[320];
    serializeJson(record, buffer, sizeof(buffer));
    fg::settings().setStr(key.c_str(), buffer);
  }

  // Only the five roles a build without the table knows are written back to
  // the per-role keys. The rest share one fallback key, so writing them there
  // would let a rollback read one socket's address as another's role.
  for(const auto& role : getSocketRolesList()) {
    if(!isDeployedSocketRole(role)) {
      continue;
    }
    const SmartSocket* primary = nullptr;
    for(const auto& socket : smart_sockets) {
      if(socket.role == role) {
        primary = &socket;
        break;
      }
    }

    if(primary == nullptr) {
      fg::settings().erase(legacySocketRoleKey(role).c_str());
      fg::settings().erase(legacySocketUserKey(role).c_str());
      fg::settings().erase(legacySocketPasswordKey(role).c_str());
      continue;
    }

    fg::settings().setStr(legacySocketRoleKey(role).c_str(), primary->ip.c_str());
    if(primary->password.empty()) {
      fg::settings().erase(legacySocketUserKey(role).c_str());
      fg::settings().erase(legacySocketPasswordKey(role).c_str());
    }
    else {
      fg::settings().setStr(legacySocketUserKey(role).c_str(), primary->user.c_str());
      fg::settings().setStr(legacySocketPasswordKey(role).c_str(), primary->password.c_str());
    }
  }

  fg::settings().commit();
}

// Adopts sockets stored the old way. Skipping anything already in the table
// keeps this a no-op after the first run, which it has to be: persistSmartSockets()
// keeps those same keys up to date for rollback safety.
static void migrateLegacySmartSockets() {
  bool adopted = false;

  for(const auto& role : getSocketRolesList()) {
    if(!isDeployedSocketRole(role) || smart_sockets.size() >= MAX_SMART_SOCKETS) {
      continue;
    }
    const std::string ip = sanitizeSettingString(fg::settings().getStr(legacySocketRoleKey(role).c_str()));
    if(ip.empty()) {
      continue;
    }

    bool known = false;
    for(const auto& socket : smart_sockets) {
      known = known || (socket.role == role && socket.ip == ip);
    }
    if(known) {
      continue;
    }

    SmartSocket socket;
    socket.role = role;
    socket.ip = ip;
    socket.user = sanitizeSettingString(fg::settings().getStr(legacySocketUserKey(role).c_str()));
    socket.password = sanitizeSettingString(fg::settings().getStr(legacySocketPasswordKey(role).c_str()));
    smart_sockets.push_back(socket);
    ++smart_sockets_epoch;
    adopted = true;
  }

  if(adopted) {
    persistSmartSockets();
  }
}

static void ensureSmartSocketsLoaded() {
  if(smart_sockets_loaded) {
    return;
  }
  smart_sockets_loaded = true;
  smart_sockets.clear();
  ++smart_sockets_epoch;

  for(size_t slot = 0; slot < MAX_SMART_SOCKETS; ++slot) {
    const std::string raw = sanitizeSettingString(fg::settings().getStr(socketSlotKey(slot).c_str()));
    if(raw.empty()) {
      continue;
    }

    StaticJsonDocument<512> record;
    if(deserializeJson(record, raw.c_str())) {
      continue;
    }

    SmartSocket socket;
    socket.role = record["r"] | "";
    socket.id = record["i"] | "";
    socket.ip = record["a"] | "";
    socket.user = record["u"] | "";
    socket.password = record["p"] | "";
    socket.timer_on_s = record["t"] | 0u;
    socket.timer_every_s = record["e"] | 0u;
    socket.timer_cycle_tick = xTaskGetTickCount();
    // A row that has lost its address keeps its place as long as it knows its
    // hardware id: that is what the network search finds it by, and dropping it
    // here would turn a socket that only moved into one that has to be paired
    // again.
    if((socket.ip.empty() && socket.id.empty()) || !isKnownSocketRole(socket.role)) {
      continue;
    }
    smart_sockets.push_back(socket);
  }

  migrateLegacySmartSockets();
}

// Points a socket at the address its hardware id has just been found on.
// Returns true when the host belongs to one of ours.
static bool applyDiscoveredSocketHost(const fg::LanScan::Host& host) {
  bool matched = false;

  for(auto& socket : smart_sockets) {
    if(socket.id.empty() || socket.id != host.id) {
      continue;
    }
    matched = true;

    if(socket.ip != host.ip) {
      Serial.printf("[smart-socket] %s moved from %s to %s\n",
                    socket.id.c_str(), socket.ip.c_str(), host.ip.c_str());
      if(smart_socket_cloud_handle != nullptr) {
        smart_socket_cloud_handle->log(std::string("message-smart-socket-readdressed:") + socket.role, 0);
      }
      socket.ip = host.ip;
      ++smart_sockets_epoch;
      socket_search_changed = true;
      // Re-assert the target on the new address rather than waiting out the
      // resend period.
      socket.initialized = false;
      socket.off_confirmed = false;
      // Whoever else still stores this address is not there: the socket that
      // answers it has just been identified as this one.
      releaseStaleSocketAddress(host.ip, &socket);
    }

    socket.failures_since_seen = 0;
    socket.consecutive_failures = 0;
    socket.disabled_until_tick = 0;
    ++smart_sockets_epoch;
  }

  return matched;
}

static void finishSocketSearch(unsigned matched) {
  socket_search.stop();
  socket_search_allowed_tick = xTaskGetTickCount() + SMART_SOCKET_SEARCH_COOLDOWN;

  // Whether or not a socket was found, its failure count starts over: the
  // cooldown is what keeps the next search from following immediately.
  for(auto& socket : smart_sockets) {
    socket.failures_since_seen = 0;
  }

  Serial.printf("[smart-socket] search finished, %u socket(s) located\n", matched);
  if(socket_search_changed) {
    socket_search_changed = false;
    persistSmartSockets();
    reportSocketsHardwareInfo();
  }
}

static bool auxDisplayIsIdle() {
  return ui_handle == nullptr || ui_handle->isIdle();
}

// Aux devices are addressed on the LAN and DHCP can move them. Finding them
// again means sweeping the subnet, which takes long enough to be noticeable, so
// it only ever runs while the display is idle and never while the AP portal is
// serving.
static void tickAuxDeviceSearch() {
  static unsigned matched = 0;

  // A sweep opens a TCP connection per address; the same heap floor that makes
  // httpGet refuse to run applies to it.
  const bool healthy = wifiIsConnected() && auxDisplayIsIdle() && ESP.getFreeHeap() >= HTTP_MIN_FREE_HEAP;

  if(socket_search.running()) {
    if(!healthy) {
      socket_search.stop();
      return;
    }
    const bool done = socket_search.tick([](const fg::LanScan::Host& host) {
      matched += applyDiscoveredSocketHost(host) ? 1 : 0;
    });
    if(done) {
      finishSocketSearch(matched);
    }
    return;
  }

  if(server_active || !healthy) {
    return;
  }
  // A camera that serves its own stream is looked after on its own timer.
  if(fg::terpCamTickStream(smart_socket_cloud_handle)) {
    return;
  }
  if((int32_t)(socket_search_allowed_tick - xTaskGetTickCount()) > 0) {
    return;
  }

  // The camera announces itself, so looking for it is a longer discovery round
  // rather than a sweep — cheap enough to do before starting one.
  if(fg::terpCamNeedsSearch()) {
    fg::terpCamSearch(smart_socket_cloud_handle);
    socket_search_allowed_tick = xTaskGetTickCount() + SMART_SOCKET_SEARCH_COOLDOWN;
    return;
  }

  // A paired camera still on the manufacturer's published password gets its own
  // here. Doing it while the display is idle rather than during a capture is
  // what makes it happen at all now that the cloud fetches stills itself: the
  // controller may go a long time without capturing anything. It returns at once
  // when a password is already stored, so this costs nothing after the first
  // time.
  if(fg::terpCamNeedsSecuring()) {
    fg::terpCamSecure(smart_socket_cloud_handle, 0);
    socket_search_allowed_tick = xTaskGetTickCount() + SMART_SOCKET_SEARCH_COOLDOWN;
    return;
  }

  // Only a socket whose hardware id is known can be recognised again; without
  // one a sweep would find nothing however often it ran.
  bool stale = false;
  for(const auto& socket : smart_sockets) {
    stale = stale || (!socket.id.empty() && socket.failures_since_seen >= SMART_SOCKET_FAILURES_BEFORE_SEARCH);
  }
  if(!stale) {
    return;
  }

  matched = 0;
  socket_search_changed = false;
  if(!socket_search.start(socketAuthQueries())) {
    socket_search_allowed_tick = xTaskGetTickCount() + SMART_SOCKET_SEARCH_COOLDOWN;
    return;
  }
  Serial.println("[smart-socket] searching the network for moved sockets");
}

const std::vector<std::string>& getSocketRolesList() {
  static const std::vector<std::string> roles = {
    "back",
    "dehumidifier",
    "heater",
    "light",
    "secondary_light",
    "co2",
    "humidifier",
    "exhaust",
    "circulation",
    "fan",
    "pump",
    "custom_timer",
    "manual",
  };
  return roles;
}

// The five roles every build in the field knows. They are the ones with a
// per-role key in the pre-table storage, so they are also the only ones a
// rollback to a build without this change finds where it looks for them.
static bool isDeployedSocketRole(const std::string& role) {
  return role == "dehumidifier" || role == "heater" || role == "light" ||
         role == "secondary_light" || role == "co2";
}

// The roles that repeat on the row's own timer rather than following anything
// the control loop computes.
static bool socketRoleRunsOnTimer(const std::string& role) {
  return role == "pump" || role == "custom_timer";
}

static std::string connectedSocketRolesCsv() {
  const std::vector<std::string>& roles = getSocketRolesList();
  std::string csv;
  for(const auto& role : roles) {
    if(role == "back" || !isSocketRoleConnected(role)) {
      continue;
    }
    if(!csv.empty()) {
      csv += ",";
    }
    csv += role;
  }

  // "none" (instead of an empty value) lets the cloud distinguish "nothing
  // paired" from "old firmware that never reports".
  if(csv.empty()) {
    csv = "none";
  }
  return csv;
}

// role@ip pairs for the cloud UI ("heater@192.168.1.60,..."); addresses are
// sanitized on write and never contain ',' or '@'. One entry per role, even
// when several sockets share it: this is the summary older readers understand,
// and the full table travels in the socket_list chunks below.
static std::string connectedSocketIpsCsv() {
  const std::vector<std::string>& roles = getSocketRolesList();
  std::string csv;
  for(const auto& role : roles) {
    for(const auto& socket : smart_sockets) {
      // A role whose socket is being looked for again has no address to name;
      // the full table below still reports the socket itself.
      if(role == "back" || socket.role != role || socket.ip.empty()) {
        continue;
      }
      const std::string entry = role + "@" + socket.ip;
      // Addresses may be long hostnames; keep the summary inside what a log
      // message can carry and let the socket_list chunks be the complete
      // picture.
      if(csv.size() + entry.size() + 1 > MAX_REPORTED_VALUE_LEN) {
        break;
      }
      if(!csv.empty()) {
        csv += ",";
      }
      csv += entry;
      break;
    }
  }
  if(csv.empty()) {
    csv = "none";
  }
  return csv;
}

// What a row says about itself beyond its identity: whether it is on, off or
// not known to be either, and whether an override or a timer is deciding that.
// A change of this is what sends the table again - the seconds an override has
// left are left out on purpose, because they tick down every second and would
// re-report the table forever.
static uint8_t socketReportSignature(SmartSocket& socket) {
  const uint8_t state = !socket.state_known ? 0 : (socket.last_target ? 1 : 2);
  const uint8_t hold = socketOverrideHolds(socket) ? (socket.override_on ? 1 : 2) : 0;
  return (uint8_t)(state * 3 + hold);
}

// The state column: what the socket is doing, as far as the module knows. A
// socket it cannot reach, or one nobody drives, is reported as neither on nor
// off rather than as whatever it was last told.
static std::string socketStateColumn(const SmartSocket& socket) {
  if(!socket.state_known) {
    return std::string();
  }
  return socket.last_target ? "on" : "off";
}

// The fifth column: the override holding the row, else the timer it repeats on,
// else nothing. An override is reported with the seconds it has left, which is
// what makes it readable as a deadline by whoever receives the report.
static std::string socketHoldColumn(SmartSocket& socket) {
  if(socketOverrideHolds(socket)) {
    const TickType_t left = socket.override_until_tick - xTaskGetTickCount();
    const uint32_t seconds = (uint32_t)((left + configTICK_RATE_HZ - 1) / configTICK_RATE_HZ);
    return std::string("override=") + (socket.override_on ? "on" : "off") + "@" + std::to_string(seconds);
  }
  if(socket.timer_on_s > 0 && socket.timer_every_s > 0) {
    return "timer=" + std::to_string(socket.timer_on_s) + "/" + std::to_string(socket.timer_every_s);
  }
  return std::string();
}

static std::string socketReportRow(SmartSocket& socket) {
  // Everything but the address is bounded by what it can hold; a row stored by
  // an older build may carry a longer one, and it loses its address here rather
  // than pushing the chunk past what one log message carries.
  const std::string address = socket.ip.size() <= SOCKET_ADDRESS_MAX_LEN ? socket.ip : std::string();
  return socket.role + "|" + socket.id + "|" + address + "|" + socketStateColumn(socket) + "|" + socketHoldColumn(socket);
}

// The hold on the module's own light output, spelled like a row's override
// column without its name: `on@<seconds>`, `off@<seconds>`, or `none`.
static uint8_t lightHoldSignature() {
  bool on = false;
  return wifiLightOutputOverride(on) ? (on ? 1 : 2) : 0;
}

static std::string lightHoldValue() {
  bool on = false;
  if(!wifiLightOutputOverride(on)) {
    return "none";
  }
  const TickType_t left = light_output_override_until_tick - xTaskGetTickCount();
  const uint32_t seconds = (uint32_t)((left + configTICK_RATE_HZ - 1) / configTICK_RATE_HZ);
  return std::string(on ? "on" : "off") + "@" + std::to_string(seconds);
}

static void reportSocketsHardwareInfo() {
  if(smart_socket_cloud_handle == nullptr) {
    return;
  }
  // The table is a state and not an event: without a connection it waits and
  // goes out once as it is then. Queued at every change it would fill the log
  // queue within minutes, and what the diary should have would be dropped. The
  // same when it does not fit as a whole.
  const size_t lines = 4 + (smart_sockets.size() + SOCKETS_PER_REPORT_CHUNK - 1) / SOCKETS_PER_REPORT_CHUNK;
  if(!smart_socket_cloud_handle->isConnected() ||
     smart_socket_cloud_handle->logQueueSize() + lines > fg::Fridgecloud::logQueueCapacity()) {
    socket_report_due = true;
    return;
  }
  last_socket_report_tick = xTaskGetTickCount();
  socket_report_due = false;
  light_hold_reported_signature = lightHoldSignature();
  smart_socket_cloud_handle->log("hardware-info:light_hold=" + lightHoldValue(), 0);
  smart_socket_cloud_handle->log("hardware-info:sockets=" + connectedSocketRolesCsv(), 0);
  smart_socket_cloud_handle->log("hardware-info:socket_ips=" + connectedSocketIpsCsv(), 0);

  // The full table, chunked. A log message is serialised into a fixed-size
  // buffer, so a table of 32 sockets cannot travel as one value. Entry N of
  // chunk K describes the socket in slot K * SOCKETS_PER_REPORT_CHUNK + N, and
  // sockets_n says how many slots are live — chunks left over from a larger
  // table are then ignored rather than mistaken for current ones.
  smart_socket_cloud_handle->log("hardware-info:sockets_n=" + std::to_string(smart_sockets.size()), 0);

  for(size_t chunk = 0; chunk * SOCKETS_PER_REPORT_CHUNK < smart_sockets.size(); ++chunk) {
    std::string value;
    for(size_t i = 0; i < SOCKETS_PER_REPORT_CHUNK; ++i) {
      const size_t slot = chunk * SOCKETS_PER_REPORT_CHUNK + i;
      if(slot >= smart_sockets.size()) {
        break;
      }
      if(!value.empty()) {
        value += ",";
      }
      value += socketReportRow(smart_sockets[slot]);
      smart_sockets[slot].reported_signature = socketReportSignature(smart_sockets[slot]);
    }
    smart_socket_cloud_handle->log("hardware-info:socket_list" + std::to_string(chunk) + "=" + value, 0);
  }
}

// Sends the table again once a row, or the hold on the light output, is doing
// something else than the last report said. Spaced out, because a socket
// following an output that oscillates would otherwise report on every control
// pass and fill the log queue - except after an override command, which is a
// person's tap and not an oscillation.
static void reportSocketStateChanges() {
  if(smart_socket_cloud_handle == nullptr) {
    return;
  }
  if(socket_report_due) {
    reportSocketsHardwareInfo();
    return;
  }
  if((int32_t)(xTaskGetTickCount() - last_socket_report_tick) < (int32_t)SMART_SOCKET_REPORT_MIN_INTERVAL) {
    return;
  }
  if(light_hold_reported_signature != lightHoldSignature()) {
    reportSocketsHardwareInfo();
    return;
  }
  for(auto& socket : smart_sockets) {
    if(socket.reported_signature != socketReportSignature(socket)) {
      reportSocketsHardwareInfo();
      return;
    }
  }
}

// What this build accepts, announced once at boot. The cloud cannot read the
// firmware version as a number - it is the build's uuid - and a command a build
// does not know is dropped without a word, so anything added since the builds
// in the field has to be announced by name to be sent at all.
// Words only some hardware types add (wifiAddCapability), each with its comma.
static std::string extra_capabilities;

void wifiAddCapability(const char* capability) {
  extra_capabilities += std::string(",") + capability;
}

static void reportSocketCapabilities() {
  if(smart_socket_cloud_handle == nullptr) {
    return;
  }

  std::string roles;
  std::string pulses;
  for(const auto& role : getSocketRolesList()) {
    if(role == "back") {
      continue;
    }
    // The unassigned role is not in here: it is the empty string, which a
    // comma-separated list cannot carry, and no reader would gain anything
    // from it. Every device accepts it.
    roles += (roles.empty() ? "" : ",") + role;
    pulses += (pulses.empty() ? "" : ",") + role + ":" + std::to_string(socketRolePulseSeconds(role));
  }

  smart_socket_cloud_handle->log("hardware-info:socket_roles=" + roles, 0);
  smart_socket_cloud_handle->log("hardware-info:caps=socket_override,socket_timer,light_override,light_hold" + extra_capabilities, 0);
  smart_socket_cloud_handle->log("hardware-info:socket_pulse=" + pulses, 0);
}

void wifiSetUserInterface(fg::UserInterface* ui) {
  ui_handle = ui;
}

static std::function<void()> loads_off_hook;

void wifiSetLoadsOffHook(std::function<void()> hook) {
  loads_off_hook = hook;
}

// Pairing a camera or a socket runs inside the menu callback, so the control
// loop stands still for all of it and its outputs would stay as they were,
// while the radio scans, joins a setup access point and sweeps the network.
// Together those can dip a fridge's supply until it resets; the mode "Aus"
// helps, so the device switches its big loads off itself, and the loop's next
// pass switches back on what the regulation wants.
static void switchLoadsOffForRadioWork() {
  fg::Fridgecloud::beginRadioWork();
  if(loads_off_hook) loads_off_hook();
}

// A Terp Cam is paired with the radio's transmit power lowered from the
// default 19.5 dBm to 8.5 dBm: a fridge reset with POWERON seconds into every
// pairing, also with every load off (hosted data, 2026-12-23), and a lower
// power draws less current in the transmit bursts of the scan and the join.
// The camera's setup AP is next to the module; a scan that does not find it,
// or a join that fails, is tried once more at full power, and the home Wi-Fi
// is always joined at full power. The setting holds while the radio runs, so
// it is set again on the way back rather than left to a restart.
static constexpr wifi_power_t PAIRING_TX_POWER = WIFI_POWER_8_5dBm;
static wifi_power_t pairing_saved_tx_power = WIFI_POWER_19_5dBm;
static bool pairing_tx_low = false;

static bool pairingTxPowerIsLow() { return pairing_tx_low; }

static void pairingTxPowerLow() {
  if(!pairing_tx_low) {
    pairing_saved_tx_power = WiFi.getTxPower();
    pairing_tx_low = true;
  }
  WiFi.setTxPower(PAIRING_TX_POWER);
  Serial.printf("[pairing] tx power %d (quarter dBm)\n", (int)WiFi.getTxPower());
}

static void pairingTxPowerFull() {
  if(!pairing_tx_low) return;
  WiFi.setTxPower(pairing_saved_tx_power);
  pairing_tx_low = false;
  Serial.printf("[pairing] tx power %d (quarter dBm)\n", (int)WiFi.getTxPower());
}

// A camera told to join the home Wi-Fi, a socket told to switch its AP off and
// a camera reset over its AP all take away the AP the station is on. With
// auto-reconnect on, the framework answers every beacon timeout and every "no
// AP found" with disconnect() and begin() again, so the station scanned every
// channel back to back, at full power, until the pairing rejoined the home
// Wi-Fi seconds later - on its own event task, beside the pairing's own begin().
// Exactly then, at "Cam ins WLAN..." and "verbinde WLAN...", a fridge reset with
// POWERON on every try (2026-12-23). Auto-reconnect goes off before the request
// that takes the AP away and the station leaves it on purpose afterwards, so
// it waits quietly; connectToWifi() switches auto-reconnect on again for home.
static void beforeSetupApVanishes() {
  WiFi.setAutoReconnect(false);
}

static void afterSetupApVanished() {
  WiFi.disconnect(false, false);
}

static void reportTerpCamHardwareInfo(fg::Fridgecloud* cloud);

void wifiInitAuxCloudReporting(fg::Fridgecloud* cloud) {
  smart_socket_cloud_handle = cloud;
  ensureSmartSocketsLoaded();
  reportSocketCapabilities();
  reportSocketsHardwareInfo();
  reportTerpCamHardwareInfo(cloud);
}

void wifiInitTerpCamCloudReporting(fg::Fridgecloud* cloud) {
  smart_socket_cloud_handle = cloud;
  // A type without sockets announces only its own words (the grow screens):
  // no socket word, so the cloud never sends it a socket command.
  if(cloud != nullptr && !extra_capabilities.empty()) {
    cloud->log("hardware-info:caps=" + extra_capabilities.substr(1), 0);
  }
  reportTerpCamHardwareInfo(cloud);
}

static void reportTerpCamHardwareInfo(fg::Fridgecloud* cloud) {

  if(cloud != nullptr) {
    // Report the camera state on every boot, INCLUDING when there is none.
    // Staying silent when nothing is paired cannot clear a stale value in the
    // cloud — it would keep whatever it last heard, so a camera disconnected
    // while the module was offline would appear connected forever. "none" is
    // the same sentinel the disconnect path sends.
    const std::string cam_did = sanitizeSettingString(fg::settings().getStr(TERP_CAM_DID_NVS_KEY));
    cloud->log("hardware-info:webcam_did=" +
               ((!cam_did.empty() && cam_did.size() < 64) ? cam_did : std::string("none")), 0);
    // Where the camera last answered. The cloud can reach it over P2P itself,
    // and knowing the address means it can do so on this network rather than
    // asking the vendor's rendezvous servers where the camera is.
    const std::string cam_ip = sanitizeSettingString(fg::settings().getStr(TERP_CAM_IP_NVS_KEY));
    cloud->log("hardware-info:webcam_ip=" +
               ((!cam_ip.empty() && cam_ip.size() < 40) ? cam_ip : std::string("none")), 0);
    // The camera's P2P id. The controller relays the camera to the cloud only
    // once it knows it, so the cloud asks for a relay only while this is set.
    const std::string cam_uid = sanitizeSettingString(fg::settings().getStr(TERP_CAM_UID_NVS_KEY));
    cloud->log("hardware-info:webcam_uid=" +
               ((!cam_uid.empty() && cam_uid.size() < 40) ? cam_uid : std::string("none")), 0);
    // legacy: also surface a stored RTSP url if one was configured before
    const std::string cam_url = sanitizeSettingString(fg::settings().getStr(TERP_CAM_URL_NVS_KEY));
    cloud->log("hardware-info:webcam_url=" +
               ((!cam_url.empty() && cam_url.size() < 200) ? cam_url : std::string("none")), 0);
    // The password the camera was secured with. Only ever set at securing time
    // until now, so a controller that secured a camera before this line existed
    // (or whose report the cloud lost) left the cloud unable to authenticate to
    // the camera itself. Reporting it on every boot heals that. Empty means the
    // camera is still on the manufacturer default; hardware-info is stored
    // against the device, never written into the diary the user reads.
    const std::string cam_pwd = sanitizeSettingString(fg::settings().getStr(fg::TERP_CAM_PWD_NVS_KEY));
    if(!cam_pwd.empty() && cam_pwd.size() < 64) {
      cloud->log("hardware-info:webcam_pwd=" + cam_pwd, 0);
    }
    // Whether the cloud reads the camera off its own stream, through this
    // device's tunnel, at webcam_ip - or over the P2P relay.
    cloud->log(std::string("hardware-info:webcam_rtsp=") + (fg::terpCamStreams() ? "on" : "off"), 0);
    // That this build carries a stream camera over a relay (stream_relay) rather
    // than only through the MQTT tunnel; every type reports it, camera or not.
    cloud->log("hardware-info:stream_relay=on", 0);
  }
}

static bool isKnownSocketRole(const std::string& role) {
  // The empty role is "unassigned": a socket that is paired and reported but
  // never driven. It is a role a command may set, not one the menu offers.
  if(role.empty()) {
    return true;
  }
  const std::vector<std::string>& roles = getSocketRolesList();
  for(const auto& candidate : roles) {
    if(candidate != "back" && candidate == role) {
      return true;
    }
  }
  return false;
}

// Resolves the sockets a cloud command addresses: one slot when the caller
// named it, otherwise every socket of the role (which is what the command
// meant back when a role could only have one).
static std::vector<size_t> addressedSockets(const std::string& role, int slot) {
  std::vector<size_t> indexes;

  if(slot >= 0) {
    if((size_t)slot < smart_sockets.size()) {
      indexes.push_back((size_t)slot);
    }
    return indexes;
  }

  for(size_t i = 0; i < smart_sockets.size(); ++i) {
    if(smart_sockets[i].role == role) {
      indexes.push_back(i);
    }
  }
  return indexes;
}

bool wifiRemoveSmartSocket(const std::string& role, int slot) {
  ensureSmartSocketsLoaded();

  if(slot >= 0 ? (size_t)slot >= smart_sockets.size() : !isKnownSocketRole(role)) {
    return false;
  }

  std::vector<size_t> victims = addressedSockets(role, slot);

  // Back to front, so the indexes still to be removed stay valid.
  for(size_t i = victims.size(); i-- > 0;) {
    const SmartSocket socket = smart_sockets[victims[i]];
    smart_sockets.erase(smart_sockets.begin() + victims[i]);
    ++smart_sockets_epoch;

    if(smart_socket_cloud_handle != nullptr) {
      smart_socket_cloud_handle->log(std::string("message-smart-socket-disconnected:") + socket.role, 0);
    }

    // Best effort: factory-reset the socket so it reopens its pairing AP.
    // httpGet is heap-guarded and simply fails when offline.
    const std::string auth_query = socketAuthQuery(socket);
    if(!socket.ip.empty() && !auth_query.empty()) {
      const std::string reset_url = "http://" + socket.ip + "/cm?" + auth_query + "cmnd=Reset%201";
      httpGet(reset_url.c_str());
      esp_task_wdt_reset();
    }
  }

  persistSmartSockets();
  reportSocketsHardwareInfo();
  return true;
}

bool wifiSetSmartSocket(const std::string& role, const std::string& ip, const std::string& user, const std::string& password, int slot, bool append, bool set_credentials, uint32_t timer_on_s, uint32_t timer_every_s) {
  ensureSmartSocketsLoaded();
  ++smart_sockets_epoch;

  if(!isKnownSocketRole(role)) {
    return false;
  }

  // An address longer than a row can report is refused rather than stored and
  // then left out of the table: a socket the cloud cannot see is worse than a
  // command that says it did not work.
  const std::string clean_ip = sanitizeSettingString(ip);
  if(clean_ip.empty() || clean_ip.size() > SOCKET_ADDRESS_MAX_LEN || clean_ip.find(' ') != std::string::npos) {
    return false;
  }

  // A timer names both halves or neither, and both are bounded like an
  // override. On for at least as long as it is off makes no cycle.
  if(timer_on_s > 0 || timer_every_s > 0) {
    if(timer_on_s == 0 || timer_every_s == 0 || timer_on_s >= timer_every_s ||
       timer_every_s > SOCKET_HOLD_MAX_SECONDS) {
      return false;
    }
  }

  const std::string clean_user = sanitizeSettingString(user);
  const std::string clean_password = sanitizeSettingString(password);
  if(clean_user.size() > 48 || clean_password.size() > 48) {
    return false;
  }

  SmartSocket* target = nullptr;
  if(slot >= 0) {
    if((size_t)slot >= smart_sockets.size()) {
      return false;
    }
    target = &smart_sockets[(size_t)slot];
  }
  else if(!append) {
    // Without a slot the command still means "configure the socket of this
    // role"; with several of them the caller has to say which one. Adding
    // another one to the role is what `append` is for — the caller cannot name
    // a slot for a socket that does not exist yet.
    const std::vector<size_t> existing = addressedSockets(role, -1);
    if(existing.size() > 1) {
      return false;
    }
    if(existing.size() == 1) {
      target = &smart_sockets[existing[0]];
    }
  }

  // An address the table already holds names a socket it already has, so the
  // command configures that row instead of adding a second one for the same
  // socket — a duplicate would report the same hardware id and address twice
  // and switch its socket from two rows at once.
  if(target == nullptr) {
    for(auto& candidate : smart_sockets) {
      if(candidate.ip == clean_ip) {
        target = &candidate;
        break;
      }
    }
  }

  if(target == nullptr) {
    if(!canStoreAnotherSocket()) {
      return false;
    }
    smart_sockets.push_back(SmartSocket());
    ++smart_sockets_epoch;
    target = &smart_sockets.back();
  }

  const SmartSocket before = *target;

  // A different address is a different device until it says otherwise: drop the
  // learned hardware id so it is read back from whatever answers there now.
  if(target->ip != clean_ip) {
    target->id.clear();
    target->id_probed = false;
  }
  assignSocket(*target, role, clean_ip);
  // The timer is part of the row a set writes, like the role beside it: a
  // command that carries none leaves the socket without one.
  target->timer_on_s = timer_on_s;
  target->timer_every_s = timer_every_s;
  target->timer_cycle_tick = xTaskGetTickCount();
  // Only a command that carries credentials touches them. Re-addressing a
  // socket is the common case — a DHCP lease moved it — and a socket that has
  // its own web password answers the default ones with 401, so overwriting
  // them with an empty pair would leave it unreachable until it is factory
  // reset. Sending them explicitly still replaces them, empty putting the
  // socket back on the device default.
  if(set_credentials) {
    target->user = clean_password.empty() ? std::string() : clean_user;
    target->password = clean_password;
  }
  releaseStaleSocketAddress(clean_ip, target);

  persistSmartSockets();

  // From here on nothing commands the socket at the old address, or one that
  // lost its role, and one added by its address has no PulseTime to end an ON.
  if(!before.ip.empty() && !before.off_confirmed && (before.ip != clean_ip || role.empty())) {
    sendSocketPower(before, false);
  }

  if(smart_socket_cloud_handle != nullptr) {
    smart_socket_cloud_handle->log(std::string("message-smart-socket-connected:") + role, 0);
  }
  reportSocketsHardwareInfo();
  return true;
}

bool wifiTestSmartSocket(const std::string& role, int slot) {
  ensureSmartSocketsLoaded();

  const std::vector<size_t> targets = addressedSockets(role, slot);
  if(targets.empty()) {
    return false;
  }

  bool ok = true;
  smart_socket_test_running = true;
  for(size_t index : targets) {
    // Short ON pulse ending OFF; the control loop re-asserts the desired state
    // within its regular resend window afterwards.
    ok = sendSocketPower(smart_sockets[index], true) && ok;
    delayWithWatchdog(2000);
    const bool off = sendSocketPower(smart_sockets[index], false);
    smart_sockets[index].off_confirmed = off;
    ok = off && ok;
    noteSocketCommandSent(smart_sockets[index]);
  }
  smart_socket_test_running = false;
  return ok;
}

bool wifiHandleTerpCamCommand(const JsonDocument& command) {
  if(command["action"] == std::string("cam_relay")) {
    // Bridge the camera's P2P to a connection to the cloud (an HTTP upgrade on
    // `url`) so the cloud pulls the full-resolution still itself. Runs in its own
    // task (terpCamStartRelay) and returns at once, so a held session does not
    // block the control loop.
    const std::string url = command["url"] | "";
    const std::string token = command["token"] | "";
    const std::string key = command["key"] | "";
    fg::terpCamStartRelay(url, token, key);
    return true;
  }
  if(command["action"] == std::string("stream_relay")) {
    // Carry a TCP connection to a stream camera on this network to the cloud,
    // over the same kind of connection as cam_relay (fg::startStreamRelay).
    const std::string url = command["url"] | "";
    const std::string token = command["token"] | "";
    const std::string key = command["key"] | "";
    const std::string host = command["host"] | "";
    const int port = command["port"] | 0;
    if(port > 0 && port <= 65535) fg::startStreamRelay(url, token, key, host, (uint16_t)port);
    return true;
  }
  return false;
}

// How long an override may hold, in ticks. `auto` ends one, which is why it
// carries no duration.
static bool overrideTicks(const std::string& state, uint32_t seconds, bool& active, bool& on, TickType_t& until_tick) {
  if(state == "auto") {
    active = false;
    on = false;
    return true;
  }
  if((state != "on" && state != "off") || seconds == 0 || seconds > SOCKET_HOLD_MAX_SECONDS) {
    return false;
  }
  active = true;
  on = state == "on";
  until_tick = xTaskGetTickCount() + (TickType_t)seconds * configTICK_RATE_HZ;
  return true;
}

bool wifiOverrideSmartSocket(int slot, const std::string& state, uint32_t seconds) {
  ensureSmartSocketsLoaded();

  // An override names one socket. The role cannot stand in for it the way it
  // does for a removal: forcing every socket of a role from one tap is not
  // something a caller could have meant before this command existed.
  if(slot < 0 || (size_t)slot >= smart_sockets.size()) {
    return false;
  }

  SmartSocket& socket = smart_sockets[(size_t)slot];
  if(!overrideTicks(state, seconds, socket.override_active, socket.override_on, socket.override_until_tick)) {
    return false;
  }

  // Somebody is waiting with a finger on a switch, so the socket is re-asserted
  // on the next pass rather than at the end of the role's send interval.
  socket.initialized = false;
  ++smart_sockets_epoch;
  return true;
}

bool wifiOverrideOutput(const std::string& output, const std::string& state, uint32_t seconds) {
  if(output != "light") {
    return false;
  }
  return overrideTicks(state, seconds, light_output_override_active, light_output_override_on, light_output_override_until_tick);
}

bool wifiLightOutputOverride(bool& on) {
  if(!light_output_override_active) {
    return false;
  }
  // Expired overrides are forgotten here for the same reason a socket's are.
  if((int32_t)(light_output_override_until_tick - xTaskGetTickCount()) <= 0) {
    light_output_override_active = false;
    return false;
  }
  on = light_output_override_on;
  return true;
}

bool wifiHandleAuxCommand(const JsonDocument& command, fg::Fridgecloud* cloud) {
  if(!command["action"]) {
    return false;
  }
  if(wifiHandleTerpCamCommand(command)) {
    return true;
  }

  // Optional: addresses one socket of a role, as reported in socket_list.
  // Absent means "the socket of this role", which is all a command could mean
  // before a role could have several.
  const int slot = command["slot"].isNull() ? -1 : command["slot"].as<int>();

  if(command["action"] == std::string("socket_remove")) {
    const std::string role = command["role"] | "";
    if(!wifiRemoveSmartSocket(role, slot) && cloud) {
      cloud->log(std::string("message-aux-command-failed:socket_remove:") + role, 1);
    }
    return true;
  }

  if(command["action"] == std::string("socket_set")) {
    const std::string role = command["role"] | "";
    const std::string ip = command["ip"] | "";
    const std::string user = command["user"] | "";
    const std::string password = command["password"] | "";
    // Optional, and left out by a caller that only re-addresses a socket: the
    // stored credentials then stay as they are instead of being cleared.
    const bool set_credentials = command.containsKey("password");
    // Adds a socket to the role rather than configuring the one it has. Absent
    // (every caller before a role could hold several) means the latter.
    const bool append = command["append"] | false;
    // The timer the roles that run on one repeat. A command without it leaves
    // the socket without a timer, as it leaves it without anything else it did
    // not name.
    const uint32_t timer_on_s = command["timer"]["onS"] | 0u;
    const uint32_t timer_every_s = command["timer"]["everyS"] | 0u;
    if(!wifiSetSmartSocket(role, ip, user, password, slot, append, set_credentials, timer_on_s, timer_every_s) && cloud) {
      cloud->log(std::string("message-aux-command-failed:socket_set:") + role, 1);
    }
    return true;
  }

  if(command["action"] == std::string("socket_override")) {
    // One socket by its slot, or an output the module drives itself by name.
    const std::string output = command["output"] | "";
    const std::string state = command["state"] | "";
    const uint32_t seconds = command["seconds"] | 0u;
    const bool ok = output.empty() ? wifiOverrideSmartSocket(slot, state, seconds)
                                   : wifiOverrideOutput(output, state, seconds);
    socket_report_due = socket_report_due || ok;
    if(!ok && cloud) {
      cloud->log("message-aux-command-failed:socket_override:" + (output.empty() ? std::to_string(slot) : output), 1);
    }
    return true;
  }

  if(command["action"] == std::string("socket_test")) {
    const std::string role = command["role"] | "";
    if(!wifiTestSmartSocket(role, slot)) {
      if(cloud) {
        cloud->log(std::string("message-smart-socket-cmd-failed:") + role + ":test", 1);
      }
    }
    else if(cloud) {
      cloud->log(std::string("message-smart-socket-tested:") + role, 0);
    }
    return true;
  }

  return false;
}

std::vector<std::string> getSocketRoleOptions() {
  const std::vector<std::string>& base_roles = getSocketRolesList();

  std::vector<std::string> role_options;
  role_options.reserve(base_roles.size());

  for(const auto& role : base_roles) {
    if(role == "back") {
      role_options.push_back(tr(Text::BACK));
    }
    else {
      std::string display_name = socketRoleLabel(role);
      if(isSocketRoleConnected(role)) {
        display_name = "* " + display_name;
      }
      role_options.push_back(display_name);
    }
  }

  return role_options;
}

bool provisionSmartSocket(const std::string& socket_role, const std::string& home_ssid, const std::string& home_password, std::string& socket_ip, std::string& error_message, const std::function<void(const char*)>& progress_callback) {
  auto emit_status = [&](const char* message) {
    Serial.println(message);
    if(progress_callback) {
      progress_callback(message);
    }
  };

  const std::string home_ssid_clean = sanitizeSettingString(home_ssid);
  const std::string home_password_clean = sanitizeSettingString(home_password);
  const std::string socket_name = "socket_" + socket_role;

  bool reconnected_to_home = false;
  auto reconnect_home = [&]() {
    if(reconnected_to_home) {
      return true;
    }
    emit_status(tr(Text::RECONNECT_WIFI));
    if(!connectToWifi(home_ssid_clean, home_password_clean)) {
      return false;
    }
    reconnected_to_home = true;
    return true;
  };

  auto fail_with_reconnect = [&](const char* message) {
    error_message = message;
    if(!reconnect_home()) {
      error_message = tr(Text::RECONNECT_FAIL);
    }
    return false;
  };

  std::string mqtt_password = sanitizeSettingString(fg::settings().getStr("mqtt_pass"));
  if(mqtt_password.empty()) {
    fg::SettingsManager provisioning(NVS_PART, "fg_provisioning");
    mqtt_password = sanitizeSettingString(provisioning.getStr("mqtt_password"));
  }

  if(mqtt_password.empty()) {
    return fail_with_reconnect(tr(Text::MQTT_PASS_MISS));
  }

  if(!canStoreAnotherSocket()) {
    return fail_with_reconnect(tr(Text::SOCKET_LIMIT));
  }

  emit_status(tr(Text::CONFIG_SOCKET));
  delayWithWatchdog(2000);
  const uint16_t pulse_value = socketRolePulseTimeValue(socket_role);
  std::string config_url = std::string("http://") + SMART_SOCKET_AP_IP + "/cm?cmnd=Backlog%20"
                         + urlEncode("DeviceName " + socket_name + "; ")
                         + urlEncode("Hostname " + socket_name + "; ")
                         + urlEncode("PowerOnState 0; ")
                         + urlEncode("PulseTime " + std::to_string(pulse_value) + "; ")
                         + urlEncode("WiFiTest2 " + home_ssid_clean + "+" + home_password_clean + "; ")
                         + urlEncode("WebPassword " + mqtt_password);

  if(!httpGet(config_url.c_str())) {
    return fail_with_reconnect(tr(Text::CONFIG_FAIL));
  }

  emit_status(tr(Text::CONFIG_SENT));
  delayWithWatchdog(2000);

  const std::string auth_query = "user=admin&password=" + urlEncode(mqtt_password) + "&";

  emit_status(tr(Text::WAIT_FOR_IP));
  delayWithWatchdog(8000);

  std::string ip_response;
  std::string ip_url = std::string("http://") + SMART_SOCKET_AP_IP + "/cm?" + auth_query + "cmnd=IPAddress1";
  bool ip_command_ok = httpGet(ip_url.c_str(), &ip_response);

  // Read the hardware id while the socket's own AP still answers: from here on
  // it is what identifies the socket if its address ever changes.
  const std::string socket_id = readSocketId(SMART_SOCKET_AP_IP, auth_query);

  std::string ap_url = std::string("http://") + SMART_SOCKET_AP_IP + "/cm?" + auth_query + "cmnd=Ap%202";
  beforeSetupApVanishes();
  bool ap_command_ok = httpGet(ap_url.c_str());
  afterSetupApVanished();

  if(!reconnect_home()) {
    error_message = tr(Text::RECONNECT_FAIL);
    return false;
  }

  // A socket that has not joined the home network yet answers with the address
  // of its own access point, which is where every socket in pairing mode sits.
  // Storing it would point the row at whatever else the module can reach there.
  if(!ip_command_ok || !parseSmartSocketIp(ip_response, socket_ip) || socket_ip == SMART_SOCKET_AP_IP) {
    error_message = tr(Text::IP_LOOKUP_FAIL);
    return false;
  }

  if (!ap_command_ok) {
    emit_status(tr(Text::AP_MODE_STILL_ON));
    delayWithWatchdog(2000);
  }

  // A socket that is already in the table is the same hardware coming back:
  // added by address from the cloud before, or paired again after a factory
  // reset. Its row is updated rather than a second one added — two rows for one
  // socket report the same hardware id and address, and the older row still
  // carries the credentials this pairing has just replaced, so it would fail
  // every command from here on.
  SmartSocket* target = findSocketById(socket_id, nullptr);
  if(target == nullptr) {
    for(auto& candidate : smart_sockets) {
      // A row that knows a different socket's id is at a stale address and is
      // left to the release below; one that knows none, or none of its own
      // because this pairing could not read it, describes what sits here.
      if((candidate.id.empty() || socket_id.empty()) && candidate.ip == socket_ip) {
        target = &candidate;
        break;
      }
    }
  }
  if(target == nullptr) {
    smart_sockets.push_back(SmartSocket());
    ++smart_sockets_epoch;
    target = &smart_sockets.back();
  }

  assignSocket(*target, socket_role, socket_ip);
  // A factory reset does not change a MAC, so an id the row already carries
  // still describes this socket — a pairing that could not read one keeps it.
  if(!socket_id.empty()) {
    target->id = socket_id;
  }
  target->id_probed = !target->id.empty();
  // Pairing sets the socket's web password to the module's own, so credentials
  // entered for it by hand no longer open it.
  target->user.clear();
  target->password.clear();
  releaseStaleSocketAddress(socket_ip, target);
  persistSmartSockets();

  if(smart_socket_cloud_handle != nullptr) {
    smart_socket_cloud_handle->log(std::string("message-smart-socket-connected:") + socket_role, 0);
  }
  reportSocketsHardwareInfo();


  emit_status(tr(Text::SOCKET_CONFIGURED));
  delayWithWatchdog(2000);

  return true;
}

bool isHexSegment(const std::string& value, size_t expected_len) {
  if(value.size() != expected_len) {
    return false;
  }

  for(unsigned char c : value) {
    if(!std::isxdigit(c)) {
      return false;
    }
  }

  return true;
}

static const std::string* findSmartSocketPrefix(const std::string& value) {
  for(const auto& prefix : SMART_SOCKET_SSID_PREFIXES) {
    if(value.rfind(prefix, 0) == 0) {
      return &prefix;
    }
  }
  return nullptr;
}

bool isSmartSocketSsid(const std::string& value) {
  const std::string* prefix = findSmartSocketPrefix(value);
  if(prefix == nullptr) {
    return false;
  }

  std::string suffix = value.substr(prefix->size());
  auto divider_pos = suffix.find('-');
  if(divider_pos == std::string::npos || suffix.find('-', divider_pos + 1) != std::string::npos) {
    return false;
  }

  return isHexSegment(suffix.substr(0, divider_pos), 6) && isHexSegment(suffix.substr(divider_pos + 1), 4);
}

std::vector<std::string> scanSmartSocketSsids() {
  std::vector<std::string> all_ssids = scanWifiNetworks();
  std::vector<std::string> smart_socket_ssids;

  for(const auto& network_ssid : all_ssids) {
    if(isSmartSocketSsid(network_ssid)) {
      smart_socket_ssids.push_back(network_ssid);
    }
  }

  return smart_socket_ssids;
}

std::string smartSocketDisplayName(const std::string& ssid) {
  const std::string* prefix = findSmartSocketPrefix(ssid);
  if(prefix != nullptr) {
    return ssid.substr(prefix->size());
  }

  return ssid;
}

std::vector<std::string> scanWifiNetworks() {
  // Waits while the scan runs and no longer: a scan that failed to start
  // (WIFI_SCAN_FAILED), found nothing or ran past the timeout used to keep this
  // loop spinning for good - feeding the watchdog, so the module froze with
  // its display and its control loop instead of rebooting.
  WiFi.scanNetworks(true);
  auto scanstart = xTaskGetTickCount();
  int n = WiFi.scanComplete();
  while(n == WIFI_SCAN_RUNNING && xTaskGetTickCount() - scanstart <= pdMS_TO_TICKS(WIFI_SCAN_TIMEOUT)) {
    delay(10);
    esp_task_wdt_reset();
    n = WiFi.scanComplete();
  }
  if(n < 0) n = 0;

  std::vector<std::string> ssids;

  Serial.println("Scan done");
  if (n == 0) {
      Serial.println("no networks found");
  } else {
      Serial.print(n);
      Serial.println(" networks found");
      Serial.println("Nr | SSID                             | RSSI | CH | Encryption");
      for (int i = 0; i < n; ++i) {
          // Print SSID and RSSI for each network found
          Serial.printf("%2d",i + 1);
          Serial.print(" | ");
          Serial.printf("%-32.32s", WiFi.SSID(i).c_str());
          Serial.print(" | ");
          Serial.printf("%4d", WiFi.RSSI(i));
          Serial.print(" | ");
          Serial.printf("%2d", WiFi.channel(i));
          Serial.print(" | ");
          switch (WiFi.encryptionType(i))
          {
          case WIFI_AUTH_OPEN:
              Serial.print("open");
              break;
          case WIFI_AUTH_WEP:
              Serial.print("WEP");
              break;
          case WIFI_AUTH_WPA_PSK:
              Serial.print("WPA");
              break;
          case WIFI_AUTH_WPA2_PSK:
              Serial.print("WPA2");
              break;
          case WIFI_AUTH_WPA_WPA2_PSK:
              Serial.print("WPA+WPA2");
              break;
          case WIFI_AUTH_WPA2_ENTERPRISE:
              Serial.print("WPA2-EAP");
              break;
          default:
              Serial.print("unknown");
          }
          Serial.println();

          // One row per name. A mesh or a repeater answers on several bands
          // and channels, and the list is there to pick a network, not a
          // radio - the duplicates are indistinguishable once drawn.
          auto name = trimSpaces(WiFi.SSID(i).c_str());
          if(std::find(ssids.begin(), ssids.end(), name) == ssids.end()) {
            ssids.push_back(name);
          }
          delay(10);
      }
  }
  Serial.println("");

  // Delete the scan result to free memory for code below.
  WiFi.scanDelete();
  return ssids;
}
