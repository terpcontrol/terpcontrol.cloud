#pragma once

#include <stdint.h>

// The display font is code page 437 (cp437(true) in UserInterface::init), so
// German and Spanish letters are its bytes, not UTF-8. They are separate literals because
// a hex escape swallows every hex digit after it: "zur" L_ue "ck", not "zur\x81ck".
#define L_ae "\x84"
#define L_oe "\x94"
#define L_ue "\x81"
#define L_AE "\x8E"
#define L_OE "\x99"
#define L_UE "\x9A"
#define L_ss "\xE1"
// Spanish; of the accented capitals the code page has only these two.
#define L_aa "\xA0"
#define L_ee "\x82"
#define L_ii "\xA1"
#define L_oo "\xA2"
#define L_uu "\xA3"
#define L_nn "\xA4"
#define L_NN "\xA5"
#define L_EE "\x90"
#define L_iq "\xA8"   // opening question mark
#define L_ix "\xAD"   // opening exclamation mark
#define L_deg "\xF8"   // degree sign
#define L_dot "\xFA"   // middle dot, the separator between two values
#define L_dash "\xC4"  // a horizontal line, drawn where a dash goes ("06" L_dash "24")
#define L_check "\xFB" // a tick, the option in force in a list

namespace fg {

  enum class Lang : uint8_t { EN = 0, DE = 1, ES = 2, COUNT };

  enum class Text : uint16_t {
#define TEXT(key, ...) key,
#include "texts.def"
#undef TEXT
  };

  Lang language();
  void setLanguage(Lang lang);

  const char* tr(Text text);

}
