import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import i18next from 'i18next';
import { DateTime, Settings } from 'luxon';
import { initReactI18next } from 'react-i18next';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LANGUAGES, setLanguage } from '@/i18n/i18n';
import { dayTitle } from '@/screens/grow/diary/days';
import { DAY, followDateLanguage } from '@/ui/zone';

/**
 * The dates follow the language the app is in, not the one the browser
 * speaks. A German grower on an English phone chose German on the Appearance
 * page and is owed German month names on every screen; Luxon would otherwise
 * format with the browser's locale, and the catalogue alone cannot fix that.
 */

const wasDefault = Settings.defaultLocale;

beforeAll(async () => {
  // The bundles are already here, so the switch fetches nothing.
  await i18next.use(initReactI18next).init({
    lng: 'en',
    resources: { en: { translation: {} }, de: { translation: {} }, es: { translation: {} } },
    nsSeparator: false,
    interpolation: { escapeValue: false },
  });
});

afterAll(() => {
  Settings.defaultLocale = wasDefault;
});

describe('the dates follow the language', () => {
  it('formats a date in German once the app is switched to German, and in English once it is switched back', async () => {
    const day = '2026-10-22';

    // Whether the abbreviation carries a full stop is the ICU build's decision,
    // and Node's differs from the browser's; that the month is German is not.
    await setLanguage('de');
    expect(DateTime.fromISO(day).toFormat('d LLL yyyy')).toMatch(/^22 Okt\.? 2026$/);
    expect(DateTime.fromISO(day).toLocaleString(DateTime.DATE_MED)).toMatch(/^22\. Okt\.? 2026$/);
    expect(document.documentElement.lang).toBe('de');

    await setLanguage('en');
    expect(DateTime.fromISO(day).toFormat('d LLL yyyy')).toBe('22 Oct 2026');
    expect(document.documentElement.lang).toBe('en');
  });

  it('writes a Spanish date with its month and without a dot after the day', async () => {
    await setLanguage('es');
    followDateLanguage('es');
    expect(DateTime.fromISO('2026-10-22').toFormat(DAY)).toMatch(/^22 oct\.? 2026$/);
    // The weekday opens the title of a day in the diary.
    expect(dayTitle(i18next.t, { date: '2026-10-20', dayNumber: 33 }, '2026-10-22')).toMatch(/^Martes · /);
    await setLanguage('en');
    followDateLanguage('en');
  });
});

/**
 * i18next falls back to English for a key a catalogue lacks, so a text added in two of the languages reads as a line
 * of English in the third and nothing else tells.
 */
describe('the catalogues', () => {
  const flat = (tree: Record<string, unknown>, at = ''): [string, string][] =>
    Object.entries(tree).flatMap(([key, value]) =>
      typeof value === 'string' ? [[at + key, value] as [string, string]] : flat(value as Record<string, unknown>, `${at}${key}.`),
    );
  const catalogues = Object.fromEntries(
    LANGUAGES.map(language => [
      language,
      new Map(flat(JSON.parse(readFileSync(resolve(__dirname, `../public/assets/i18n/${language}.json`), 'utf8')) as Record<string, unknown>)),
    ]),
  );
  /** Plural and address forms (`_one`, `_you`) are each language's own; what they belong to is not. */
  const base = (key: string) => key.replace(/(_you)?(_(one|other))?$/, '');
  const placeholders = (text: string) => [...new Set(text.match(/\{\{[^}]+\}\}/g) ?? [])].sort();

  it('say the same things in every language', () => {
    const [first, ...others] = LANGUAGES.map(language => [...new Set([...catalogues[language].keys()].map(base))].sort());
    for (const other of others) expect(other).toEqual(first);
  });

  it('fill Spanish with the figures and names the other two are filled with', () => {
    const odd = [...catalogues.es].filter(([key, text]) => {
      const known = [catalogues.en.get(key), catalogues.de.get(key)].filter(value => value !== undefined);
      return !known.some(value => placeholders(value).join() === placeholders(text).join());
    });
    expect(odd).toEqual([]);
  });
});

/**
 * One state is said one way (app-wording): the pill and the plan's toasts said "Regelung ein" beside the toasts of a
 * target and the switch saying "Regelung an".
 */
describe('one word for one state', () => {
  const values = (tree: unknown): string[] =>
    typeof tree === 'string' ? [tree] : tree && typeof tree === 'object' ? Object.values(tree).flatMap(values) : [];
  const german = values(JSON.parse(readFileSync(resolve(__dirname, '../public/assets/i18n/de.json'), 'utf8')));

  it('says regulation on as "Regelung an" wherever the state is named', () => {
    expect(german.filter(text => /Regelung ein\b/.test(text))).toEqual([]);
    expect(german.filter(text => /Regelung an\b/.test(text)).length).toBeGreaterThanOrEqual(5);
  });
});
