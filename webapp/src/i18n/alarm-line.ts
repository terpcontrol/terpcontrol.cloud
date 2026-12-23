import type { i18n as I18n } from 'i18next';
import type { AlarmRule, Metric, OutputMetric } from '@fg2/shared-types/v1';
import { outputWord, ruleTitleKey } from '@fg2/shared-types/v1-schemas/called.js';
import { figureWithUnit, targetWithUnit, UNIT } from '@/ui/units';
import type { Translate } from './i18n';

/** What a rule is called, wherever it is named: the server's own in the reader's language (`ruleTitleKey`), one somebody named by its name. */
export const ruleTitle = (t: Translate, rule: Pick<AlarmRule, 'name'> & Partial<Pick<AlarmRule, 'origin' | 'watch'>>): string => {
  const title = ruleTitleKey(rule);
  if (title === 'offline') return t('alarms.offlineRule');

  return title ? t(`alarms.presetRule.${title}`) : rule.name;
};

/** What a reading is called wherever an alarm names it, in full: "Blatttemperatur zu hoch". */
export const metricName = (t: Translate, metric: Metric): string => t(`home.metric.${metric}`, { defaultValue: metric });

/** What an output is called inside an alarm's sentence, on the hardware it is of: "compressor" on a fridge. */
export const outputName = (t: Translate, output: string, deviceType: string | null | undefined): string =>
  t(`alerts.output.${outputWord(output as OutputMetric, deviceType === 'fridge')}`, { defaultValue: output });

/**
 * An alarm's diary line, in the reader's language.
 *
 * The server writes the whole of what an alarm line says into one English
 * parameter, as the old app always did, and the migrated diaries hold two
 * hundred thousand of them in the same shape:
 *
 *   `<rule> (<watched>), value=<n>[, upper threshold=<n|n/a>, lower threshold=<n|n/a>][, extreme value=<n|n/a>]`
 *   `<rule>, last heard <span> ago` and `<rule>, back after <span>` for silence
 *
 * Printed as it came, a German page read "value=21.841, upper threshold=21"
 * beside an alert card saying "Temperatur 21,8 °C › 21" about the same
 * instant. So the parameter is read back into its parts here and written the
 * way the alert card writes them: the reading rounded to what the sensor is
 * good for, with the reader's decimal mark and the edge it crossed. A silence
 * is said as how long the device had been silent when the alarm was raised -
 * the line is dated at that moment - rather than as an "ago" that stops
 * counting the moment it is written.
 *
 * Anything that does not have one of these shapes is left to the caller, which
 * shows it as it came. `deviceType` is of the device the line is about, where
 * the list knows it: a fridge calls one of its outputs something else.
 */
export const alarmLineText = (i18n: I18n, param: string, triggered: boolean, deviceType?: string | null): string | null => {
  const parts = alarmLineParts(i18n, param, triggered, deviceType);
  return parts ? [parts.rule, ...parts.said].join(' · ') : null;
};

/**
 * The same line in its parts, for a surface that sets the rule's name as the
 * line and what tripped it under it. `limit` is the reading and the edge it
 * crossed without the figure it had ("Luftfeuchte über 60 %"), for a line that
 * stands for many firings and has no one figure to state.
 */
interface AlarmLine {
  rule: string;
  said: string[];
  limit: string | null;
  /** For a silence raised: how long before the line's moment it was last heard, which is when Meldungen says it began. */
  silentFor?: number;
  /** How much longer than `silentFor` the silence may have been: a span written without its seconds is rounded down by up to its smallest unit. */
  roughBy?: number;
  /** A device's or a camera's silence, raised or over, rather than a reading's or an output's alarm. */
  silence?: true;
}

export const alarmLineParts = (i18n: I18n, param: string, triggered: boolean, deviceType?: string | null): AlarmLine | null =>
  thresholdLine(i18n, param, triggered, deviceType) ?? silenceLine(i18n, param, triggered);

const THRESHOLD = /^(.*) \(([A-Za-z0-9_]+)\), value=([^,]+?)(?:, upper threshold=([^,]+?), lower threshold=([^,]+?))?(?:, extreme value=([^,]+?))?$/;
/** A silence raised, with the seconds the span rounds where the server wrote them (`silent=`): the line dates its start by them. */
const SILENT = /^(.*), last heard (.+?) ago(?:, silent=(\d+(?:\.\d+)?))?$/;
const BACK_AFTER = /^(.*), back after (.+)$/;
const BACK = /^(.*), back$/;

const numberOf = (text: string | undefined): number | null => {
  if (text === undefined || text === 'n/a' || text === 'null') return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
};

const isReading = (watched: string): watched is Metric => watched in UNIT;

const ruleName = (i18n: I18n, name: string): string => ruleTitle((key, options) => i18n.t(key, options ?? {}), { name });

const thresholdLine = (i18n: I18n, param: string, triggered: boolean, deviceType?: string | null): AlarmLine | null => {
  const match = THRESHOLD.exec(param);
  if (!match) return null;

  const [, name, watched, rawValue, rawUpper, rawLower, rawExtreme] = match;
  const value = numberOf(rawValue);
  if (value === null) return null;

  if (!isReading(watched)) {
    const output = outputName((key, options) => i18n.t(key, options ?? {}), watched, deviceType);
    return { rule: ruleName(i18n, name), said: [i18n.t(value > 0 ? 'alarmLine.outputOn' : 'alarmLine.outputOff', { output })], limit: null };
  }

  const metric = metricName((key, options) => i18n.t(key, options ?? {}), watched);
  const upper = numberOf(rawUpper);
  const lower = numberOf(rawLower);
  const extreme = numberOf(rawExtreme);
  // The edge is said in words: "›" is the app's sign for "opens something".
  const edge = (side: 'over' | 'under', bound: number) => i18n.t(`alarmLine.${side}`, { bound: targetWithUnit(bound, watched) });
  const crossed = !triggered
    ? null
    : upper !== null && value > upper
      ? edge('over', upper)
      : lower !== null && value < lower
        ? edge('under', lower)
        : null;

  const said = [`${metric} ${figureWithUnit(value, watched)}`];
  if (crossed) said.push(crossed);
  if (!triggered && extreme !== null) said.push(i18n.t('alarmLine.worst', { value: figureWithUnit(extreme, watched) }));

  // The limit stands as a line of its own, so the reading opens it as a sentence does.
  return { rule: ruleName(i18n, name), said, limit: crossed ? `${metric.charAt(0).toLocaleUpperCase()}${metric.slice(1)} ${crossed}` : null };
};

/**
 * The server writes a span in English symbols - "5 d 10 h", "3 h 20 min" - and
 * the rest of the app writes each unit in the reader's own (`units.*`), so a
 * German diary read "5 d 10 h" under an alert card saying "vor 5 T".
 */
const spanIn = (i18n: I18n, span: string): string =>
  span.replace(/(\d+) (s|min|h|d)\b/g, (_, figure: string, unit: string) => `${figure} ${i18n.t(`units.${unit}`, { defaultValue: unit })}`);

/** The seconds a span the server wrote stands for - "1 d 2 h", "10 min" -, or null where it is no such span. */
const secondsOf = (span: string): number | null => {
  const parts = [...span.matchAll(/(\d+) (s|min|h|d)\b/g)];
  return parts.length === 0 ? null : parts.reduce((sum, [, figure, unit]) => sum + Number(figure) * SECONDS[unit], 0);
};

const SECONDS: Record<string, number> = { s: 1, min: 60, h: 3600, d: 86_400 };

/** The smallest unit a span the server wrote names, in seconds: what it may have been rounded down by. */
const unitOf = (span: string): number => Math.min(...[...span.matchAll(/\d+ (s|min|h|d)\b/g)].map(([, unit]) => SECONDS[unit]));

const silenceLine = (i18n: I18n, param: string, triggered: boolean): AlarmLine | null => {
  const line = (rule: string, said: string): AlarmLine => ({ rule: ruleName(i18n, rule), said: [said], limit: null, silence: true });

  if (triggered) {
    const silent = SILENT.exec(param);
    // The span is rounded - "11 min" of 11 min 40 s dated the start a minute later than Meldungen did; a line from
    // before the seconds were written is read by its span.
    const quiet = !silent ? null : silent[3] !== undefined ? Number(silent[3]) : secondsOf(silent[2]);
    const rough = !silent || silent[3] !== undefined ? 0 : unitOf(silent[2]);
    return silent
      ? {
          ...line(silent[1], i18n.t('alarmLine.silentFor', { span: spanIn(i18n, silent[2]) })),
          ...(quiet === null ? {} : { silentFor: quiet, roughBy: rough }),
        }
      : null;
  }

  const after = BACK_AFTER.exec(param);
  if (after) return line(after[1], i18n.t('alarmLine.backAfter', { span: spanIn(i18n, after[2]) }));

  const back = BACK.exec(param);
  return back ? line(back[1], i18n.t('alarmLine.back')) : null;
};
