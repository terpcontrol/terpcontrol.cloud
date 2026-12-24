import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Language, WORDS, languageOf, looseFigure, readingWords, spanWords } from '@common/v1/words';

/**
 * A push says "Kompressor" because the card it leads to does. The server has no
 * catalogue at run time, so its own few words are held here to the app's.
 */
const catalogue = (language: Language) =>
  JSON.parse(readFileSync(resolve(process.cwd(), '../webapp/public/assets/i18n', `${language}.json`), 'utf8').replace(/\u00ad/g, ''));

describe.each<Language>(['de', 'en', 'es'])('the words the server writes in %s', language => {
  it('are the app`s', () => {
    const { home, alarms, devices, units } = catalogue(language);

    expect(WORDS[language].metric).toEqual(home.metric);
    expect(WORDS[language].output).toEqual(alarms.output);
    expect(WORDS[language].rule).toEqual({ ...alarms.presetRule, offline: alarms.offlineRule });
    expect(WORDS[language].device).toEqual(devices.type);
    expect(WORDS[language].units).toMatchObject(units);
  });
});

describe('a figure in a message', () => {
  it('has the decimals its sensor is good for, the reader`s decimal mark and its unit', () => {
    expect(readingWords(24.96, 'temperature', 'de')).toBe('25,0 °C');
    expect(readingWords(-0.04, 'temperature', 'en')).toBe('0.0 °C');
    expect(readingWords(31, 'temperature', 'de', false)).toBe('31 °C');
    expect(readingWords(1612.4, 'co2', 'de')).toBe('1612 ppm');
    expect(looseFigure(0.5, 3, 'de')).toBe('0,5');
  });

  it('writes a span in two units at the most', () => {
    expect(spanWords(6060, 'de')).toBe('1 Std 41 Min');
    expect(spanWords(6060)).toBe('1 h 41 min');
    expect(spanWords(100_800, 'de')).toBe('1 T 4 Std');
  });

  it('reads any German or Spanish locale as that and everything else as English', () => {
    expect(['de', 'de-AT', 'es', 'es-MX', 'en', 'fr', '', null].map(languageOf)).toEqual(['de', 'de', 'es', 'es', 'en', 'en', 'en', 'en']);
  });
});
