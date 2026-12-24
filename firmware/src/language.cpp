#include "language.h"
#include "settings.h"

namespace fg {

  static constexpr const char* LANGUAGE_NVS_KEY = "ui_lang";

  static const std::vector<std::string> LANGUAGE_OPTIONS{"English", "Deutsch", "Espa" L_nn "ol"};

  // The options stand in the order of Lang, and what is stored is its number;
  // one this build does not know reads as English.
  static Lang languageAt(uint32_t index) {
    return index < (uint32_t)Lang::COUNT ? (Lang)index : Lang::EN;
  }

  void languageLoad() {
    setLanguage(languageAt(settings().getU8(LANGUAGE_NVS_KEY)));
  }

  bool languageIsSet() {
    return settings().has(LANGUAGE_NVS_KEY);
  }

  // Whether a choice differs from the language in force: one picked
  // unchanged writes nothing and rebuilds no menu, as a button that presses
  // itself would otherwise do it again and again.
  static bool languageChanged(uint32_t selected) {
    return !languageIsSet() || languageAt(selected) != language();
  }

  static void saveLanguage(uint32_t selected) {
    Lang lang = languageAt(selected);
    setLanguage(lang);
    // A write to a full settings partition aborts inside the NVS driver;
    // the choice then only lasts until the next reboot.
    if(settings().freeEntries() >= 2) {
      settings().setU8(LANGUAGE_NVS_KEY, (uint8_t)lang);
      settings().commit();
    }
  }

  void showLanguagePrompt(UserInterface* ui) {
    auto picker = ui->push<SelectInput>("Lang./Sprache/Idioma", 0, LANGUAGE_OPTIONS, [ui](uint32_t selected) {
      saveLanguage(selected);
      ui->pop();
    });
    // Asked before any language is chosen: nothing to tick yet.
    picker->markCurrent(false);
    picker->require();
  }

  const char* languageName() {
    return LANGUAGE_OPTIONS[(size_t)language()].c_str();
  }

  void showLanguageEditor(UserInterface* ui, std::function<void()> done) {
    ui->push<SelectInput>(tr(Text::LANGUAGE), (uint32_t)language(), LANGUAGE_OPTIONS, [ui, done](uint32_t selected) {
      if(!languageChanged(selected)) {
        ui->pop();
        return;
      }
      saveLanguage(selected);
      ui->pop();
      done();
    });
  }

  void showSettingsUi(UserInterface* ui, std::function<void()> reopenMainMenu) {
    auto menu = ui->push<SelectMenu>(tr(Text::SETTINGS));
    menu->addBack(ui);

    menu->addOption(tr(Text::LANGUAGE), [ui, reopenMainMenu](){
      ui->push<SelectInput>(tr(Text::LANGUAGE), (uint32_t)language(), LANGUAGE_OPTIONS, [ui, reopenMainMenu](uint32_t selected) {
        if(!languageChanged(selected)) {
          ui->pop();
          return;
        }
        saveLanguage(selected);
        ui->pop();
        ui->pop();
        ui->pop();
        reopenMainMenu();
      });
    });
  }

}
