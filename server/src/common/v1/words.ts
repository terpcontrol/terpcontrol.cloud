import type { Metric, OutputMetric } from '@fg2/shared-types/v1';
import { DRAWN_DECIMALS, METRIC_UNIT, RuleTitleKey, outputWord } from '@fg2/shared-types/v1-schemas';
import { StoredUser } from '@database/schemas/v1/users.schema';
import { localOf } from './local-time';

/**
 * The words the server itself writes to a person in: a push, a mail, a chat
 * message leaves the app, and is read where no catalogue is. Each is the word
 * the app has for the same thing (`webapp/public/assets/i18n/*.json`), which
 * `server-words.spec.ts` holds it to.
 */

export type Language = 'de' | 'en' | 'es';

/** The language of an account, as the app reads it; whoever has said none, or one the app has not, reads English. */
export const languageOf = (locale: string | null | undefined): Language => (locale?.startsWith('de') ? 'de' : locale?.startsWith('es') ? 'es' : 'en');

/** Who a message is written for: their language, and the clock its times are read on. */
export interface Reader {
  language: Language;
  zone: string | null;
}

export const readerOf = (user: { preferences?: Partial<Pick<StoredUser['preferences'], 'locale' | 'timezone'>> } | null): Reader => ({
  language: languageOf(user?.preferences?.locale),
  zone: user?.preferences?.timezone || null,
});

interface Words {
  metric: Record<Exclude<Metric, 'offline'>, string>;
  output: Record<OutputMetric | 'compressor', string>;
  rule: Record<RuleTitleKey, string>;
  device: Record<string, string>;
  /** A device of a type this build has no word for, or one that is gone. */
  anyDevice: string;
  camera: string;
  units: Record<'s' | 'min' | 'h' | 'd', string>;
}

export const WORDS: Readonly<Record<Language, Words>> = {
  de: {
    metric: {
      temperature: 'Temperatur',
      humidity: 'Luftfeuchte',
      co2: 'CO₂',
      vpd: 'VPD',
      leafTemperature: 'Blatttemperatur',
      lux: 'Lux',
      ppfd: 'PPFD',
    },
    output: {
      heater: 'Heizung',
      dehumidifier: 'Entfeuchter',
      co2: 'CO₂-Ventil',
      light: 'Licht',
      fan: 'Lüfter',
      relais: 'Relais',
      fanInternal: 'Innenlüfter',
      fanExternal: 'Klemmlüfter',
      fanBackwall: 'Rückwandlüfter',
      compressor: 'Kompressor',
    },
    rule: {
      tooHot: 'Zu warm',
      tooCold: 'Zu kalt',
      tooHumid: 'Zu feucht',
      co2High: 'CO₂ zu hoch',
      tooDry: 'Zu trocken',
      co2Empty: 'CO₂-Flasche leer',
      running: 'Kühlschrank läuft ununterbrochen',
      offline: 'Gerät offline',
    },
    device: {
      controller: 'Controller',
      fridge: 'Kühlschrankmodul',
      plug: 'Plantalytix Socket',
      fan: 'Lüfter',
      light: 'Lampenmodul',
    },
    anyDevice: 'Gerät',
    camera: 'Kamera',
    units: { s: 's', min: 'Min', h: 'Std', d: 'T' },
  },
  en: {
    metric: {
      temperature: 'Temperature',
      humidity: 'Humidity',
      co2: 'CO₂',
      vpd: 'VPD',
      leafTemperature: 'Leaf temperature',
      lux: 'Lux',
      ppfd: 'PPFD',
    },
    output: {
      heater: 'Heater',
      dehumidifier: 'Dehumidifier',
      co2: 'CO₂ valve',
      light: 'Light',
      fan: 'Fan',
      relais: 'Relay',
      fanInternal: 'Internal fan',
      fanExternal: 'Clip fan',
      fanBackwall: 'Back-wall fan',
      compressor: 'Compressor',
    },
    rule: {
      tooHot: 'Too hot',
      tooCold: 'Too cold',
      tooHumid: 'Too humid',
      co2High: 'CO₂ too high',
      tooDry: 'Too dry',
      co2Empty: 'CO₂ cylinder empty',
      running: 'Fridge runs without a break',
      offline: 'Device offline',
    },
    device: {
      controller: 'Controller',
      fridge: 'Fridge module',
      plug: 'Plantalytix Socket',
      fan: 'Fan',
      light: 'Lamp module',
    },
    anyDevice: 'Device',
    camera: 'Camera',
    units: { s: 's', min: 'min', h: 'h', d: 'd' },
  },
  es: {
    metric: {
      temperature: 'Temperatura',
      humidity: 'Humedad',
      co2: 'CO₂',
      vpd: 'VPD',
      leafTemperature: 'Temperatura foliar',
      lux: 'Lux',
      ppfd: 'PPFD',
    },
    output: {
      heater: 'Calefactor',
      dehumidifier: 'Deshumidificador',
      co2: 'Válvula de CO₂',
      light: 'Luz',
      fan: 'Ventilador',
      relais: 'Relé',
      fanInternal: 'Ventilador interior',
      fanExternal: 'Ventilador de pinza',
      fanBackwall: 'Ventilador trasero',
      compressor: 'Compresor',
    },
    rule: {
      tooHot: 'Demasiado calor',
      tooCold: 'Demasiado frío',
      tooHumid: 'Demasiada humedad',
      co2High: 'CO₂ demasiado alto',
      tooDry: 'Demasiado seco',
      co2Empty: 'Botella de CO₂ vacía',
      running: 'Frigorífico en marcha sin pausa',
      offline: 'Dispositivo sin conexión',
    },
    device: {
      controller: 'Controlador',
      fridge: 'Módulo de frigorífico',
      plug: 'Plantalytix Socket',
      fan: 'Ventilador',
      light: 'Módulo de lámpara',
    },
    anyDevice: 'Dispositivo',
    camera: 'Cámara',
    units: { s: 's', min: 'min', h: 'h', d: 'd' },
  },
};

export const metricWord = (metric: Metric, language: Language): string => (metric === 'offline' ? metric : WORDS[language].metric[metric]);

export const outputWords = (output: OutputMetric, deviceType: string | null, language: Language): string =>
  WORDS[language].output[outputWord(output, deviceType === 'fridge')];

/** A number to at most `decimals`, with the language's decimal mark and no trailing noughts; a figure that rounds to nothing is "0", never "-0". */
export const looseFigure = (value: number, decimals: number, language: Language): string =>
  new Intl.NumberFormat(language, { maximumFractionDigits: decimals, useGrouping: false }).format(Number(value.toFixed(decimals)) + 0);

/** "32,5 °C": a reading as the app writes it, `exact` keeping its last decimal where that is a nought; a limit is written without. */
export const readingWords = (value: number, metric: Metric, language: Language, exact = true): string => {
  const decimals = DRAWN_DECIMALS[metric] ?? 0;
  const figure = exact
    ? new Intl.NumberFormat(language, { minimumFractionDigits: decimals, maximumFractionDigits: decimals, useGrouping: false }).format(
        Number(value.toFixed(decimals)) + 0,
      )
    : looseFigure(value, decimals, language);

  return `${figure} ${METRIC_UNIT[metric] ?? ''}`.trim();
};

/** The hour on the reader's clock, with its date where that is not today's: "14:05", "21. Dez, 14:05". */
export const clockWords = (at: Date, { language, zone }: Reader, now: Date = new Date()): string => {
  const local = localOf(at, zone).setLocale(language);
  if (local.hasSame(localOf(now, zone), 'day')) return local.toFormat('HH:mm');

  return local.toFormat(language === 'de' ? 'd. LLL, HH:mm' : 'd LLL, HH:mm');
};

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * A span in the words somebody reads it in: "40 s", "12 min", "3 h 20 min",
 * "4 d 7 h". Two units above an hour, because the difference between four days
 * and four and a half is most of what anybody wants from the line, and never
 * more than two, because the third is noise on a figure this rough.
 *
 * The English one is also what an alarm's line in the diary carries, which the
 * app reads back and writes in the reader's language.
 */
export const spanWords = (seconds: number, language: Language = 'en'): string => {
  const unit = WORDS[language].units;
  const whole = Math.max(0, Math.floor(seconds));
  if (whole < MINUTE) return `${whole} ${unit.s}`;
  if (whole < HOUR) return `${Math.floor(whole / MINUTE)} ${unit.min}`;
  if (whole < DAY) return withRest(Math.floor(whole / HOUR), unit.h, Math.floor((whole % HOUR) / MINUTE), unit.min);

  return withRest(Math.floor(whole / DAY), unit.d, Math.floor((whole % DAY) / HOUR), unit.h);
};

const withRest = (count: number, unit: string, rest: number, restUnit: string): string =>
  rest === 0 ? `${count} ${unit}` : `${count} ${unit} ${rest} ${restUnit}`;
