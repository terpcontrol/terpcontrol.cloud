#include <Arduino.h>
#include <WiFi.h>
#include <WiFiUdp.h>
#include <WiFiClientSecure.h>
#include <esp_task_wdt.h>
#include <algorithm>
#include "mbedtls/aes.h"
#include "lwip/etharp.h"
#include "lwip/priv/tcpip_priv.h"

#include "terpcam.h"
#include "busyui.h"
#include "settings.h"

// Terp Cam (a VStarcam OEM) client on the camera's LAN.
//
// Protocol (reverse-engineered, docs §15/§16): every UDP payload is obfuscated
// with a table cipher; underneath it is CS2 PPPP — `F1 <type> <len16> <payload>`.
// Flow: LanSearch -> the camera answers PunchPkt (which carries its DID) ->
// Hello/P2pReq/DevLgn/Punch to authenticate -> DRW CGIs on channel 0.
//
// The controller takes no stills itself: it pairs, secures, finds and resets
// the camera, and bridges its P2P to the cloud (terpCamStartRelay), which pulls
// the full-resolution keyframe itself.
//
// MEMORY: everything below is file-static or stack, apart from the relay's
// 2 KB buffer, which lives only as long as a relay does.

namespace fg {
  namespace {

    // 256-byte substitution table. `const` so it lives in flash, not RAM.
    const uint8_t SBOX[256] = {
      0x7c,0x9c,0xe8,0x4a,0x13,0xde,0xdc,0xb2,0x2f,0x21,0x23,0xe4,0x30,0x7b,0x3d,0x8c,
      0xbc,0x0b,0x27,0x0c,0x3c,0xf7,0x9a,0xe7,0x08,0x71,0x96,0x00,0x97,0x85,0xef,0xc1,
      0x1f,0xc4,0xdb,0xa1,0xc2,0xeb,0xd9,0x01,0xfa,0xba,0x3b,0x05,0xb8,0x15,0x87,0x83,
      0x28,0x72,0xd1,0x8b,0x5a,0xd6,0xda,0x93,0x58,0xfe,0xaa,0xcc,0x6e,0x1b,0xf0,0xa3,
      0x88,0xab,0x43,0xc0,0x0d,0xb5,0x45,0x38,0x4f,0x50,0x22,0x66,0x20,0x7f,0x07,0x5b,
      0x14,0x98,0x1d,0x9b,0xa7,0x2a,0xb9,0xa8,0xcb,0xf1,0xfc,0x49,0x47,0x06,0x3e,0xb1,
      0x0e,0x04,0x3a,0x94,0x5e,0xee,0x54,0x11,0x34,0xdd,0x4d,0xf9,0xec,0xc7,0xc9,0xe3,
      0x78,0x1a,0x6f,0x70,0x6b,0xa4,0xbd,0xa9,0x5d,0xd5,0xf8,0xe5,0xbb,0x26,0xaf,0x42,
      0x37,0xd8,0xe1,0x02,0x0a,0xae,0x5f,0x1c,0xc5,0x73,0x09,0x4e,0x69,0x24,0x90,0x6d,
      0x12,0xb3,0x19,0xad,0x74,0x8a,0x29,0x40,0xf5,0x2d,0xbe,0xa5,0x59,0xe0,0xf4,0x79,
      0xd2,0x4b,0xce,0x89,0x82,0x48,0x84,0x25,0xc6,0x91,0x2b,0xa2,0xfb,0x8f,0xe9,0xa6,
      0xb0,0x9e,0x3f,0x65,0xf6,0x03,0x31,0x2e,0xac,0x0f,0x95,0x2c,0x5c,0xed,0x39,0xb7,
      0x33,0x6c,0x56,0x7e,0xb4,0xa0,0xfd,0x7a,0x81,0x53,0x51,0x86,0x8d,0x9f,0x77,0xff,
      0x6a,0x80,0xdf,0xe2,0xbf,0x10,0xd7,0x75,0x64,0x57,0x76,0xf3,0x55,0xcd,0xd0,0xc8,
      0x18,0xe6,0x36,0x41,0x62,0xcf,0x99,0xf2,0x32,0x4c,0x67,0x60,0x61,0x92,0xca,0xd3,
      0xea,0x63,0x7d,0x16,0xb6,0x8e,0xd4,0x68,0x35,0xc3,0x52,0x9d,0x46,0x44,0x1e,0x17,
    };
    // Global derived key (constant for this SDK build).
    const uint8_t DK[4] = { 44, 212, 96, 6 };

    constexpr uint16_t DISCOVERY_PORT   = 32108;
    constexpr uint32_t DISCOVER_MS      = 4000;   // wait for the camera to answer
    constexpr uint32_t CACHED_PEER_MS   = 800;    // ask the last known address first
    constexpr uint32_t SEARCH_MS        = 12000;  // stand-alone search after repeated misses
    // Repeated failures to reach the camera at all. The address it answers on
    // is a DHCP lease, so after this many misses it is worth searching for it
    // again rather than retrying the same place forever.
    constexpr uint8_t  MISSES_BEFORE_SEARCH = 10;
    constexpr uint32_t AUTH_MS          = 6000;   // handshake until a CGI replies
    constexpr size_t   MAX_DGRAM        = 1200;   // camera datagrams are <= 1032
    constexpr uint8_t  CMD_CHANNEL      = 0;      // CGIs and their replies
    constexpr uint32_t RESET_CONFIRM_MS = 4000;
    // A camera that has just been handed wifi credentials takes a while to show
    // up on the network, so securing it keeps looking rather than giving up on
    // the first miss and leaving it on the manufacturer's password.
    constexpr uint32_t SECURE_FIND_MS   = 90000;   // keep resending restore_factory until it answers

    // --- static working buffers (no heap) --------------------------------
    uint8_t  g_rx[MAX_DGRAM];        // one inbound datagram, decoded in place
    uint8_t  g_tx[256];              // outbound packet (handshake / CGI / ack)
    char     g_reply[MAX_DGRAM + 64];  // a get_status reply as text, see authenticate

    // Trim whitespace/control characters the way stored settings are read
    // elsewhere, without pulling in wifi.cpp's file-local helper.
    bool settingIsEmpty(const std::string& value) {
      for(char c : value) {
        if((unsigned char)c > 0x20) return false;
      }
      return true;
    }

    // Consecutive sessions that never found the camera. Reset as soon as one
    // does: a session that opens proves the stored address still reaches it.
    uint8_t g_camera_misses = 0;

    // Set while the relay task owns the camera (see terpCamStartRelay). The other
    // camera paths share g_rx/g_tx and the discovery state with it, so they stand
    // down while it is true.
    volatile bool g_relay_active = false;
    // Asks a running relay task to end, so a path that must own the camera (a
    // factory reset on disconnect) can take it over rather than be refused.
    volatile bool g_relay_stop = false;
    TaskHandle_t g_relay_task = nullptr;
    // The address a relay last brought a camera's stream from, and when. Written
    // by the relay task and read once it has ended, so it needs no lock.
    volatile uint32_t g_relayed_ip = 0;
    volatile uint32_t g_relayed_at = 0;

    // Whether a camera is paired at all.
    bool camIsPaired() {
      const std::string stored(fg::settings().getStr("webcam_did").c_str());
      return !stored.empty() && stored != "none";
    }

    // Where the camera last answered. Only ever a shortcut: a stale address
    // simply fails the unicast round and the broadcast takes over.
    std::string cachedCamIp() {
      return std::string(fg::settings().getStr("webcam_ip").c_str());
    }

    // Set when the address changed, so the next call that holds a cloud handle
    // can report it. The cloud reaches the camera on this network itself, and
    // this is how it learns where to look — so a move has to be told, not just
    // remembered locally.
    std::string g_cam_ip_to_report;

    // The camera's own P2P id, taken from the PunchPkt it answers discovery
    // with. The cloud needs it to reach the camera from outside this network,
    // and reading it here means nobody has to look it up anywhere.
    std::string g_cam_uid_to_report;

    // 20 packed bytes -> the id as it is written down: 4 letters, a number, 5
    // letters (e.g. VSTH581824TJXUG).
    std::string formatCamUid(const uint8_t* did) {
      char prefix[5] = { (char)did[0], (char)did[1], (char)did[2], (char)did[3], 0 };
      uint64_t number = 0;
      for(int i = 4; i < 12; i++) number = (number << 8) | did[i];
      char suffix[6] = { (char)did[12], (char)did[13], (char)did[14], (char)did[15], (char)did[16], 0 };
      char out[40];
      snprintf(out, sizeof(out), "%s%llu%s", prefix, (unsigned long long)number, suffix);
      return std::string(out);
    }

    // Only called once a session has proven the camera is ours (see
    // authenticate): a uid or address read off a neighbour's camera would
    // otherwise steer every later session there.
    void rememberCamUid(const uint8_t* did) {
      const std::string uid = formatCamUid(did);
      if(uid.size() < 6 || uid == std::string(fg::settings().getStr("webcam_uid").c_str())) return;
      fg::settings().setStr("webcam_uid", uid.c_str());
      fg::settings().commit();
      g_cam_uid_to_report = uid;
    }

    // Who discovery accepts. A camera whose P2P id is known is the only one that
    // counts; before that, any camera does except those a session has already
    // found to be somebody else's. Every camera on the LAN answers a broadcast,
    // and a second one - the old camera, a neighbour's - used to be taken by
    // whichever answered first.
    constexpr uint8_t MAX_FOREIGN = 3;
    std::string g_want_uid;
    uint8_t g_foreign[MAX_FOREIGN][20];
    uint8_t g_foreign_n = 0;

    bool acceptable(const uint8_t* did) {
      for(uint8_t i = 0; i < g_foreign_n; i++) {
        if(memcmp(g_foreign[i], did, 20) == 0) return false;
      }
      return g_want_uid.empty() || formatCamUid(did) == g_want_uid;
    }

    // A camera that turned out to be somebody else's must not stay where the
    // controller looks first.
    void forgetForeign(const uint8_t* did, const IPAddress& ip) {
      bool changed = false;
      if(formatCamUid(did) == g_want_uid) {
        fg::settings().erase("webcam_uid");
        g_want_uid.clear();
        changed = true;
      }
      if(std::string(ip.toString().c_str()) == cachedCamIp()) {
        fg::settings().erase("webcam_ip");
        changed = true;
      }
      if(changed) fg::settings().commit();
      if(g_foreign_n < MAX_FOREIGN) memcpy(g_foreign[g_foreign_n++], did, 20);
    }

    void rememberCamIp(const IPAddress& ip) {
      const std::string address(ip.toString().c_str());
      if(address.empty() || address == cachedCamIp()) {
        return;
      }
      fg::settings().setStr("webcam_ip", address.c_str());
      fg::settings().commit();
      g_cam_ip_to_report = address;
    }

    void reportCamIp(Fridgecloud* cloud) {
      if(cloud == nullptr) return;
      if(!g_cam_ip_to_report.empty()) {
        cloud->log("hardware-info:webcam_ip=" + g_cam_ip_to_report, 0);
        g_cam_ip_to_report.clear();
      }
      if(!g_cam_uid_to_report.empty()) {
        cloud->log("hardware-info:webcam_uid=" + g_cam_uid_to_report, 0);
        g_cam_uid_to_report.clear();
      }
    }

    // Symmetric table cipher. `prev` is always the ciphertext byte, so encrypt
    // and decrypt differ only in which side that is.
    void obfuscate(uint8_t* buf, size_t len) {
      uint8_t prev = 0;
      for(size_t i = 0; i < len; i++) {
        uint8_t c = SBOX[(uint8_t)(DK[prev & 3] + prev)] ^ buf[i];
        buf[i] = c;
        prev = c;
      }
    }
    void deobfuscate(uint8_t* buf, size_t len) {
      uint8_t prev = 0;
      for(size_t i = 0; i < len; i++) {
        uint8_t c = buf[i];
        buf[i] = SBOX[(uint8_t)(DK[prev & 3] + prev)] ^ c;
        prev = c;
      }
    }

    // Build `F1 <type> <len16> <payload>` into g_tx and obfuscate it.
    size_t buildPacket(uint8_t type, const uint8_t* payload, size_t len) {
      if(len + 4 > sizeof(g_tx)) return 0;
      g_tx[0] = 0xf1;
      g_tx[1] = type;
      g_tx[2] = (uint8_t)((len >> 8) & 0xff);
      g_tx[3] = (uint8_t)(len & 0xff);
      if(payload && len) memcpy(g_tx + 4, payload, len);
      obfuscate(g_tx, len + 4);
      return len + 4;
    }

    bool sendPacket(WiFiUDP& udp, const IPAddress& ip, uint16_t port, size_t len) {
      if(len == 0) return false;
      if(!udp.beginPacket(ip, port)) return false;
      udp.write(g_tx, len);
      return udp.endPacket() == 1;
    }

    // DRW data packet carrying an HTTP-style CGI request on `channel`.
    size_t buildCgi(uint8_t channel, uint16_t index, const char* cgi) {
      const size_t cgiLen = strlen(cgi);
      // f1 d0 <len16> | d1 <ch> <idx16> | 01 0a 00 00 <len32le> | GET /<cgi>
      const size_t inner = 4 + 8 + 5 + cgiLen;
      if(inner + 4 > sizeof(g_tx)) return 0;
      uint8_t* p = g_tx;
      *p++ = 0xf1; *p++ = 0xd0;
      *p++ = (uint8_t)((inner >> 8) & 0xff); *p++ = (uint8_t)(inner & 0xff);
      *p++ = 0xd1; *p++ = channel;
      *p++ = (uint8_t)((index >> 8) & 0xff); *p++ = (uint8_t)(index & 0xff);
      *p++ = 0x01; *p++ = 0x0a; *p++ = 0x00; *p++ = 0x00;
      const uint32_t bodyLen = (uint32_t)(cgiLen + 5);
      *p++ = (uint8_t)(bodyLen & 0xff);
      *p++ = (uint8_t)((bodyLen >> 8) & 0xff);
      *p++ = (uint8_t)((bodyLen >> 16) & 0xff);
      *p++ = (uint8_t)((bodyLen >> 24) & 0xff);
      memcpy(p, "GET /", 5); p += 5;
      memcpy(p, cgi, cgiLen); p += cgiLen;
      const size_t total = (size_t)(p - g_tx);
      obfuscate(g_tx, total);
      return total;
    }

    // DrwAck body: d1 <channel> <count16> <index16>.
    size_t buildAck(uint8_t channel, uint16_t index) {
      uint8_t body[6] = { 0xd1, channel, 0x00, 0x01,
                          (uint8_t)((index >> 8) & 0xff), (uint8_t)(index & 0xff) };
      return buildPacket(0xd1, body, sizeof(body));
    }

    // The camera ships with the manufacturer's published default password, which
    // every one of these cameras has until somebody changes it. Pairing replaces
    // it with a per-camera secret (see provisionTerpCam) and stores it here, so
    // this returns whatever that camera actually uses. The default remains the
    // fallback for cameras paired before that existed, and for one factory-reset
    // behind our back — a reset restores the default, and the query string is
    // the plain password rather than the captured hash, which is what survives.
    std::string camAuth() {
      std::string password(fg::settings().getStr(TERP_CAM_PWD_NVS_KEY).c_str());
      if(settingIsEmpty(password)) password = TERP_CAM_DEFAULT_PASSWORD;
      return "name=admin&loginuse=admin&loginpas=" + password + "&user=admin&pwd=" + password + "&";
    }

    // One LanSearch round against `target`, which is either the address the
    // camera last answered on or the broadcast address. Only a camera that
    // acceptable() lets through ends the round; others are ignored.
    bool lanSearch(WiFiUDP& udp, const IPAddress& target, uint32_t window_ms,
                   uint8_t* did, IPAddress& peer_ip, uint16_t& peer_port) {
      sendPacket(udp, target, DISCOVERY_PORT, buildPacket(0x30, nullptr, 0));

      const uint32_t wait_until = millis() + window_ms;
      while((int32_t)(wait_until - millis()) > 0) {
        int sz = udp.parsePacket();
        if(sz > 0 && sz <= (int)sizeof(g_rx)) {
          int len = udp.read(g_rx, sizeof(g_rx));
          if(len >= 24) {
            deobfuscate(g_rx, len);
            if(g_rx[0] == 0xf1 && g_rx[1] == 0x41 && acceptable(g_rx + 4)) {
              memcpy(did, g_rx + 4, 20);
              peer_ip = udp.remoteIP();
              peer_port = udp.remotePort();
              esp_task_wdt_reset();
              return true;
            }
          }
        }
        delay(5);
      }
      esp_task_wdt_reset();
      return false;
    }

    // What a get_status reply says about the camera that sent it.
    enum : uint8_t { REPLY_PENDING, REPLY_OURS, REPLY_FOREIGN, REPLY_REFUSED };

    // Every get_status reply names the camera's `realdeviceid` - the id pairing
    // stored as webcam_did - as `vuid=<id>;` when it refused the password and as
    // `var realdeviceid="<id>";` when it accepted it. So a controller can tell its
    // own camera from a neighbour's without knowing the neighbour's password.
    // `vuid=` is only read off a refused reply: an accepted one also carries
    // `support_vuid=1`, which would otherwise be read as the id "1".
    uint8_t checkReply(const char* text, const std::string& ours, bool& refused) {
      if(strstr(text, "result=-1") != nullptr) refused = true;
      for(const char* key : { "realdeviceid=", "vuid=" }) {
        if(!refused && key[0] == 'v') continue;
        const char* p = strstr(text, key);
        if(p == nullptr) continue;
        p += strlen(key);
        if(*p == '"') p++;
        const size_t n = strcspn(p, "\";");
        if(p[n] == 0) continue;               // the id runs on into the next fragment
        if(n != ours.size() || memcmp(p, ours.data(), n) != 0) return REPLY_FOREIGN;
        return refused ? REPLY_REFUSED : REPLY_OURS;
      }
      return REPLY_PENDING;
    }

    // Handshake until get_status answers, then read the answer until it says
    // which camera this is and whether it took the password. The DevLgn is what
    // authenticates the session: without it the camera acks DRW at the transport
    // level but silently drops every command.
    //
    // Any channel-0 answer used to count as success, `result=-1` included, so a
    // session to the wrong camera looked open and failed later as a timeout.
    // The reply is scanned as text in g_reply.
    uint8_t authenticate(WiFiUDP& udp, const uint8_t* did, const IPAddress& peer_ip, uint16_t peer_port,
                         const std::string& ours) {
      constexpr size_t CARRY = 48;          // longer than `realdeviceid="<id>"`
      char cgi[192];
      bool answered = false;
      bool refused = false;
      size_t kept = 0;
      uint8_t verdict = REPLY_PENDING;
      const uint32_t started = millis();
      while(verdict == REPLY_PENDING && (millis() - started) < AUTH_MS) {
        if(!answered) {
          uint8_t devlgn[36];
          memcpy(devlgn, did, 20);
          static const uint8_t trailer[16] = {
            0x00,0x02,0x12,0x64,0x10,0x02,0x00,0x0a,0,0,0,0,0,0,0,0 };
          memcpy(devlgn + 20, trailer, sizeof(trailer));

          sendPacket(udp, peer_ip, peer_port, buildPacket(0x00, nullptr, 0));
          sendPacket(udp, peer_ip, peer_port, buildPacket(0x05, did, 20));
          sendPacket(udp, peer_ip, peer_port, buildPacket(0x20, devlgn, sizeof(devlgn)));
          sendPacket(udp, peer_ip, peer_port, buildPacket(0x41, did, 20));
          snprintf(cgi, sizeof(cgi), "get_status.cgi?%s", camAuth().c_str());
          sendPacket(udp, peer_ip, peer_port, buildCgi(0, 0, cgi));
        }

        const uint32_t wait_until = millis() + 500;
        while(verdict == REPLY_PENDING && (int32_t)(wait_until - millis()) > 0) {
          int sz = udp.parsePacket();
          if(sz > 0 && sz <= (int)sizeof(g_rx)) {
            int len = udp.read(g_rx, sizeof(g_rx));
            if(len >= 4) {
              deobfuscate(g_rx, len);
              if(g_rx[1] == 0x42 || g_rx[1] == 0x43) {
                // echo the readiness packet back
                memcpy(g_tx, g_rx, len);
                obfuscate(g_tx, len);
                sendPacket(udp, peer_ip, peer_port, len);
              }
              else if(g_rx[1] == 0xd0 && len > 8 && g_rx[5] == 0) {
                answered = true;
                sendPacket(udp, peer_ip, peer_port,
                           buildAck(0, (uint16_t)((g_rx[6] << 8) | g_rx[7])));
                // Append as text: NULs (the reply's binary header) become spaces,
                // and the tail of the previous fragment is kept in front so an
                // id split across two fragments is still found.
                const size_t n = (size_t)len - 8;
                for(size_t i = 0; i < n; i++) g_reply[kept + i] = g_rx[8 + i] ? (char)g_rx[8 + i] : ' ';
                const size_t total = kept + n;
                g_reply[total] = 0;
                verdict = checkReply(g_reply, ours, refused);
                kept = total < CARRY ? total : CARRY;
                memmove(g_reply, g_reply + total - kept, kept);
              }
            }
          }
          delay(5);
        }
        esp_task_wdt_reset();
      }
      if(verdict == REPLY_PENDING && refused) verdict = REPLY_REFUSED;
      return verdict;
    }

    // Set when the last openSession() reached our camera and it refused the
    // password.
    bool g_session_refused = false;

    // Discover the paired camera and authenticate a P2P session on `udp`.
    // Shared by the securing, factory-reset and relay paths, so none of them
    // ever acts on a camera that is not the one paired to this controller.
    // What a single discovery pass concluded. FOUND: the paired camera answered
    // and authenticated. NOT_OURS_PRESENT: our camera is on the network but gave
    // no usable session (refused the password, or never said who it is) - not a
    // reason to search. EXHAUSTED: nobody answered, or only other people's
    // cameras did.
    enum : uint8_t { PASS_FOUND, PASS_NOT_OURS_PRESENT, PASS_EXHAUSTED };

    uint8_t openSessionPass(WiFiUDP& udp, const std::string& ours, IPAddress& peer_ip, uint16_t& peer_port) {
      g_foreign_n = 0;
      uint8_t did[20];

      // Ask the address it answered on last first. That is both the fast path
      // and the only one that works where the access point keeps clients from
      // seeing each other's broadcasts. A stale address costs one short round
      // and the broadcast takes over.
      IPAddress cached_ip;
      bool ask_cached = cached_ip.fromString(cachedCamIp().c_str());
      const IPAddress broadcast(255, 255, 255, 255);
      const uint32_t started = millis();
      for(;;) {
        bool found = false;
        if(ask_cached) {
          found = lanSearch(udp, cached_ip, CACHED_PEER_MS, did, peer_ip, peer_port);
          ask_cached = false;
        }
        while(!found && (millis() - started) < DISCOVER_MS) {
          found = lanSearch(udp, broadcast, 400, did, peer_ip, peer_port);
        }
        if(!found) return PASS_EXHAUSTED;

        const uint8_t verdict = authenticate(udp, did, peer_ip, peer_port, ours);
        if(verdict == REPLY_OURS) {
          // Learn (or correct) the cached P2P id from the camera that actually
          // owns our realdeviceid, so a stale id from a camera swap heals itself.
          rememberCamUid(did);
          rememberCamIp(peer_ip);
          return PASS_FOUND;
        }
        if(verdict != REPLY_FOREIGN) {
          // Our camera, or one that never said who it is: either way it is on the
          // network, so this is no reason to go searching for it.
          g_session_refused = verdict == REPLY_REFUSED;
          return PASS_NOT_OURS_PRESENT;
        }
        // Somebody else's camera: leave it alone and keep looking. Closing the
        // session frees the slot it took on that camera.
        sendPacket(udp, peer_ip, peer_port, buildPacket(0xf0, nullptr, 0));
        Serial.printf("[cam] %s is not the paired camera\n", formatCamUid(did).c_str());
        forgetForeign(did, peer_ip);
        if(g_foreign_n >= MAX_FOREIGN) return PASS_EXHAUSTED;
      }
    }

    // Discover the paired camera and authenticate a P2P session on `udp`.
    // Shared by the securing, factory-reset and relay paths, so none of them
    // ever acts on a camera that is not the one paired to this controller.
    bool openSession(WiFiUDP& udp, IPAddress& peer_ip, uint16_t& peer_port) {
      const std::string ours(fg::settings().getStr("webcam_did").c_str());
      g_want_uid = std::string(fg::settings().getStr("webcam_uid").c_str());
      g_session_refused = false;

      // The stored P2P id is only a hint for which camera to accept off a
      // broadcast; the realdeviceid checked in authenticate() is what actually
      // identifies the camera. So when the hint turns up nothing - it was left
      // behind by a previous camera, or never learned - fall back to a pass that
      // accepts any camera and lets authenticate() find ours by its realdeviceid.
      // That pass re-learns the id (rememberCamUid), so the mismatch is permanent
      // only until the next successful session. Without a realdeviceid to check
      // against there is nothing to fall back to.
      uint8_t pass = openSessionPass(udp, ours, peer_ip, peer_port);
      if(pass == PASS_EXHAUSTED && !ours.empty() && !g_want_uid.empty()) {
        g_want_uid.clear();
        pass = openSessionPass(udp, ours, peer_ip, peer_port);
      }

      if(pass == PASS_FOUND) {
        g_camera_misses = 0;
        return true;
      }
      if(pass == PASS_NOT_OURS_PRESENT) {
        g_camera_misses = 0;
        return false;
      }
      if(g_camera_misses < 255) ++g_camera_misses;
      return false;
    }

  } // namespace

  bool terpCamNeedsSearch() {
    return g_camera_misses >= MISSES_BEFORE_SEARCH && camIsPaired();
  }

  bool terpCamSearch(Fridgecloud* cloud) {
    // A relay task owns the camera and the shared buffers; do not search under it.
    if(g_relay_active) return false;

    // Reset up front: the point of a search is to stop retrying, and a search
    // that finds nothing must not keep re-triggering itself.
    g_camera_misses = 0;

    if(!camIsPaired()) {
      return false;
    }

    // Nothing is buffered here, so this runs regardless of how tight the heap
    // is; it costs one socket and the time it listens.
    const bool wifi_was_asleep = WiFi.getSleep();
    WiFi.setSleep(false);

    WiFiUDP udp;
    if(!udp.begin(0)) {
      WiFi.setSleep(wifi_was_asleep);
      return false;
    }

    // Only a camera whose id is known can be recognised without opening a
    // session. Without one, whatever answers could be a neighbour's, and the
    // next relay's own session finds and checks the camera properly.
    g_want_uid = std::string(fg::settings().getStr("webcam_uid").c_str());
    g_foreign_n = 0;
    bool found = false;
    if(!g_want_uid.empty()) {
      uint8_t did[20];
      IPAddress peer_ip;
      uint16_t peer_port = 0;
      const IPAddress broadcast(255, 255, 255, 255);
      const uint32_t started = millis();
      while(!found && (millis() - started) < SEARCH_MS) {
        found = lanSearch(udp, broadcast, 500, did, peer_ip, peer_port);
      }
      if(found) {
        Serial.printf("[cam] found at %s\n", peer_ip.toString().c_str());
        rememberCamIp(peer_ip);
        reportCamIp(cloud);
      }
      else {
        // An id that nothing answers to may be wrong rather than the camera
        // off. Dropping it lets the next session find the camera by its
        // printed id instead, and store the P2P id it really has.
        fg::settings().erase("webcam_uid");
        fg::settings().commit();
      }
    }

    udp.stop();
    WiFi.setSleep(wifi_was_asleep);

    if(cloud != nullptr) {
      cloud->log(found ? "message-terp-cam-found" : "message-terp-cam-not-found", found ? 0 : 1);
    }
    return found;
  }

  std::string terpCamCanonicalUid(std::string uid) {
    uid.erase(std::remove(uid.begin(), uid.end(), '-'), uid.end());
    if(uid.size() < 10 || uid.size() > 28) return "";
    for(size_t i = 0; i < uid.size(); i++) {
      const unsigned char c = (unsigned char)uid[i];
      const bool ok = i < 4 ? isalpha(c) : i < uid.size() - 5 ? isdigit(c) : isalnum(c);
      if(!ok) return "";
    }
    char out[40];
    snprintf(out, sizeof(out), "%.4s%llu%s", uid.c_str(),
             strtoull(uid.substr(4, uid.size() - 9).c_str(), nullptr, 10), uid.c_str() + uid.size() - 5);
    return std::string(out);
  }

  // Alphanumeric, 12 characters: comfortably inside what the camera accepts, and
  // free of punctuation so it survives a CGI query string unescaped.
  std::string terpCamGeneratePassword() {
    static const char ALPHABET[] = "abcdefghijkmnpqrstuvwxyzACDEFGHJKLMNPQRSTUVWXYZ23456789";
    std::string password;
    for(int i = 0; i < 12; i++) {
      password += ALPHABET[esp_random() % (sizeof(ALPHABET) - 1)];
    }
    return password;
  }

  bool terpCamNeedsSecuring() {
    return camIsPaired() &&
           settingIsEmpty(std::string(fg::settings().getStr(TERP_CAM_PWD_NVS_KEY).c_str()));
  }

  bool terpCamSecure(Fridgecloud* cloud, uint32_t find_ms) {
    if(g_relay_active) return false;   // the relay task owns the camera/buffers
    if(!camIsPaired()) return false;
    // Already done: a stored password means this camera is not on the default.
    if(!settingIsEmpty(std::string(fg::settings().getStr(TERP_CAM_PWD_NVS_KEY).c_str()))) return true;

    const bool wifi_was_asleep = WiFi.getSleep();
    WiFi.setSleep(false);
    WiFiUDP udp;
    if(!udp.begin(0)) {
      WiFi.setSleep(wifi_was_asleep);
      return false;
    }

    IPAddress peer_ip;
    uint16_t peer_port = 0;
    bool secured = false;
    const std::string password = terpCamGeneratePassword();

    // Straight after pairing the camera is still joining the network, so the
    // first attempts find nothing. Keep trying for a while rather than giving up
    // and leaving it on the manufacturer's password.
    // Always at least one attempt, however small the budget: callers that pass
    // none still want the camera secured, they just cannot wait around for it.
    bool have_session = false;
    const uint32_t find_until = millis() + find_ms;
    do {
      have_session = openSession(udp, peer_ip, peer_port);
      if(!have_session && (int32_t)(find_until - millis()) > 0) {
        for(int i = 0; i < 20; i++) { delay(100); esp_task_wdt_reset(); }
      }
    } while(!have_session && (int32_t)(find_until - millis()) > 0);

    if(have_session) {
      char cgi[224];
      snprintf(cgi, sizeof(cgi),
               "set_users.cgi?pwd_change_realtime=1&user1=&user2=&user3=admin&pwd1=&pwd2=&pwd3=%s&%s",
               password.c_str(), camAuth().c_str());
      sendPacket(udp, peer_ip, peer_port, buildCgi(CMD_CHANNEL, 1, cgi));

      // Confirm by USING it rather than by reading the reply: the reply's shape
      // varies between CGIs, and the change can drop the session it arrived on.
      const std::string probe_auth =
        "name=admin&loginuse=admin&loginpas=" + password + "&user=admin&pwd=" + password + "&";
      const uint32_t deadline = millis() + 6000;
      while(!secured && (int32_t)(deadline - millis()) > 0) {
        delay(400);
        esp_task_wdt_reset();
        snprintf(cgi, sizeof(cgi), "get_status.cgi?%s", probe_auth.c_str());
        sendPacket(udp, peer_ip, peer_port, buildCgi(CMD_CHANNEL, 2, cgi));
        const uint32_t wait_until = millis() + 800;
        while((int32_t)(wait_until - millis()) > 0) {
          int sz = udp.parsePacket();
          if(sz > 0 && sz <= (int)sizeof(g_rx)) {
            int len = udp.read(g_rx, sizeof(g_rx));
            if(len >= 8) {
              deobfuscate(g_rx, len);
              if(g_rx[1] == 0xd0 && g_rx[5] == CMD_CHANNEL &&
                 memmem(g_rx + 8, len - 8, "deviceid", 8) != nullptr) {
                secured = true;
                break;
              }
            }
          }
          delay(5);
        }
      }

      // The camera burns its clock into every picture by default. The cloud
      // stores stills without overlays and draws the time on display, so the
      // OSD is switched off once, here, while the session is open anyway.
      // Fire and forget: a camera that misses it only keeps its timestamp.
      snprintf(cgi, sizeof(cgi), "camera_control.cgi?param=10&value=0&%s", secured ? probe_auth.c_str() : camAuth().c_str());
      for(int i = 0; i < 2; i++) {
        sendPacket(udp, peer_ip, peer_port, buildCgi(CMD_CHANNEL, 3, cgi));
        for(int j = 0; j < 4; j++) { delay(100); esp_task_wdt_reset(); }
      }
    }

    if(secured) {
      fg::settings().setStr(TERP_CAM_PWD_NVS_KEY, password.c_str());
      fg::settings().commit();
    }
    if(cloud != nullptr) {
      // The cloud fetches stills itself and so needs these credentials. This is
      // hardware-info, which is stored against the device rather than written
      // into the log the user reads.
      cloud->log(std::string("hardware-info:webcam_pwd=") + (secured ? password : std::string("")), 0);
    }

    udp.stop();
    WiFi.setSleep(wifi_was_asleep);
    return secured;
  }

  bool terpCamFactoryReset(Fridgecloud* cloud) {
    // Take the camera back from a running relay: ask its task to end and wait for
    // it, so the reset owns the shared buffers. The relay notices within one
    // discovery round or connect timeout; one that has still not ended is left
    // alone rather than raced.
    if(g_relay_active) {
      g_relay_stop = true;
      for(int i = 0; i < 100 && g_relay_active; i++) { delay(100); esp_task_wdt_reset(); }
      if(g_relay_active) return false;
    }

    const std::string did_str = fg::settings().getStr("webcam_did");
    if(settingIsEmpty(did_str) || did_str == "none" || cloud == nullptr) {
      return false;
    }

    // This only sends one command, so it costs nothing but the socket.
    const bool wifi_was_asleep = WiFi.getSleep();
    WiFi.setSleep(false);

    WiFiUDP udp;
    if(!udp.begin(0)) {
      WiFi.setSleep(wifi_was_asleep);
      return false;
    }

    IPAddress peer_ip;
    uint16_t peer_port = 0;
    bool ok = false;

    if(openSession(udp, peer_ip, peer_port)) {
      char cgi[192];
      snprintf(cgi, sizeof(cgi), "restore_factory.cgi?%s", camAuth().c_str());

      // The camera reboots into its setup AP as soon as it acts on this, so the
      // reply may never arrive. Send it a few times and treat any channel-0
      // answer as confirmation; the resends are harmless because the command is
      // idempotent and the camera is gone after the first one it acts on.
      const uint32_t started = millis();
      uint16_t index = 1;
      while(!ok && (millis() - started) < RESET_CONFIRM_MS) {
        sendPacket(udp, peer_ip, peer_port, buildCgi(0, index++, cgi));
        const uint32_t wait_until = millis() + 600;
        while((int32_t)(wait_until - millis()) > 0) {
          int sz = udp.parsePacket();
          if(sz > 0 && sz <= (int)sizeof(g_rx)) {
            int len = udp.read(g_rx, sizeof(g_rx));
            if(len >= 8) {
              deobfuscate(g_rx, len);
              if(g_rx[1] == 0xd0 && g_rx[5] == CMD_CHANNEL) { ok = true; break; }
            }
          }
          delay(5);
        }
        esp_task_wdt_reset();
      }
    }

    cloud->log(ok ? "message-cam-reset:ok" : "message-cam-reset:no-response", ok ? 0 : 1);

    udp.stop();
    WiFi.setSleep(wifi_was_asleep);
    return ok;
  }

  namespace {
    // One direction of the relay's cipher: AES-128-CTR under a key the cloud sends
    // with each cam_relay and never uses twice. Every CGI the cloud sends carries
    // the camera's password under nothing but the vendor's fixed table cipher, so
    // unenciphered the relay would put it on the internet as good as readable;
    // this keeps the relay exactly as private as the MQTT link the key came over.
    class RelayCipher {
      mbedtls_aes_context aes;
      uint8_t counter[16] = {};
      uint8_t block[16] = {};
      size_t offset = 0;
    public:
      explicit RelayCipher(const uint8_t* key) {
        mbedtls_aes_init(&aes);
        mbedtls_aes_setkey_enc(&aes, key, 128);
      }
      ~RelayCipher() { mbedtls_aes_free(&aes); }
      void apply(uint8_t* p, size_t n) { mbedtls_aes_crypt_ctr(&aes, n, &offset, counter, block, p, p); }
    };

    struct RelayArgs {
      bool        tls;       // the relay URL, taken apart (parseRelayUrl)
      std::string host;
      uint16_t    port;
      std::string path;
      std::string token;
      std::string uid;       // the paired camera's P2P id, empty until learned
      uint8_t     key[32];   // controller->cloud, then cloud->controller
      bool        stream;    // a stream relay: a TCP connection to target:target_port
      IPAddress   target;
      uint16_t    target_port;
    };

    // A frame goes out whole or the relay ends: after a short write the other end
    // would read payload bytes as a length, and nothing on the stream can
    // resynchronise it.
    bool writeAllTo(Client& out, const uint8_t* p, size_t n) {
      const uint32_t until = millis() + 5000;
      while(n > 0) {
        const size_t w = out.write(p, n);
        if(w > 0) { p += w; n -= w; continue; }
        if(!out.connected() || (int32_t)(until - millis()) <= 0) return false;
        delay(2);
        esp_task_wdt_reset();
      }
      return true;
    }

    // Connect to the relay URL and switch the connection over (`101`). The
    // response head is read a byte at a time, so nothing that follows it is
    // taken from the relay.
    bool openCloudRelay(WiFiClient& plain, WiFiClientSecure& secure, bool tls, const std::string& host, uint16_t port,
                        const std::string& path) {
      WiFiClient& tcp = tls ? secure : plain;
      if(tls) {
        // The relay enciphers everything itself under a key that came over the
        // verified MQTT link, so TLS here only has to get through to the API.
        secure.setInsecure();
        secure.setTimeout(5);
        secure.setHandshakeTimeout(10);
      } else {
        plain.setTimeout(5);
      }
      if(!tcp.connect(host.c_str(), port)) return false;
      if(!tls) plain.setNoDelay(true);

      std::string request = "GET " + path + " HTTP/1.1\r\nHost: " + host;
      if(port != (tls ? 443 : 80)) request += ":" + std::to_string(port);
      request += "\r\nUpgrade: terpcam-relay\r\nConnection: Upgrade\r\n\r\n";
      if(!writeAllTo(tcp, (const uint8_t*)request.data(), request.size())) return false;
      std::string head;
      const uint32_t until = millis() + 10000;
      while(head.size() < 1024 && (head.size() < 4 || head.compare(head.size() - 4, 4, "\r\n\r\n") != 0)) {
        const int c = tcp.available() > 0 ? tcp.read() : -1;
        if(c >= 0) { head += (char)c; continue; }
        if(g_relay_stop || !tcp.connected() || (int32_t)(until - millis()) <= 0) return false;
        delay(2);
        esp_task_wdt_reset();
      }
      return head.compare(0, 5, "HTTP/") == 0 && head.size() >= 12 && head.compare(8, 4, " 101") == 0;
    }

    // A raw-socket bridge between the camera's P2P UDP on the LAN and an enciphered
    // connection to the cloud: an HTTP upgrade on the API, so it goes wherever the
    // API's requests go, reverse proxy included, and needs no port of its own. The
    // cloud runs the whole P2P client (discovery aside), so the controller neither
    // authenticates nor assembles anything — it only shovels datagrams. That is
    // the point: the full-resolution keyframe burst is the cloud's problem to
    // reassemble, where there is RAM and no radio sharing an antenna, and the
    // controller stays a few KB of scratch.
    //
    // Why a raw socket rather than the MQTT tunnel: the tunnel base64s every
    // datagram into a JSON envelope and publishes it as a blocking QoS-0 TLS
    // write, which starves the loop and loses the burst (measured, docs §16.1).
    // A length-framed TCP stream has none of that overhead and is reliable and
    // ordered on the cloud hop, so the only loss left is the camera's own LAN
    // burst, which the cloud repairs by re-asking — exactly as it does for a
    // camera it reaches directly.
    //
    // Runs on its own task, so it never logs: the cloud's log queue belongs to the
    // loop task (see terpCamReportPending).
    bool relay(const RelayArgs& args) {
      const bool wifi_was_asleep = WiFi.getSleep();
      // ESP32 WiFi defaults to modem power-save, which parks the radio between
      // beacons and silently drops inbound UDP - most of a burst (measured).
      WiFi.setSleep(false);

      WiFiUDP udp;
      WiFiClient plain;
      WiFiClientSecure secure;
      WiFiClient& tcp = args.tls ? secure : plain;
      uint8_t* buf = nullptr;
      auto finish = [&](bool ran) {
        free(buf);
        tcp.stop();
        udp.stop();
        WiFi.setSleep(wifi_was_asleep);
        esp_task_wdt_reset();
        return ran;
      };
      if(!udp.begin(0)) return finish(false);

      // Only a camera whose P2P id is known is relayed to: discovery alone cannot
      // tell a neighbour's camera from ours, and whichever answered first would be
      // handed the cloud's login, password included. Where the id is not known
      // yet (never learned, or dropped by a search that found nothing), a session
      // of our own proves which camera is ours - it checks the reply against the
      // paired id, see openSession - and stores the id. It is closed again at
      // once; the cloud opens its own.
      std::string uid = args.uid;
      if(uid.empty()) {
        IPAddress own_ip;
        uint16_t own_port = 0;
        if(g_relay_stop || !openSession(udp, own_ip, own_port)) return finish(false);
        for(int i = 0; i < 3; i++) {
          sendPacket(udp, own_ip, own_port, buildPacket(0xf0, nullptr, 0));
          delay(15);
        }
        uid = std::string(fg::settings().getStr("webcam_uid").c_str());
        if(settingIsEmpty(uid)) return finish(false);
      }

      g_want_uid = uid;
      g_foreign_n = 0;
      uint8_t did[20];
      IPAddress peer_ip;
      uint16_t peer_port = 0;
      IPAddress cached_ip;
      const IPAddress broadcast(255, 255, 255, 255);
      bool found = cached_ip.fromString(cachedCamIp().c_str()) &&
                   lanSearch(udp, cached_ip, CACHED_PEER_MS, did, peer_ip, peer_port);
      const uint32_t discover_start = millis();
      while(!found && !g_relay_stop && (millis() - discover_start) < DISCOVER_MS) {
        found = lanSearch(udp, broadcast, 400, did, peer_ip, peer_port);
      }
      if(!found) {
        // Counted as a miss, so an id or address that no longer answers leads to
        // a search (terpCamNeedsSearch).
        if(!g_relay_stop && g_camera_misses < 255) ++g_camera_misses;
        return finish(false);
      }
      g_camera_misses = 0;
      rememberCamIp(peer_ip);

      if(g_relay_stop) return finish(false);
      if(!openCloudRelay(plain, secure, args.tls, args.host, args.port, args.path)) return finish(false);
      auto writeAll = [&](const uint8_t* p, size_t n) { return writeAllTo(tcp, p, n); };

      // malloc'd for the relay and freed on every exit path, so it costs no
      // resident RAM.
      constexpr size_t RELAY_BUF = 2048;
      buf = (uint8_t*)malloc(RELAY_BUF);
      if(buf == nullptr) return finish(false);

      RelayCipher up(args.key);
      RelayCipher down(args.key + 16);

      // Header the cloud correlates the connection by: the token in the clear (it
      // is what picks the key), a NUL, and the 20-byte P2P id the cloud needs for
      // its own DevLgn, which is the first thing enciphered.
      size_t hn = 2;
      for(char c : args.token) {
        if(hn < 2 + 64) buf[hn++] = (uint8_t)c;
      }
      buf[hn++] = 0;
      memcpy(buf + hn, did, 20);
      up.apply(buf + hn, 20);
      hn += 20;
      buf[0] = (uint8_t)(((hn - 2) >> 8) & 0xff);
      buf[1] = (uint8_t)((hn - 2) & 0xff);
      bool done = !writeAll(buf, hn);

      // Framed both ways: a 2-byte big-endian length, then the datagram, the two
      // enciphered together. The cloud opens a fresh session per still and hangs
      // up once it has it, which is what ends the relay; the cap only ends one the
      // cloud has lost track of, well above its own bound on a still.
      constexpr uint32_t RELAY_MAX_MS  = 2UL * 60UL * 1000UL;
      constexpr uint32_t RELAY_IDLE_MS = 30000;   // no traffic at all -> done
      size_t held = 0;                            // bytes of a partial inbound frame
      const uint32_t started = millis();
      uint32_t last_traffic = millis();
      uint32_t last_wdt = millis();

      while(!done && !g_relay_stop && tcp.connected() && (millis() - started) < RELAY_MAX_MS &&
            (millis() - last_traffic) < RELAY_IDLE_MS) {
        bool io = false;

        // Camera -> cloud. Drain hard: an undrained datagram is a lost one, and the
        // mailbox is only a few deep. The datagram is read in behind room for its
        // length in g_rx (idle here), so each frame is a single write.
        for(int i = 0; i < 64 && !done; i++) {
          if(udp.parsePacket() <= 0) break;
          const int n = udp.read(g_rx + 2, sizeof(g_rx) - 2);
          if(n <= 0) continue;
          g_rx[0] = (uint8_t)((n >> 8) & 0xff);
          g_rx[1] = (uint8_t)(n & 0xff);
          up.apply(g_rx, (size_t)n + 2);
          done = !writeAll(g_rx, (size_t)n + 2);
          io = true;
          last_traffic = millis();
        }

        // Cloud -> camera. Append to the partial frame, then forward every whole one.
        const int avail = tcp.available();
        if(avail > 0 && held < RELAY_BUF) {
          const int n = tcp.read(buf + held, std::min(RELAY_BUF - held, (size_t)avail));
          if(n > 0) {
            down.apply(buf + held, (size_t)n);
            held += (size_t)n;
            io = true;
            last_traffic = millis();
          }
        }
        size_t off = 0;
        while(held - off >= 2) {
          const size_t plen = ((size_t)buf[off] << 8) | buf[off + 1];
          if(plen == 0) { done = true; break; }   // the cloud is done
          // Too long to ever fit behind its length in the buffer: the stream is lost.
          if(plen > RELAY_BUF - 2) { done = true; break; }
          if(held - off - 2 < plen) break;
          udp.beginPacket(peer_ip, peer_port);
          udp.write(buf + off + 2, plen);
          udp.endPacket();
          off += 2 + plen;
        }
        if(off > 0) {
          memmove(buf, buf + off, held - off);
          held -= off;
        }

        if(!io) delay(2);
        if(millis() - last_wdt > 200) { last_wdt = millis(); esp_task_wdt_reset(); }
      }

      // Free the camera's session slot ourselves, here on the LAN, rather than
      // trusting the cloud's `f1 f0` to cross a TCP connection that is closing at the
      // same moment. The camera allows only four sessions and hands out no video on
      // a fifth, so a slot left occupied after every capture is what makes the next
      // one log in and receive nothing. Sending the close directly from the
      // controller frees it every time. Repeat it a few times: it is a single
      // unacked datagram, and the camera is about to stop hearing us.
      for(int i = 0; i < 3; i++) {
        sendPacket(udp, peer_ip, peer_port, buildPacket(0xf0, nullptr, 0));
        delay(15);
      }
      return finish(true);
    }

    // A stream relay: the same enciphered connection to the cloud, carrying a TCP
    // connection to an address on this network - a stream camera's RTSP port -
    // instead of the Terp Cam's datagrams. It is how the cloud reads a stream
    // camera behind this device where the MQTT tunnel could not: that carries
    // 127 bytes a message, a few messages per loop pass and none while somebody
    // is at the display, as QoS-0 publishes that block the loop, and ffmpeg has
    // to pull the whole stream through it until a keyframe comes. Here a task of
    // its own moves the bytes as fast as the two connections take them.
    //
    // Framed both ways like the Terp Cam's relay: a 2-byte big-endian length and
    // the payload, enciphered. The header is the token and a NUL, nothing more.
    // An empty frame from the cloud ends it; so does the camera closing the
    // connection, which the cloud learns from the hang-up.
    bool streamRelay(const RelayArgs& args) {
      const bool wifi_was_asleep = WiFi.getSleep();
      // Power-save parks the radio between beacons, which throttles a stream.
      WiFi.setSleep(false);

      WiFiClient camera;
      WiFiClient plain;
      WiFiClientSecure secure;
      WiFiClient& tcp = args.tls ? secure : plain;
      uint8_t* up_buf = nullptr;
      uint8_t* down_buf = nullptr;
      auto finish = [&](bool ran) {
        free(up_buf);
        free(down_buf);
        camera.stop();
        tcp.stop();
        WiFi.setSleep(wifi_was_asleep);
        esp_task_wdt_reset();
        return ran;
      };

      if(g_relay_stop || !openCloudRelay(plain, secure, args.tls, args.host, args.port, args.path)) return finish(false);

      // One segment of the camera's stream per frame; the cloud's frames are
      // small (RTSP requests, RTCP) and capped at 1 KB by the server.
      constexpr size_t UP_MAX   = 1460;
      constexpr size_t DOWN_BUF = 2048;
      up_buf = (uint8_t*)malloc(UP_MAX + 2);
      down_buf = (uint8_t*)malloc(DOWN_BUF);
      if(up_buf == nullptr || down_buf == nullptr) return finish(false);

      RelayCipher up(args.key);
      RelayCipher down(args.key + 16);

      size_t hn = 2;
      for(char c : args.token) {
        if(hn < 2 + 64) up_buf[hn++] = (uint8_t)c;
      }
      up_buf[hn++] = 0;
      up_buf[0] = (uint8_t)(((hn - 2) >> 8) & 0xff);
      up_buf[1] = (uint8_t)((hn - 2) & 0xff);
      if(!writeAllTo(tcp, up_buf, hn)) return finish(false);

      // A camera that does not answer ends the relay at once: the hang-up tells
      // the cloud sooner than any timeout would.
      if(g_relay_stop || !camera.connect(args.target, args.target_port, 3000)) return finish(false);
      camera.setNoDelay(true);

      constexpr uint32_t RELAY_MAX_MS  = 2UL * 60UL * 1000UL;
      constexpr uint32_t RELAY_IDLE_MS = 30000;
      size_t held = 0;
      bool done = false;
      const uint32_t started = millis();
      uint32_t last_traffic = millis();
      uint32_t last_wdt = millis();

      while(!done && !g_relay_stop && tcp.connected() && (millis() - started) < RELAY_MAX_MS &&
            (millis() - last_traffic) < RELAY_IDLE_MS) {
        bool io = false;

        // Camera -> cloud, a few segments per pass so the other way is not starved.
        for(int i = 0; i < 8 && !done; i++) {
          const int avail = camera.available();
          if(avail <= 0) break;
          const int n = camera.read(up_buf + 2, std::min((size_t)avail, UP_MAX));
          if(n <= 0) break;
          up_buf[0] = (uint8_t)((n >> 8) & 0xff);
          up_buf[1] = (uint8_t)(n & 0xff);
          up.apply(up_buf, (size_t)n + 2);
          done = !writeAllTo(tcp, up_buf, (size_t)n + 2);
          io = true;
          last_traffic = millis();
          if(!done && args.target_port == TERP_CAM_STREAM_PORT) {
            g_relayed_ip = (uint32_t)args.target;
            g_relayed_at = last_traffic;
          }
        }
        // The camera has closed and everything it sent is on its way.
        if(!done && camera.available() <= 0 && !camera.connected()) done = true;

        // Cloud -> camera. Append to the partial frame, then forward every whole one.
        const int avail = tcp.available();
        if(!done && avail > 0 && held < DOWN_BUF) {
          const int n = tcp.read(down_buf + held, std::min(DOWN_BUF - held, (size_t)avail));
          if(n > 0) {
            down.apply(down_buf + held, (size_t)n);
            held += (size_t)n;
            io = true;
            last_traffic = millis();
          }
        }
        size_t off = 0;
        while(!done && held - off >= 2) {
          const size_t plen = ((size_t)down_buf[off] << 8) | down_buf[off + 1];
          if(plen == 0) { done = true; break; }   // the cloud is done
          if(plen > DOWN_BUF - 2) { done = true; break; }   // can never fit: the stream is lost
          if(held - off - 2 < plen) break;
          done = !writeAllTo(camera, down_buf + off + 2, plen);
          off += 2 + plen;
        }
        if(off > 0) {
          memmove(down_buf, down_buf + off, held - off);
          held -= off;
        }

        if(!io) delay(2);
        if(millis() - last_wdt > 200) { last_wdt = millis(); esp_task_wdt_reset(); }
      }
      return finish(true);
    }

    void relayTaskEntry(void* param) {
      RelayArgs* args = (RelayArgs*)param;
      esp_task_wdt_add(nullptr);            // this task feeds the watchdog itself
      if(args->stream) streamRelay(*args);
      else relay(*args);
      esp_task_wdt_delete(nullptr);
      delete args;
      g_relay_task = nullptr;
      g_relay_active = false;
      vTaskDelete(nullptr);
    }

    // http[s]://host[:port][/path]; anything else is not a relay URL.
    bool parseRelayUrl(const std::string& url, RelayArgs& args) {
      size_t at;
      if(url.rfind("https://", 0) == 0) { args.tls = true; args.port = 443; at = 8; }
      else if(url.rfind("http://", 0) == 0) { args.tls = false; args.port = 80; at = 7; }
      else return false;
      const size_t slash = url.find('/', at);
      std::string authority = url.substr(at, slash == std::string::npos ? std::string::npos : slash - at);
      args.path = slash == std::string::npos ? "/" : url.substr(slash);
      const size_t colon = authority.rfind(':');
      if(colon != std::string::npos) {
        args.port = (uint16_t)atoi(authority.c_str() + colon + 1);
        authority.resize(colon);
      }
      args.host = authority;
      return !args.host.empty() && args.port != 0;
    }

    bool parseHex(const std::string& hex, uint8_t* out, size_t n) {
      if(hex.size() != n * 2) return false;
      for(size_t i = 0; i < n; i++) {
        const char pair[3] = { hex[i * 2], hex[i * 2 + 1], 0 };
        if(!isxdigit((unsigned char)pair[0]) || !isxdigit((unsigned char)pair[1])) return false;
        out[i] = (uint8_t)strtoul(pair, nullptr, 16);
      }
      return true;
    }
  }

  // --- A relay the module does not survive ------------------------------
  //
  // Some fridges reset with POWERON a few seconds into every relay: the radio
  // at full rate in both directions, with the compressor, heater and fans on,
  // dips their supply into a boot loop (docs/knowledge/terp-cam.md, "Limits
  // and failure modes"). Nothing in software prevents the dip, but the
  // device can stop asking for it: it marks in NVS that relays have started
  // since this boot, and a reset with that mark still set - not one it asked
  // for - counts. From the third in a row relays pause, 15 min doubling up to
  // 6 h, and the diary says so once per pause; ten relays ended without a
  // reset clear the count.
  //
  // The mark is written once per boot and erased once, not per relay: a relay
  // can come every 30 s, and that many writes into an NVS this full would wear
  // its flash and trigger its page compaction all day. So a reset in the first
  // ten relays after a boot counts, whatever caused it - a grower pulling the
  // plug twice in a row is not three.
  namespace {
    constexpr const char* RELAY_MARK_NVS_KEY   = "rly_run";   // u8 1: relays since boot, not yet ten survived
    constexpr const char* RELAY_RESETS_NVS_KEY = "rly_rst";   // u8: such resets in a row
    constexpr uint8_t  RELAY_RESETS_BEFORE_PAUSE = 3;
    constexpr uint8_t  RELAYS_SURVIVED_TO_CLEAR  = 10;
    constexpr uint32_t RELAY_PAUSE_FIRST_MS = 15UL * 60UL * 1000UL;
    constexpr uint32_t RELAY_PAUSE_MAX_MS   = 6UL * 60UL * 60UL * 1000UL;

    uint8_t  g_relay_resets = 0;
    bool     g_relay_marked = false;      // the mark is in NVS
    bool     g_relay_watched = false;     // a relay started that the loop has not seen end yet
    uint8_t  g_relays_survived = 0;
    uint32_t g_relay_paused_at = 0;
    uint32_t g_relay_pause_ms = 0;        // 0: not paused
    bool     g_relay_pause_untold = false;

    // A reset the device did not ask for: lost power, a dip, a watchdog, a crash.
    bool unaskedReset(esp_reset_reason_t reason) {
      switch(reason) {
        case ESP_RST_POWERON: case ESP_RST_BROWNOUT: case ESP_RST_WDT:
        case ESP_RST_INT_WDT: case ESP_RST_TASK_WDT: case ESP_RST_PANIC:
          return true;
        default:
          return false;
      }
    }

    bool relayPaused() {
      if(g_relay_pause_ms == 0) return false;
      if(millis() - g_relay_paused_at < g_relay_pause_ms) return true;
      g_relay_pause_ms = 0;
      return false;
    }

    // Room for both keys: a write into a full NVS fails, and the guard is not
    // worth an entry the sockets or the WiFi need.
    bool roomForGuard() { return fg::settings().freeEntries() >= 2; }

    // Called by the loop task once a relay's task is running.
    void markRelayStarted() {
      g_relay_watched = true;
      if(g_relay_marked || g_relays_survived >= RELAYS_SURVIVED_TO_CLEAR || !roomForGuard()) return;
      fg::settings().setU8(RELAY_MARK_NVS_KEY, 1);
      fg::settings().commit();
      g_relay_marked = true;
    }

    // Called by the loop task on every pass: counts relays that ended, and
    // clears the mark and the count once enough of them did.
    void watchRelays(Fridgecloud* cloud) {
      if(g_relay_watched && !g_relay_active && g_relay_task == nullptr) {
        g_relay_watched = false;
        if(g_relays_survived < 255) g_relays_survived++;
        if(g_relays_survived >= RELAYS_SURVIVED_TO_CLEAR && (g_relay_marked || g_relay_resets > 0)) {
          fg::settings().erase(RELAY_MARK_NVS_KEY);
          fg::settings().erase(RELAY_RESETS_NVS_KEY);
          fg::settings().commit();
          g_relay_marked = false;
          g_relay_resets = 0;
        }
      }
      if(g_relay_pause_untold && cloud != nullptr) {
        g_relay_pause_untold = false;
        cloud->log("message-terp-cam-relay-paused:" + std::to_string(g_relay_pause_ms / 60000UL), 1);
      }
    }
  }

  void terpCamRelayGuardInit(esp_reset_reason_t reason) {
    // getU8, not has(): has() looks for a string and never finds a u8 key.
    // Both read 0 when the key is not there.
    const bool marked = fg::settings().getU8(RELAY_MARK_NVS_KEY) != 0;
    g_relay_resets = fg::settings().getU8(RELAY_RESETS_NVS_KEY);
    if(!marked) return;
    fg::settings().erase(RELAY_MARK_NVS_KEY);
    if(unaskedReset(reason) && g_relay_resets < 255 && roomForGuard()) {
      g_relay_resets++;
      fg::settings().setU8(RELAY_RESETS_NVS_KEY, g_relay_resets);
    }
    fg::settings().commit();
    Serial.printf("[cam] reset with relays running, %u in a row\n", (unsigned)g_relay_resets);
    if(!unaskedReset(reason) || g_relay_resets < RELAY_RESETS_BEFORE_PAUSE) return;
    const uint8_t doublings = g_relay_resets - RELAY_RESETS_BEFORE_PAUSE;
    g_relay_pause_ms = doublings >= 5 ? RELAY_PAUSE_MAX_MS
                                      : std::min(RELAY_PAUSE_MAX_MS, RELAY_PAUSE_FIRST_MS << doublings);
    g_relay_paused_at = millis();
    g_relay_pause_untold = true;
  }

  bool terpCamStartRelay(const std::string& url, const std::string& token, const std::string& key) {
    if(g_relay_active || g_relay_task != nullptr) return false;   // one relay at a time
    // The camera's P2P id may still be unknown; the relay learns it first then.
    std::string uid(fg::settings().getStr("webcam_uid").c_str());
    if(settingIsEmpty(uid)) uid.clear();
    if(!camIsPaired() || token.empty() || terpCamStreams()) return false;
    if(relayPaused()) return false;

    RelayArgs* args = new RelayArgs{ false, {}, 0, {}, token, uid, {}, false, IPAddress(), 0 };
    if(!parseRelayUrl(url, *args) || !parseHex(key, args->key, sizeof(args->key))) {   // never bridge in the clear
      delete args;
      return false;
    }
    g_relay_stop = false;
    g_relay_active = true;   // before the task runs, so the other paths see it at once
    // 8 KB stack: the body keeps its datagram scratch in a file-static buffer and
    // one 2 KB heap allocation, so the stack itself only carries the socket
    // objects, the cipher state and small locals. A TLS handshake runs on this
    // stack too and needs about another 4 KB.
    const uint32_t stack = args->tls ? 12288 : 8192;
    if(xTaskCreate(relayTaskEntry, "terpcamrelay", stack, args, 1, &g_relay_task) != pdPASS) {
      delete args;
      g_relay_active = false;
      g_relay_task = nullptr;
      return false;
    }
    markRelayStarted();
    return true;
  }

  bool startStreamRelay(const std::string& url, const std::string& token, const std::string& key,
                        const std::string& host, uint16_t port) {
    if(g_relay_active || g_relay_task != nullptr) return false;   // one relay at a time, of either kind
    if(token.empty() || port == 0) return false;
    if(relayPaused()) return false;

    RelayArgs* args = new RelayArgs{ false, {}, 0, {}, token, {}, {}, true, IPAddress(), port };
    // Only an address on this network: the device carries nothing to a name it
    // would have to resolve, and the cloud reaches the internet without it.
    if(!args->target.fromString(host.c_str()) || !parseRelayUrl(url, *args) ||
       !parseHex(key, args->key, sizeof(args->key))) {   // never bridge in the clear
      delete args;
      return false;
    }
    g_relay_stop = false;
    g_relay_active = true;
    // Two WiFiClients and a TLS handshake on the stack, as the Terp Cam's relay;
    // the buffers are on the heap and freed on every exit.
    const uint32_t stack = args->tls ? 12288 : 8192;
    if(xTaskCreate(relayTaskEntry, "streamrelay", stack, args, 1, &g_relay_task) != pdPASS) {
      delete args;
      g_relay_active = false;
      g_relay_task = nullptr;
      return false;
    }
    markRelayStarted();
    return true;
  }

  void terpCamReportPending(Fridgecloud* cloud) {
    watchRelays(cloud);
    if(!g_relay_active) reportCamIp(cloud);
  }

  // --- The camera's own RTSP stream ------------------------------------
  //
  // A camera switched at pairing to serve its stream is never spoken to over
  // P2P: the cloud opens the stream itself, through this device's tunnel, and
  // all the device does is keep knowing where the camera is on the LAN. DHCP
  // moves it, and the stream gives no clue whose camera it is, so its address
  // is found again by sweeping the subnet for the stream port and telling the
  // paired camera from any other by its MAC.

  namespace {
    constexpr uint32_t STREAM_CHECK_MS         = 5UL * 60UL * 1000UL;  // how often its address is checked
    // Before its address is given up for a sweep it is asked this often, this
    // long and this far apart. A lost packet is only sent again after seconds,
    // so on a Wi-Fi that drops some a single short probe misses a camera that
    // is there - and so does the sweep after it, which gives a host less still.
    constexpr uint8_t  STREAM_CHECK_PROBES     = 3;
    constexpr uint32_t STREAM_CHECK_CONNECT_MS = 1000;
    constexpr uint32_t STREAM_PROBE_GAP_MS     = 3000;
    // Checks in a row that have to find nothing, sweep and all, before the
    // grower is told: about ten minutes.
    constexpr uint8_t  STREAM_MISSES_BEFORE_LOST = 3;
    constexpr uint32_t STREAM_SWEEP_CONNECT_MS = 150;   // a host on the LAN answers well within this
    constexpr uint32_t STREAM_READ_MS          = 1500;
    constexpr uint8_t  STREAM_HOSTS_PER_TICK   = 3;

    struct StreamSweep {
      uint8_t   prefix[3] = {};
      uint8_t   self = 0;
      uint16_t  next = 0;       // the next host to probe; 0 while no sweep runs
      uint8_t   answered = 0;   // streams seen in this sweep, whoever's
      IPAddress only;           // the last of them
      uint8_t   gateway = 0;    // the router's host, when it is on this /24
      std::string gateway_mac;  // and its MAC: a router doing proxy ARP answers for every host
      uint8_t   peers = 0;      // other devices that answered on the LAN, the router aside
    };
    StreamSweep g_sweep;
    uint32_t g_stream_checked_at = 0;
    bool g_stream_checked = false;
    uint8_t g_stream_probes = 0;  // probes of its address that failed in the running check
    uint32_t g_stream_probed_at = 0;
    uint8_t g_stream_misses = 0;  // checks in a row that did not find it
    bool g_stream_lost = false;   // told the cloud it is not found, until it is again

    // Whether the device can reach anything on its LAN. A guest Wi-Fi or an
    // access point with client isolation lets every device talk to the router
    // and nothing else, so the camera never answers, however long it is looked
    // for. Unknown until a sweep has covered the whole /24 or something answered.
    enum : int8_t { LAN_UNKNOWN = -1, LAN_OPEN = 0, LAN_ISOLATED = 1 };
    int8_t g_lan = LAN_UNKNOWN;
    int8_t g_lan_reported = LAN_UNKNOWN;

    // Told once per boot and on every change, as `lan_isolated`.
    void reportLan(Fridgecloud* cloud) {
      if(cloud == nullptr || g_lan == LAN_UNKNOWN || g_lan == g_lan_reported) return;
      g_lan_reported = g_lan;
      cloud->log(std::string("hardware-info:lan_isolated=") + (g_lan == LAN_ISOLATED ? "on" : "off"), 0);
    }

    std::string storedMac() {
      return std::string(fg::settings().getStr(TERP_CAM_MAC_NVS_KEY).c_str());
    }

    // lwIP's ARP table belongs to its own thread, so it is read there.
    struct ArpLookup {
      struct tcpip_api_call_data call;
      ip4_addr_t ip;
      uint8_t mac[6];
      bool found;
    };

    err_t arpLookup(struct tcpip_api_call_data* data) {
      ArpLookup* query = (ArpLookup*)data;
      for(size_t i = 0; i < ARP_TABLE_SIZE; i++) {
        ip4_addr_t* ip;
        struct netif* netif;
        struct eth_addr* eth;
        if(etharp_get_entry(i, &ip, &netif, &eth) && ip4_addr_cmp(ip, &query->ip)) {
          memcpy(query->mac, eth->addr, 6);
          query->found = true;
          break;
        }
      }
      return ERR_OK;
    }

    bool isOurStream(const IPAddress& ip, uint32_t connect_ms) {
      if(!terpCamStreamAnswers(ip, connect_ms)) return false;
      const std::string mac = storedMac();
      return mac.empty() || terpCamMacOf(ip) == mac;
    }

    // A relay that carried the camera's stream since the last check has shown
    // that it is there; the camera need not be asked again.
    bool relayedLately(const IPAddress& ip) {
      if(g_relayed_ip == 0 || g_relayed_ip != (uint32_t)ip || (millis() - g_relayed_at) >= STREAM_CHECK_MS) return false;
      const std::string mac = storedMac();
      return mac.empty() || terpCamMacOf(ip) == mac;
    }

    // Whether the camera was ever reached on the network being swept: its
    // address is only stored once it answered there. That all but rules isolation out.
    bool reachedOnThisNetwork() {
      IPAddress cached;
      if(!cached.fromString(cachedCamIp().c_str())) return false;
      for(int i = 0; i < 3; i++) {
        if(cached[i] != g_sweep.prefix[i]) return false;
      }
      return true;
    }

    void adoptStream(const IPAddress& ip) {
      rememberCamIp(ip);
      if(storedMac().empty()) {
        const std::string mac = terpCamMacOf(ip);
        if(!mac.empty()) {
          fg::settings().setStr(TERP_CAM_MAC_NVS_KEY, mac.c_str());
          fg::settings().commit();
        }
      }
    }

    bool sweepStart() {
      g_sweep.next = 0;
      if(!WiFi.isConnected()) return false;
      const IPAddress local = WiFi.localIP();
      if(local[0] == 0) return false;
      for(int i = 0; i < 3; i++) g_sweep.prefix[i] = local[i];
      g_sweep.self = local[3];
      g_sweep.answered = 0;
      g_sweep.peers = 0;
      const IPAddress gateway = WiFi.gatewayIP();
      const bool same_net = gateway[0] == local[0] && gateway[1] == local[1] && gateway[2] == local[2];
      g_sweep.gateway = same_net ? gateway[3] : 0;
      g_sweep.gateway_mac = same_net ? terpCamMacOf(gateway) : std::string();
      g_sweep.next = 1;
      return true;
    }

    enum : uint8_t { SWEEP_RUNNING, SWEEP_FOUND, SWEEP_EXHAUSTED };

    // Probes up to `hosts` more addresses. Without a stored MAC a camera is only
    // taken when it was the one stream on the whole network: a guess between two
    // would hand the cloud a neighbour's tent.
    uint8_t sweepStep(uint16_t hosts) {
      const std::string mac = storedMac();
      for(uint16_t n = 0; n < hosts && g_sweep.next != 0; n++) {
        const uint8_t host = (uint8_t)g_sweep.next;
        g_sweep.next = host >= 254 ? 0 : host + 1;
        if(host == g_sweep.self) continue;
        const IPAddress ip(g_sweep.prefix[0], g_sweep.prefix[1], g_sweep.prefix[2], host);
        esp_task_wdt_reset();
        const bool streams = terpCamStreamAnswers(ip, STREAM_SWEEP_CONNECT_MS);
        // The probe made lwIP ask for the host's MAC; an answer means a device
        // is there and reachable, whatever it serves. Not the router, and not a
        // host the router answers for: through a guest Wi-Fi nothing else does.
        const std::string seen = terpCamMacOf(ip);
        if(host != g_sweep.gateway && !seen.empty() && seen != g_sweep.gateway_mac) {
          if(g_sweep.peers < 255) g_sweep.peers++;
          g_lan = LAN_OPEN;
        }
        if(!streams) continue;
        Serial.printf("[cam] stream at %s (%s)\n", ip.toString().c_str(), seen.c_str());
        g_sweep.answered++;
        g_sweep.only = ip;
        if(!mac.empty() && seen == mac) {
          g_sweep.next = 0;
          adoptStream(ip);
          return SWEEP_FOUND;
        }
      }
      if(g_sweep.next != 0) return SWEEP_RUNNING;
      // The whole /24 is covered: nothing but the router answered, or something did.
      if(g_sweep.peers > 0) g_lan = LAN_OPEN;
      else if(!reachedOnThisNetwork()) {
        Serial.println("[cam] no other device answered on this network - guest Wi-Fi or client isolation?");
        g_lan = LAN_ISOLATED;
      }
      if(mac.empty() && g_sweep.answered == 1) {
        adoptStream(g_sweep.only);
        return SWEEP_FOUND;
      }
      return SWEEP_EXHAUSTED;
    }

    // Says so once when it is lost, after `misses` checks in a row without it,
    // and once when it is back, not on every check. A camera that answers is
    // proof enough that the LAN is open.
    void reportStreamSearch(Fridgecloud* cloud, bool found, uint8_t misses = STREAM_MISSES_BEFORE_LOST) {
      if(found) {
        g_lan = LAN_OPEN;
        g_stream_misses = 0;
      }
      else if(g_stream_misses < 255) ++g_stream_misses;
      reportCamIp(cloud);
      reportLan(cloud);
      if(cloud == nullptr || found != g_stream_lost) return;
      if(!found && g_stream_misses < misses) return;
      g_stream_lost = !found;
      cloud->log(found ? "message-terp-cam-found"
                       : g_lan == LAN_ISOLATED ? "message-terp-cam-not-found:isolated" : "message-terp-cam-not-found",
                 found ? 0 : 1);
    }
  }

  bool terpCamStreams() {
    return camIsPaired() && std::string(fg::settings().getStr(TERP_CAM_STREAM_NVS_KEY).c_str()) == "1";
  }

  bool terpCamStreamAnswers(const IPAddress& ip, uint32_t connect_ms) {
    fg::busyui::Blocking blocking;
    WiFiClient client;
    if(!client.connect(ip, TERP_CAM_STREAM_PORT, (int32_t)connect_ms)) return false;
    client.printf("OPTIONS rtsp://%s:%u%s RTSP/1.0\r\nCSeq: 1\r\n\r\n",
                  ip.toString().c_str(), (unsigned)TERP_CAM_STREAM_PORT, TERP_CAM_STREAM_PATH);
    char head[13];
    size_t n = 0;
    const uint32_t until = millis() + STREAM_READ_MS;
    while(n < sizeof(head) - 1 && (int32_t)(until - millis()) > 0) {
      const int c = client.available() > 0 ? client.read() : -1;
      if(c >= 0) { head[n++] = (char)c; continue; }
      if(!client.connected()) break;
      delay(5);
    }
    head[n] = 0;
    client.stop();
    return strcmp(head, "RTSP/1.0 200") == 0;
  }

  std::string terpCamMacOf(const IPAddress& ip) {
    ArpLookup query = {};
    ip4_addr_set_u32(&query.ip, (uint32_t)ip);
    if(tcpip_api_call(arpLookup, &query.call) != ERR_OK || !query.found) return "";
    char out[13];
    snprintf(out, sizeof(out), "%02X%02X%02X%02X%02X%02X",
             query.mac[0], query.mac[1], query.mac[2], query.mac[3], query.mac[4], query.mac[5]);
    return std::string(out);
  }

  bool terpCamFindStream(Fridgecloud* cloud, uint32_t budget_ms) {
    if(!terpCamStreams()) return false;
    IPAddress cached;
    const bool have_cached = cached.fromString(cachedCamIp().c_str());
    const uint32_t until = millis() + budget_ms;
    bool found = false;
    do {
      found = have_cached && isOurStream(cached, 500);
      if(!found && sweepStart()) {
        uint8_t step;
        while((step = sweepStep(8)) == SWEEP_RUNNING && (int32_t)(until - millis()) > 0) {}
        g_sweep.next = 0;
        found = step == SWEEP_FOUND;
      }
      // A camera that was just handed the Wi-Fi takes a while to join it.
      for(int i = 0; !found && i < 20 && (int32_t)(until - millis()) > 0; i++) { delay(100); esp_task_wdt_reset(); }
    } while(!found && (int32_t)(until - millis()) > 0);
    g_stream_checked = true;
    g_stream_checked_at = millis();
    g_stream_probes = 0;
    // It was looked for until the time ran out, with somebody waiting for it.
    reportStreamSearch(cloud, found, 1);
    return found;
  }

  bool terpCamLanIsolated() {
    return g_lan == LAN_ISOLATED;
  }

  bool terpCamTickStream(Fridgecloud* cloud) {
    // Called on every loop pass, so between checks it costs a comparison, not NVS reads.
    const bool sweeping = g_sweep.next != 0;
    const bool probing = g_stream_probes > 0;
    if(!sweeping && !probing && g_stream_checked && (millis() - g_stream_checked_at) < STREAM_CHECK_MS) return false;
    if(!sweeping && probing && (millis() - g_stream_probed_at) < STREAM_PROBE_GAP_MS) return false;
    // A relay takes the radio and the camera; what is missed meanwhile says nothing.
    if(g_relay_active) return false;
    if(!terpCamStreams()) {
      g_sweep.next = 0;
      g_stream_probes = 0;
      g_stream_misses = 0;
      g_stream_checked = true;
      g_stream_checked_at = millis();
      return false;
    }
    if(sweeping) {
      const uint8_t step = sweepStep(STREAM_HOSTS_PER_TICK);
      if(step == SWEEP_RUNNING) return true;
      reportStreamSearch(cloud, step == SWEEP_FOUND);
      return false;
    }

    if(!probing) {
      g_stream_checked = true;
      g_stream_checked_at = millis();
    }
    IPAddress cached;
    if(cached.fromString(cachedCamIp().c_str())) {
      if(relayedLately(cached) || isOurStream(cached, STREAM_CHECK_CONNECT_MS)) {
        g_stream_probes = 0;
        reportStreamSearch(cloud, true);
        return false;
      }
      if(++g_stream_probes < STREAM_CHECK_PROBES) {
        g_stream_probed_at = millis();
        return false;
      }
    }
    g_stream_probes = 0;
    if(!sweepStart()) return false;
    Serial.println("[cam] looking for the camera's stream on the network");
    return true;
  }

}
