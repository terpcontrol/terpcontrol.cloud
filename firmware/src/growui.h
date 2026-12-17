#pragma once

#include "fghmi.h"

// The grow screens: the overview card, the open tasks and the quick entries.
// They exist once the cloud has pushed a grow since boot (grow::available());
// a device that never gets one shows none of them, so on an older server or
// without the cloud the menu is exactly the one without grows.
namespace fg {

  /** "Tag 29 · Blüte", the title Home carries while a grow stands in the
   *  place; false (and buf untouched) without one. */
  bool growTitle(char* buf, size_t size);

  /** "Tag 29", or "keiner" without a grow: the value of a menu row. */
  void growRowValue(char* buf, size_t size);

  /** "2 offen", or "Nichts offen". */
  void tasksRowValue(char* buf, size_t size);

  void showGrowMenu(UserInterface* ui);
  void showGrowCard(UserInterface* ui);
  void showTasks(UserInterface* ui);
  void showEntries(UserInterface* ui);

}
