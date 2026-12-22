#pragma once

#include "fghmi.h"
#include "fridgecloud.h"
#include <functional>

// Outgoing HTTP requests (Smart Socket control, claim/provisioning, etc.) are
// skipped when free heap is below this threshold to avoid tripping the task
// watchdog inside HTTPClient. The health watchdog in main.cpp uses the same
// value so a sustained shortage that keeps httpGet skipping also reboots the
// device, instead of leaving outputs uncontrolled indefinitely.
static constexpr uint32_t HTTP_MIN_FREE_HEAP = 45000;

namespace fg {
  // Tells someone holding a phone what to do: join this wifi, then open this
  // url. Both phone flows use it - the AP portal passes the ssid to join, the
  // change-server screen leaves it empty because the phone is already on the
  // same network as the device.
  class PhoneSetupDash: public MenuItem {
    std::string ssid;
    std::string ip;

    std::function<void(void)> callback = nullptr;

  public:
    PhoneSetupDash(std::string ip, std::function<void(void)> callback, std::string ssid = "");

    // This screen is read by somebody who then has to pick up a phone, join a
    // network and type a url. Half a minute takes the address away in the
    // middle of that, so it stays lit for three.
    unsigned int idleTicks() const override { return UI_TICKS_PER_SECOND * 180; }

    void draw() override;
    void prev() override;
    void next() override;
    void enter() override;
    void hold() override;
  };

  class WifiStaDash: public MenuItem {
    std::string ssid;
    std::string password;
    std::string ip;
    float rssi;

    std::function<void(void)> callback = nullptr;

  public:
    WifiStaDash(std::string ssid, std::string ip, float rssi, std::function<void(void)> callback);

    void draw() override;
    void prev() override;
    void next() override;
    void enter() override;
    void hold() override;
  };

}

// What the hardware type is doing, as the socket roles that follow an output
// read it. Roles that run on their own timer (pump, custom timer), one that
// only ever follows an override (manual) and a socket with no role at all are
// not in here: nothing the control loop computes decides them.
struct SmartSocketOutputStates {
  bool dehumidifier_on = false;
  bool heater_on = false;
  bool light_on = false;
  bool secondary_light_on = false;
  bool co2_on = false;
  bool humidifier_on = false;
  // Circulation and fan sockets move air whenever the module is controlling at
  // all, so both follow this instead of an output of their own.
  bool running = false;
  // The air is so far above its target that the module's own heater is cut. A
  // heater socket is then off whatever else would hold it on, an override from
  // the cloud included.
  bool heater_too_warm = false;
};

// Upper bound on the number of paired smart sockets. Any number of them may
// share a role, so this — not the list of roles — is what limits how many
// sockets a module drives. It bounds NVS use and, together with the per-tick
// budget in wifi.cpp, the time one sync pass can spend on HTTP.
static constexpr size_t MAX_SMART_SOCKETS = 32;

bool initializeWifi();
void resetCredentials();
void wifiTick();
// The smart sockets' HTTP, on the network task under fg::busyui::Hold; the
// first says, without the lock, whether there is anything to do.
bool wifiNetTickWanted();
// False when the pass lost the lock to the loop task midway.
bool wifiNetTick();
bool wifiIsConnected();
bool wifiIsConfigured();
// with_system_entries: also lists reboot and the connection-loss reboot, for
// the types whose menus have no system group of their own.
void showWifiUi(fg::UserInterface* ui, fg::Fridgecloud* cloud, bool with_system_entries = true);
void showSmartSocketsUi(fg::UserInterface* ui, fg::Fridgecloud* cloud);
void showTerpCamUi(fg::UserInterface* ui, fg::Fridgecloud* cloud);

// Hands the display over so aux-device housekeeping (looking for smart sockets
// or the camera on the network) can wait for an idle display. A network sweep
// takes long enough that running it under somebody's fingers would show.
void wifiSetUserInterface(fg::UserInterface* ui);

// What pairing a camera or a socket, and resetting a camera, call before they
// take the radio with the loop standing still: the module's controller
// switching its big loads off (AutomationController::switchLoadsOff).
void wifiSetLoadsOffHook(std::function<void()> hook);

// Commands every socket assigned to the role. True when they all accepted it
// (and when the role has no socket at all).
bool sendSmartSocketPower(const std::string& role, bool turn_on);
void wifiReportSmartSocketOutputs(const SmartSocketOutputStates& states);
void wifiForceAllSmartSocketsOff();

// Reports the aux-device state (paired smart sockets, Terp Cam URL) to the
// cloud via hardware-info logs. Log messages are queued, so this is safe to
// call before the cloud connection is up (and without any network at all).
void wifiInitAuxCloudReporting(fg::Fridgecloud* cloud);
/** A word for `hardware-info:caps` beyond the socket ones (`grow`); before
 *  wifiInitAuxCloudReporting or wifiInitTerpCamCloudReporting. */
void wifiAddCapability(const char* capability);

// The Terp Cam part of the above, for hwtypes that drive no smart sockets; it
// reports `caps` too when wifiAddCapability gave it a word.
void wifiInitTerpCamCloudReporting(fg::Fridgecloud* cloud);

// A `slot` of -1 in the calls below means "the sockets of this role" — every
// one of them for remove/test, and the single existing one for set. That is
// what a command could mean before a role could hold several sockets, so old
// callers keep working. A slot >= 0 addresses one socket by its position in
// the device's socket_list hardware report.

// Removes paired smart sockets. Idempotent for known roles: removing a role
// that has none just re-reports the current state. Returns false only for an
// unknown role or an out-of-range slot.
bool wifiRemoveSmartSocket(const std::string& role, int slot = -1);

// Assigns/updates a socket by IP (cloud-managed, e.g. a foreign Tasmota plug
// that was never paired via the AP flow), or adds one when the role has none.
// Returns false when the role already holds several sockets and no slot says
// which one is meant.
//
// `set_credentials` says whether user+password are part of the command at all.
// False leaves whatever is stored for that socket alone, so re-addressing a
// socket that has its own web password does not lock the device out of it. True
// replaces them, and an empty password then puts the socket back on the default
// admin/mqtt_pass credentials. A socket being added starts on the default
// either way.
//
// `append` adds a socket to the role instead of configuring the one it has.
// A caller that wants a second heater has no slot to name yet — the socket
// does not exist — so it has to say so, and a slotless set keeps meaning
// "configure this role's socket" for everyone who called it before.
//
// `timer_on_s` / `timer_every_s` is what the roles that run on a timer repeat:
// on for so long, that often. It belongs to the row and is stored with it, so
// it survives a restart where an override does not. Zero is no timer, and a
// command carrying none clears whatever the row had — the timer is part of what
// a set writes, like the role and the address beside it.
bool wifiSetSmartSocket(const std::string& role, const std::string& ip, const std::string& user, const std::string& password, int slot = -1, bool append = false, bool set_credentials = true, uint32_t timer_on_s = 0, uint32_t timer_every_s = 0);

// Pulses the addressed sockets ON for ~2s and back OFF (blocking, watchdog-fed).
// The control loop re-asserts the desired state within its resend window.
bool wifiTestSmartSocket(const std::string& role, int slot = -1);

// Forces one socket on or off for `seconds`; the state "auto" hands it back to
// its role. The override lives in RAM with an expiry and is consulted before
// the row's timer and before its role's target, so it survives neither the
// expiry nor a reboot. That is the failsafe: nothing outside the firmware can
// hold a socket for longer than it asked for.
bool wifiOverrideSmartSocket(int slot, const std::string& state, uint32_t seconds);

// The same for an output the module drives itself rather than through a socket.
// Only the light output takes one.
bool wifiOverrideOutput(const std::string& output, const std::string& state, uint32_t seconds);

// Whether an override is holding the module's own light output, and to what.
// The hardware type asks once it has computed the light it would otherwise run.
bool wifiLightOutputOverride(bool& on);

// Handles the cloud aux-device commands shared by all socket-capable
// hwtypes (cam_relay / socket_remove / socket_set / socket_test). Returns true when the
// command was one of these actions; hwtype-specific commands stay with the
// caller.
bool wifiHandleAuxCommand(const JsonDocument& command, fg::Fridgecloud* cloud);

// Handles the Terp Cam commands (cam_relay); part of wifiHandleAuxCommand, and
// on its own for hwtypes that drive no smart sockets.
bool wifiHandleTerpCamCommand(const JsonDocument& command);
