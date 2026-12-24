import type { AlarmWatch } from '@fg2/shared-types/v1';
import { crossedBound, ruleTitleKey } from '@fg2/shared-types/v1-schemas/called.js';
import { StoredAlarmRule } from '@database/schemas/v1/alarm-rules.schema';
import { StoredAlert } from '@database/schemas/v1/alerts.schema';
import { OUTPUT_LEVEL } from '@common/v1/metrics';
import { Named, deviceCalled, placeCalled } from '@common/v1/names.service';
import { Language, Reader, WORDS, clockWords, looseFigure, metricWord, outputWords, readingWords, spanWords } from '@common/v1/words';
import { AlarmEvent } from './alarm.types';

/**
 * What an alarm says to a person, in their language: on every channel of the
 * routing grid and in the mail a rule sends to an address of its own.
 *
 *   Zelt 1: Zu warm
 *   Temperatur 32,5 °C · über 31 °C · Controller
 *
 * The place comes first, then the rule by the name its card has; under it the
 * reading, the edge it crossed and the device that measured it. A webhook of a
 * rule's own is not written here: its fields are a contract with whatever reads
 * them.
 */
export interface MessageWords {
  title: string;
  body: string;
}

const SAID = {
  de: {
    above: (bound: string) => `über ${bound}`,
    below: (bound: string) => `unter ${bound}`,
    running: (output: string) => `${output} läuft`,
    since: (time: string) => `seit ${time}`,
    newSince: (time: string) => `neu seit ${time}`,
    over: 'vorbei',
    lasted: (span: string) => `Dauer ${span}`,
    worst: (value: string) => `Extremwert ${value}`,
    offline: 'offline',
    online: 'wieder online',
    noPicture: 'ohne Bild',
    pictures: 'liefert wieder Bilder',
    silentFor: (span: string) => `${span} ohne Meldung`,
    lastHeard: (time: string) => `zuletzt ${time}`,
    lastPicture: (time: string) => `Letztes Bild ${time}`,
    backAfter: (span: string) => `Wieder da nach ${span}`,
    alarm: 'Alarm',
  },
  en: {
    above: (bound: string) => `above ${bound}`,
    below: (bound: string) => `below ${bound}`,
    running: (output: string) => `${output} running`,
    since: (time: string) => `since ${time}`,
    newSince: (time: string) => `new since ${time}`,
    over: 'over',
    lasted: (span: string) => `Lasted ${span}`,
    worst: (value: string) => `worst ${value}`,
    offline: 'offline',
    online: 'back online',
    noPicture: 'without a picture',
    pictures: 'is sending pictures again',
    silentFor: (span: string) => `Silent for ${span}`,
    lastHeard: (time: string) => `last heard ${time}`,
    lastPicture: (time: string) => `Last picture ${time}`,
    backAfter: (span: string) => `Back after ${span}`,
    alarm: 'Alarm',
  },
  es: {
    above: (bound: string) => `por encima de ${bound}`,
    below: (bound: string) => `por debajo de ${bound}`,
    running: (output: string) => `${output} en marcha`,
    since: (time: string) => `desde ${time}`,
    newSince: (time: string) => `de nuevo desde ${time}`,
    over: 'terminado',
    lasted: (span: string) => `Duración: ${span}`,
    worst: (value: string) => `valor extremo ${value}`,
    offline: 'sin conexión',
    online: 'de nuevo en línea',
    noPicture: 'sin imagen',
    pictures: 'vuelve a enviar imágenes',
    silentFor: (span: string) => `${span} sin dar señal`,
    lastHeard: (time: string) => `última señal ${time}`,
    lastPicture: (time: string) => `Última imagen ${time}`,
    backAfter: (span: string) => `De vuelta tras ${span}`,
    alarm: 'Alarma',
  },
};

/** An alarm said this long after it began - a repeat, or one a device's buffer brought - says since when it has stood. */
const SAID_LATER_MS = 60_000;

const joined = (parts: (string | null)[]): string => parts.filter(Boolean).join(' · ');

/** `value` is the reading at hand, which a repeat says rather than the one the alarm was raised with. */
export const alarmWords = (
  event: AlarmEvent,
  alert: StoredAlert,
  rule: (Pick<StoredAlarmRule, 'name' | 'origin' | 'watch'> & Partial<Pick<StoredAlarmRule, 'state'>>) | null,
  value: number | null,
  named: Named,
  reader: Reader,
  now: Date = new Date(),
): MessageWords => {
  if (alert.kind !== 'threshold') return silenceWords(event, alert, value, named, reader, now);

  const { language } = reader;
  const said = SAID[language];
  // The band the episode was raised against, which the alert keeps: the rule's may have been moved since.
  const watch = alert.watched?.watch ?? rule?.watch ?? null;
  const type = named.device?.type ?? null;
  const reading = event === 'triggered' ? (value ?? alert.value) : alert.extremeValue;
  const edge = watch && watch.kind !== 'output_running' ? crossedBound(watch, reading) : null;
  const limit = watch && edge ? (edge.over ? said.above : said.below)(levelWords(watch, edge.bound, language, false)) : null;
  const name = titleOf(alert, rule, language) ?? unnamedTitle(watch, limit, type, language) ?? said.alarm;

  const title = `${placeCalled(named, language)}: ${name}`;
  const device = named.place === null ? null : deviceCalled(named, language);

  if (event === 'resolved') {
    const lasted = alert.resolvedAt ? said.lasted(spanWords((alert.resolvedAt.getTime() - alert.startedAt.getTime()) / 1000, language)) : null;
    const worst = watch && watch.kind !== 'output_running' && reading !== null ? said.worst(levelWords(watch, reading, language)) : null;
    return { title: `${title} · ${said.over}`, body: joined([lasted, worst, device]) };
  }

  const what =
    watch === null
      ? null
      : watch.kind === 'output_running'
        ? said.running(outputWords(watch.output, type, language))
        : [watchedWord(watch, type, language), reading === null ? null : levelWords(watch, reading, language)].filter(Boolean).join(' ');
  const began = clockWords(alert.startedAt, reader, now);
  const saidLater = now.getTime() - alert.startedAt.getTime() >= SAID_LATER_MS;
  // Whoever still waits for the end of the alarm before this one would take it for that one's repeat.
  const since = rule?.state?.endHeld ? said.newSince(began) : saidLater ? said.since(began) : null;
  return { title, body: joined([what, limit, since, device]) };
};

/** What nothing arriving is about: a device gone quiet, a camera without pictures. Its value is how many seconds nothing has come. */
const silenceWords = (event: AlarmEvent, alert: StoredAlert, value: number | null, named: Named, reader: Reader, now: Date): MessageWords => {
  const { language } = reader;
  const said = SAID[language];
  const camera = alert.kind === 'camera_stale';
  const who = camera ? (named.camera ?? WORDS[language].camera) : deviceCalled(named, language);
  const title = (what: string) => `${named.place === null ? '' : `${named.place}: `}${who} ${what}`;
  // Counted from the last word heard, as Meldungen counts it: the alert began when the silence was noticed.
  const heardAt = new Date(alert.startedAt.getTime() - (alert.value ?? 0) * 1000);

  if (event === 'resolved') {
    const span = alert.resolvedAt ? said.backAfter(spanWords((alert.resolvedAt.getTime() - heardAt.getTime()) / 1000, language)) : '';
    return { title: title(camera ? said.pictures : said.online), body: span };
  }

  if (camera) return { title: title(said.noPicture), body: alert.value === null ? '' : said.lastPicture(clockWords(heardAt, reader, now)) };
  const silence = value ?? alert.value;
  return {
    title: title(said.offline),
    body: silence === null ? '' : joined([said.silentFor(spanWords(silence, language)), said.lastHeard(clockWords(heardAt, reader, now))]),
  };
};

/** The rule by its name, the server's own in the reader's language; null for one stored without any. */
const titleOf = (alert: StoredAlert, rule: Pick<StoredAlarmRule, 'name' | 'origin' | 'watch'> | null, language: Language): string | null => {
  const called = rule ?? (alert.watched ? { name: alert.watched.name } : null);
  if (!called) return null;
  const key = ruleTitleKey(called);

  return key ? WORDS[language].rule[key] : called.name.trim() || null;
};

const watchedWord = (watch: AlarmWatch, deviceType: string | null, language: Language): string =>
  watch.kind === 'reading' ? metricWord(watch.metric, language) : outputWords(watch.output, deviceType, language);

/** What a rule nobody named is called: what it watches, "Temperatur über 31 °C" or "Kompressor läuft". */
const unnamedTitle = (watch: AlarmWatch | null, limit: string | null, deviceType: string | null, language: Language): string | null => {
  if (!watch) return null;
  const word = watchedWord(watch, deviceType, language);

  return watch.kind === 'output_running' ? SAID[language].running(word) : [word, limit].filter(Boolean).join(' ');
};

/** A value with its unit. An output's is what its series carries, as the rule's card writes it: a percentage where it runs from 0 to 100, a bare figure else. */
const levelWords = (watch: AlarmWatch, value: number, language: Language, exact = true): string => {
  if (watch.kind === 'reading') return readingWords(value, watch.metric, language, exact);
  const level = OUTPUT_LEVEL[watch.output];

  return `${looseFigure(value, 3, language)}${level?.unit === 'percent' && level.scale === 1 ? ' %' : ''}`;
};
