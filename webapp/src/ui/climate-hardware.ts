import type { Device, DeviceConfiguration, DeviceLive, DeviceSettings, Metric, OutputMetric } from '@fg2/shared-types/v1';
import { figureAt, workModeOf } from '@fg2/shared-types/v1-schemas/configuration-fields.js';
import type { DateTime } from 'luxon';
import { outlivesAir, type OutputLevel } from '@/api/devices';
import { OWN_CLIMATE_TYPES } from '@fg2/shared-types/v1-schemas/socket-report.js';
import { valueAge } from './age';

/**
 * Whether a climate could land anywhere in a tent, asked of the hardware in it:
 * the server writes a preset or a hand-set target only into the sections of a
 * device's document that state day and night figures, so counting devices is
 * not the answer. Every screen that offers a climate asks it here.
 */

/** One figure, nested or flat, as the server reads a setpoint out of the same document. */
export const figureOf = (configuration: DeviceConfiguration, section: string, field: string): number | null =>
  figureAt(configuration, `${section}.${field}`);

/**
 * Whether a document is one a climate could be written to. A plug, a fan or a
 * light states none of the day and night targets, and writing a temperature
 * into a socket's document would be a figure nobody reads.
 */
export const statesTargets = (configuration: DeviceConfiguration | null): boolean =>
  configuration !== null &&
  (['temperature', 'humidity'] as const).some(
    field => figureOf(configuration, 'day', field) !== null || figureOf(configuration, 'night', field) !== null,
  );

/**
 * The hardware whose document states a climate, by type: a device that has sent
 * nothing yet cannot be asked, and this tells a controller whose settings are on
 * their way from a plug that will never have any. An unknown type is believed
 * once its document arrives.
 */
const HOLDS_A_CLIMATE = ['controller', 'fridge', 'fan'];

/**
 * A device that has never sent its document but whose kind says it will state a
 * climate: its next connection sends it (older firmware only on a change at its
 * own menu). Nothing is written meanwhile, because the firmware rebuilds its
 * settings from the document it is handed and would reset every key left out.
 */
export const awaitingClimate = (device: Device): boolean => device.configuration === null && HOLDS_A_CLIMATE.includes(device.type);

/**
 * Where a climate written for this device would land. `document`: its own
 * document states targets, and the merge keeps every other key. `awaited`: the
 * document has not arrived, so nothing can be written (see `awaitingClimate`).
 * `nowhere`: a plug or a lamp, whose `day` and `night` hold a schedule.
 */
export type ClimateLanding = 'document' | 'awaited' | 'nowhere';

export const climateLanding = (device: Device): ClimateLanding =>
  statesTargets(device.configuration) ? 'document' : awaitingClimate(device) ? 'awaited' : 'nowhere';

/**
 * Whether the device may have a CO2 sensor, without which it doses no CO2 whatever
 * the target. Read as the server's `common/v1/sentinels.ts` reads it: only an
 * explicit `off` means none, while a missing key is firmware too old to say.
 */
export const hasCo2Sensor = (device: Device): boolean => device.state.hardware.co2 !== 'off';

/** The hardware fitted with a CO2 sensor beside its valve unless it says otherwise; a plug's sensor is an extra it has to announce. */
export const CO2_HOLDERS: readonly string[] = ['controller', 'fridge'];

/**
 * Why a device keeps its lamp dark whatever its window says, or null: switched
 * off, drying, or germinating in the dark. The window is then no promise, and
 * "08:00–20:00" over a dark fridge read as a lamp that had failed.
 */
type DarkReason = 'off' | 'drying' | 'germination';

export const darkReasonOf = (device: Device | null): DarkReason | null => {
  const control = device?.control;
  if (!control) return null;
  if (!control.running) return 'off';
  const mode = workModeOf(control);
  return mode === 'drying' || mode === 'germination' ? mode : null;
};

/** Whether a device germinates in the dark now. */
export const germinates = (device: Device | null): boolean => darkReasonOf(device) === 'germination';

/** A spell that keeps every lamp of the place dark, a lamp module's too (ADR 0007): germination or drying. */
export type DarkSpell = 'drying' | 'germination';

/** The spell a device holds its place dark in now, or null. */
export const darkSpellOf = (device: Device | null): DarkSpell | null => {
  const reason = darkReasonOf(device);
  return reason === 'off' ? null : reason;
};

/** The spell its devices keep a place dark in, or null: a lamp module has no work mode, and goes by its place's. */
export const darkSpellAmong = (devices: readonly Device[]): DarkSpell | null => devices.map(darkSpellOf).find(spell => spell !== null) ?? null;

/** The spell a stage puts a place into, or null for a stage with light. */
export const darkStage = (stage: string | null | undefined): DarkSpell | null => (stage === 'drying' || stage === 'germination' ? stage : null);

/**
 * Whether a lamp module is dark because its sensor delivers nothing: without a reading nothing guards the plants from
 * the lamp's heat, so its firmware keeps it off, whatever its light times say, until the sensor measures again
 * (docs/knowledge/firmware.md). The device itself is online all the while and reports its lamp at nothing. One a hand
 * drives, and one that has not been heard, is not called so.
 */
export const sensorFailed = (lamp: { device: Pick<Device, 'type'>; level: OutputLevel | null | undefined }, now: DateTime): boolean =>
  lamp.device.type === 'light' &&
  !!lamp.level &&
  lamp.level.unmeasured === true &&
  lamp.level.percent === 0 &&
  valueAge(lamp.level, now) !== 'offline';

/** A Plantalytix Socket that reports itself and no air: whether what it switches by needs a sensor, and whether it is on. */
export interface AirlessPlug {
  device: Device;
  needed: boolean;
  on: boolean;
}

/** What a socket's sensor measures, whichever it carries. */
const AIR: Metric[] = ['temperature', 'humidity', 'co2'];

/**
 * A socket that measures nothing, or null for every other device and one not heard. On its timer, and switched off, it
 * needs no sensor and nothing is wrong with it; every other mode switches by a reading it does not have. Newer firmware
 * keeps it off then, older one takes the missing reading for 0 and may run on, so what the relay does is read, not said.
 */
export const airlessPlugOf = (device: Device | null, live: DeviceLive | undefined, now: DateTime): AirlessPlug | null => {
  const relay = device?.type === 'plug' ? live?.outputs?.relais : undefined;
  if (!device || !relay || valueAge(relay, now) === 'offline' || !outlivesAir(live, relay, AIR)) return null;
  const mode = device.configuration?.workmode;
  return { device, needed: typeof mode === 'string' && mode !== 'timer' && mode !== 'off', on: (relay.value ?? 0) > 0 };
};

/**
 * What an output is called on this kind of hardware: one name per machine
 * wherever it is met. A fridge module drives one compressor that both cools and
 * dries, on the output the firmware calls the dehumidifier, so on a fridge that
 * output is the compressor - on the charts, the Timeline, the
 * alarms and the maintenance sheet alike - and never an "Entfeuchter" the
 * cabinet does not have.
 */
export const outputWord = <O extends OutputMetric>(output: O, fridge: boolean): O | 'compressor' =>
  fridge && output === 'dehumidifier' ? 'compressor' : output;

/**
 * The outputs each kind of hardware drives, from the list of what every type
 * reports in `docs/device-protocol.md`, section 5.4: what an alarm rule may
 * watch, and which devices of a place light it.
 */
const OUTPUTS_OF: Record<string, OutputMetric[]> = {
  controller: ['dehumidifier', 'heater', 'light', 'co2'],
  fridge: ['co2', 'dehumidifier', 'heater', 'light', 'fanInternal', 'fanExternal', 'fanBackwall'],
  plug: ['relais'],
  fan: ['fan'],
  light: ['light'],
};

export const outputsOf = (device: Pick<Device, 'type'>): OutputMetric[] => OUTPUTS_OF[device.type] ?? [];

/**
 * The figures the cloud works a device's readings out with that it has a use for: the leaf offsets where Start and
 * the targets draw its VPD - a fridge and a tent controller always, every other device only where its figures are its
 * place's (`read`: it leads the place, or stands in none); beside a controller a fan, a plug and a lamp module measure
 * the air too, but their VPD is not the one anybody reads - and the lux factor where its light sensor reports lux. The device page offers these and support's view lists these - a fan's listed leaf offsets and a lux
 * factor it had no use for.
 */
export const sensorFactorsOf = (device: Pick<Device, 'type' | 'state'>, read = false): (keyof DeviceSettings)[] => [
  ...(OWN_CLIMATE_TYPES.includes(device.type) || read ? (['vpdLeafOffsetDay', 'vpdLeafOffsetNight'] as const) : []),
  ...(device.state?.hardware?.ppfd === 'on' ? (['ppfdLuxFactor'] as const) : []),
];
