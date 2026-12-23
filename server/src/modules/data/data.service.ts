import { Inject, Injectable, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { ConfigType } from '@nestjs/config';
import { InfluxDB, Point, WriteApi } from '@influxdata/influxdb-client';
import { DeviceLive, DeviceSeries, DeviceSettings, Metric, OutputMetric, SeriesPoint } from '@fg2/shared-types/v1';
import { METRIC_DECIMALS } from '@fg2/shared-types/v1-schemas';
import { quietLimits } from '@fg2/shared-types/v1-schemas/cadence.js';
import { finiteOrNull } from '@fg2/shared-types/v1-schemas/configuration-fields.js';
import { isDayAt, plugScheduleOf, utcSecondsOf, type Cycle } from '@fg2/shared-types/v1-schemas/day-night.js';
import { logger } from '@utils/logger';
import {
  fieldOfMetric,
  fieldOfOutputMetric,
  metricOfField,
  outputMetricOfField,
  OUTPUT_FIELDS,
  OUTPUT_LEVEL,
  STORED_FIELDS,
} from '@common/v1/metrics';
import { isSentinel, reportsNoSensor } from '@common/v1/sentinels';
import { metricValueOf } from '@common/v1/value-age';
import { DeviceSample, DeviceSampleSink } from '@modules/device-protocol/device-sinks';
import { LightStateReader } from '@modules/v1/camera/light-state';
import { SeriesReader } from '@modules/v1/camera/series-reader';
import { MODEL_V1 } from '@database/models';
import { DEFAULT_DEVICE_SETTINGS, StoredDevice } from '@database/schemas/v1/devices.schema';
import { influxConfig } from '../../config/configuration';
import { CAMERA_DAYLIGHT, CameraDaylight } from './camera-daylight.port';
import {
  computedValue,
  coveredGrains,
  DailySummary,
  dailyMeanQuery,
  dailySummariesOf,
  edgesAround,
  edgesOf,
  edgesQuery,
  Extremes,
  extremesByField,
  extremesQuery,
  deficitGrainFor,
  fieldsFor,
  figuresOf,
  FluxRow,
  FluxWindow,
  grainsQuery,
  gridOf,
  instantsOf,
  latestByField,
  litOf,
  countsByField,
  countsQuery,
  liveQuery,
  MAX_SAMPLED_SECONDS,
  MIN_STEP_SECONDS,
  newestOfQuery,
  newestSampleQuery,
  oldestSampleQuery,
  OutputCount,
  OutputFigure,
  OutputSwitching,
  pointsOf,
  everySamplePredicate,
  rawSamplePredicate,
  SampleEdges,
  readingsOf,
  SAMPLE_MEASUREMENT,
  samplesInQuery,
  samplesQuery,
  seriesQuery,
  stepFor,
  summaryQuery,
  switchedGrains,
  switchingGrainFor,
  SUMMARY_MEASUREMENT,
  switchingsByField,
  switchingsQuery,
  TimeWindow,
  valveOpeningsQuery,
  vpdOf,
  WorkedOut,
  workedOutBy,
} from './flux';

/**
 * The measurement store.
 *
 * Inwards nothing changes: a status message is written into the `status`
 * measurement under the field names the device reports, because deployed
 * firmware and three years of stored points decide those. Outwards the service
 * speaks the API's metric names, through the one shared translation.
 *
 * The samples are tagged by `device_id` alone. Whoever owned a device when a
 * sample arrived used to be tagged beside it and was never read back, and a
 * device changes hands, so the tag said nothing true about older points either.
 */

/**
 * Controller diagnostics the API names no metric for. They keep being written
 * and stay readable in Influx, so a question that is asked one day can be
 * answered from the points that were kept.
 */
/** 1 while an AIR fan's light sensor says it is day, 0 by night. No other device writes it. */
const DAY_FIELD = 'day';

const LEAF_FIELD = 'leaf_temperature';

const TEMPERATURE_FIELD = 'temperature';

const DIAGNOSTIC_FIELDS = ['avg', 'p', 'i', 'd', 'rpm', DAY_FIELD, 'sensor_type'];

/** Every sensor field a device may write: the named metrics, and the diagnostics beside them. */
const SENSOR_FIELDS = [...STORED_FIELDS, ...DIAGNOSTIC_FIELDS];

/** An output is written with an `out_` prefix, which is what the device reports it without. */
const OUTPUT_KEYS = OUTPUT_FIELDS.map(field => ({ key: field.slice('out_'.length), field }));

/**
 * How many of the fleet's "when did this one last write" reads are in flight at
 * once. Eight rather than one because a fleet of a few hundred asked one after
 * another is seconds of a pass spent waiting on round trips, and rather than
 * all of them because the store serves the growers' own screens from the same
 * process, and a background loop is not entitled to the whole of it.
 */
const NEWEST_SAMPLE_LANES = 8;

/**
 * How long a pass may spend asking. Well past what a healthy store needs for a
 * fleet of this size, and short enough that a store which has stopped answering
 * costs one pass rather than every pass after it: what is not asked in the
 * budget is reported unasked, and the caller comes round again a minute later.
 */
const NEWEST_SAMPLES_BUDGET_MS = 20_000;

/**
 * How wide a window may be whose lamp is still read at the device's own rhythm: a week of a grow's diary and the lead
 * before it, which is read at once. Read at five minutes there, a lamp that came on at 23:28 was "on since 23:25" in a
 * long grow's diary and "since 23:28" in that of a grow begun beside it two days before.
 */
const LAMP_SAMPLED_SECONDS = 8 * 24 * 60 * 60;

/** One device and the instant its caller wants its samples counted from. */
export interface DeviceSince {
  deviceId: string;
  since: Date;
}

/** What the store could say about a fleet's last words, and about which of them it could not. */
export interface NewestSamples {
  /** When each device the store answered for last wrote something, for those that wrote anything at all. */
  spokeAt: Map<string, Date>;
  /** The devices the store did not answer for, whose last word is unknown rather than absent. */
  unread: ReadonlySet<string>;
}

/**
 * Everything one `last()` says about a device. Two of the facts it holds have no
 * metric of their own and are still read from here: which half of its cycle a
 * fan says it is in, and whether a light is on. Both ride along with the
 * metrics rather than costing a query each - a card and `/live` are one read.
 */
export interface LiveReading {
  metrics: DeviceLive['metrics'];
  /**
   * The newest value of every output the device has reported driving, with the
   * age and the state the same constant makes of a sensor's. A screen that draws
   * an output needs both, and asking for them as the shortest series there is
   * costs a read and answers nothing at all for a device that fell silent.
   */
  outputs: DeviceLive['outputs'];
  /** What an AIR fan's light sensor says; null for every device that does not report its own day (`setpoints.ts`). */
  isDay: boolean | null;
  /** Null where the device drives no light output. */
  lightOn: boolean | null;
}

export interface SeriesRequest {
  metrics: readonly Metric[];
  outputs?: readonly OutputMetric[];
  startsAt: Date;
  endsAt: Date;
  /** Left out, the server picks a step from the range; too narrow a one for the range is widened. */
  stepSeconds?: number;
  /**
   * Whether each window's lowest and highest sample are read beside its mean
   * (`extremesQuery`): two scans more, which only a chart that draws them asks for.
   */
  extremes?: boolean;
}

/** One output over a window, as something that switches rather than as something that averages. */
export interface OutputHistory {
  output: OutputMetric;
  /** In order: the state the window is found in, then every switching after it. Empty where the device reported that output not at all. */
  switchings: OutputSwitching[];
  /**
   * What its samples came to, one for every drawn window it was heard in: only
   * where the read asked for them. Every figure said about an output is counted
   * from these and from nothing else - never from a run rounded out to a grain.
   */
  figures?: OutputFigure[];
}

/**
 * A device's window as a screen that draws both a curve and a state needs it:
 * the aggregated series, and beside it the switchings the series cannot carry.
 *
 * They are two reads of the same window because they are two questions. What the
 * air was doing is a mean, and a mean of a window is a fair answer at any width.
 * What a lamp was doing is not: averaged, an output says what share of a window
 * it ran for, and a window wider than the cycle averages the cycle away. So the
 * curve keeps the step the window decides and the states are read at a grain of
 * their own - see `switchingsQuery`.
 */
export interface DeviceHistory {
  series: DeviceSeries;
  outputs: OutputHistory[];
  /**
   * The last instant the device wrote anything at all inside the window, or
   * null where it wrote nothing. A bucketed series cannot say this: its points
   * carry the instant their window closed, which is up to a step later than the
   * sample inside it, and a lane drawn to that stamp claims a state for a
   * stretch nothing was heard across.
   */
  lastSampleAt: string | null;
  /**
   * When the first or the last sample of a window beside a silence was written, by the instant the window is
   * stamped with: where a stretch of what was heard begins and ends. Only where the read counted the outputs' samples.
   */
  edges?: ReadonlyMap<number, SampleEdges>;
  /**
   * How many samples the device wrote in each drawn window, by the instant the window is stamped with: the most
   * any of its outputs counted there. What a silence is measured by (`quietLimits`); only where the read counted.
   */
  samples?: ReadonlyMap<number, number>;
  /**
   * When an AIR fan said it ran its day and when its night, as the switchings
   * of the `day` it reports beside its readings. Only a read that asked about the
   * fan carries it: an AIR has no lamp, and this is the one thing in the store
   * that says when its night was.
   */
  days?: OutputSwitching[];
}

/**
 * What a device says about itself that a read of its points cannot do without:
 * the factors its computed metrics are worked out with, and the hardware report
 * that says which of the sensors it writes a field for are fitted at all.
 *
 * They are read together because they come out of the same document, so
 * knowing both costs what knowing one used to.
 */
interface DeviceSelf {
  factors: DeviceSettings;
  /** The flat `hardware-info` report. An absent key is "the firmware did not say", which is not "not fitted". */
  hardware: Record<string, string>;
  /**
   * What a smart plug's VPD tells its day from its night by, having no lamp:
   * its own schedule where it keeps one, else the place it stands in. Null for
   * every other device, whose half is read off its lamp.
   */
  plug: { schedule: Pick<Cycle, 'day' | 'night'> | null; spaceId: string | null } | null;
  /** An AIR fan says which half it is in (`DAY_FIELD`), and its VPD goes by that rather than by a lamp it does not have. */
  reportsDay: boolean;
}

/** What the device schema fills in, reached only for a device that is not in the database at all. */
const UNKNOWN_DEVICE: DeviceSelf = { factors: DEFAULT_DEVICE_SETTINGS, hardware: {}, plug: null, reportsDay: false };

/** Which half of the day each instant (epoch milliseconds) was in: true by day, false by night, null where nothing says. */
type DayAt = (at: number) => boolean | null;

@Injectable()
export class DataService implements LightStateReader, SeriesReader, DeviceSampleSink {
  private readonly influx: InfluxDB;

  constructor(
    @InjectModel(MODEL_V1.device) private readonly devices: Model<StoredDevice>,
    @Inject(influxConfig.KEY) private readonly config: ConfigType<typeof influxConfig>,
    @Optional() @Inject(CAMERA_DAYLIGHT) private readonly daylight: CameraDaylight | null = null,
  ) {
    this.influx = new InfluxDB({ url: config.url, token: config.token });
  }

  /** What a device just reported, stored. A failure is logged and swallowed: a lost sample must not drop the connection. */
  public async writeSample(deviceId: string, sample: DeviceSample): Promise<void> {
    const writeApi = this.writer(deviceId);

    try {
      const point = new Point(SAMPLE_MEASUREMENT);
      for (const field of SENSOR_FIELDS) {
        if (sample.sensors[field] != null) point.floatField(field, sample.sensors[field]);
      }
      for (const output of OUTPUT_KEYS) {
        if (sample.outputs[output.key] != null) point.floatField(output.field, sample.outputs[output.key]);
      }

      point.timestamp(sample.measuredAt);
      writeApi.writePoint(point);
      await writeApi.close();
    } catch (err) {
      logger.error(`Failed writing measurements for device ${deviceId}: ${err}`);
    }
  }

  /**
   * The newest reading of everything a device measures, each with the age the
   * shared constant makes of it. One query per device, computed metrics
   * included: they are worked out from the same rows.
   */
  public async live(deviceId: string): Promise<LiveReading> {
    const [rows, self] = await Promise.all([this.read(liveQuery(this.bucket, deviceId)), this.selfOf(deviceId)]);
    const latest = latestByField(rows);

    const metrics: DeviceLive['metrics'] = {};
    const outputs: DeviceLive['outputs'] = {};
    for (const [field, reading] of latest) {
      // A diagnostic field the API names no metric for is simply not answered,
      // and neither is one whose sensor the device says it does not have.
      const name = metricOfField(field);
      if (name && !reportsNoSensor(self.hardware, name)) metrics[name] = metricValueOf(reading.value, reading.measuredAt);

      const output = outputMetricOfField(field);
      if (output) outputs[output] = metricValueOf(reading.value, reading.measuredAt);
    }

    const isDay = self.reportsDay ? flag(latest, DAY_FIELD) : await this.plugDayAt(self, computedAt('vpd', latest));
    // A reading's deficit uses a leaf temperature only if that reading carries one: a leaf sensor that was taken
    // out, or wrote once days ago, is still the newest of its field and would bend "now" for a month.
    const sampledAt = computedAt('vpd', latest)?.getTime() ?? null;
    const readings = readingsOf(field => {
      const one = latest.get(field);
      return one && (field !== LEAF_FIELD || one.measuredAt.getTime() === sampledAt) ? one.value : null;
    }, isDay);
    for (const name of ['vpd', 'ppfd'] as const) {
      const value = computedValue(name, readings, self.factors);
      if (value !== null) metrics[name] = metricValueOf(value, computedAt(name, latest));
    }

    // Only a fan says outright which half of the cycle it is in. A controller
    // and a fridge decide it by their schedule (`setpoints.ts`), which the light
    // does not say: a lamp can be dark in the day and lit at night.
    return { metrics, outputs, isDay: flag(latest, DAY_FIELD), lightOn: flag(latest, fieldOfOutputMetric('light')) };
  }

  /**
   * When a device last measured one of these metrics, however long ago, inside a stretch. The live read looks a
   * month back; this is asked only where that came back empty, to tell a device silent for longer from one that has
   * never measured. A sensor the device says it does not have has measured nothing, here as there. Where no sample is
   * left the days kept as their mean are asked, as a series reads both: retention summarises the oldest first, so no
   * summary is newer than a sample.
   */
  public async lastMeasuredAt(deviceId: string, metrics: readonly Metric[], window: TimeWindow): Promise<string | null> {
    const { hardware } = await this.selfOf(deviceId);
    const fields = metrics.flatMap(metric => (reportsNoSensor(hardware, metric) ? [] : (fieldOfMetric(metric) ?? [])));
    if (fields.length === 0) return null;

    for (const measurement of [SAMPLE_MEASUREMENT, SUMMARY_MEASUREMENT]) {
      const latest = latestByField(await this.read(newestOfQuery(this.bucket, deviceId, fields, window, measurement)));
      if (latest.size > 0) return new Date(Math.max(...[...latest.values()].map(one => one.measuredAt.getTime()))).toISOString();
    }
    return null;
  }

  /**
   * Whether a controller's light is on right now, which is what a camera's
   * `nightOff` asks. Null is "nothing is known about that device's light", which
   * is not the same as off - a camera keeps taking pictures rather than stopping
   * for a night nobody can confirm.
   */
  public async isLightOn(deviceId: string): Promise<boolean | null> {
    return (await this.live(deviceId)).lightOn;
  }

  /**
   * A window of history. The range and the step are answered back because the
   * server may have widened the step: a chart asking for seconds over a month
   * gets a coarser one rather than a truncated series.
   */
  public async series(deviceId: string, request: SeriesRequest): Promise<DeviceSeries> {
    const outputs = request.outputs ?? [];
    const window = {
      startsAt: request.startsAt,
      endsAt: request.endsAt,
      stepSeconds: stepFor(request.startsAt, request.endsAt, request.stepSeconds),
    };

    // A window of no width holds no readings, and the store refuses to be asked
    // about one at all: a share link whose range ends before the window a chip
    // asked for begins leaves exactly that.
    const fields = window.endsAt > window.startsAt ? fieldsFor(request.metrics, outputs) : [];
    // The raw samples and, behind them, the days that have already been
    // summarised away. Retention is what makes the second read necessary:
    // without it a chart of last year would be empty on an install that keeps a
    // shorter window, and the readings are not gone - they are a day apart.
    // They never overlap, because a day is summarised and dropped in one act,
    // so the two sets of points go into one grid at the instants they carry.
    // The device itself is read once for both halves: its own factors, which
    // every reading is scaled by, and what its firmware says is fitted, which
    // decides whether a sentinel is a reading at all. The lamp is a read of its
    // own because only VPD asks for it, and so is a plug's day, which waits for
    // the device to say it is one but not for the store.
    const self = fields.length ? this.selfOf(deviceId) : null;
    // A window as narrow as the device's own rhythm holds one sample, which is its own lowest and highest.
    // The lamp's level is no reading, and neither is anything a deficit is worked out from: it has its own below.
    const measured =
      request.extremes && window.stepSeconds > MIN_STEP_SECONDS
        ? fieldsFor(
            request.metrics.filter(name => name !== 'vpd'),
            [],
          )
        : [];
    // The deficit is never worked out from the means of the windows drawn: each reading by itself, and then
    // their mean. Up to three days the readings are the samples; beyond, means over a grain (`grainsQuery`).
    const deficit = fields.length > 0 && request.metrics.includes('vpd');
    const grainSeconds = window.endsAt.getTime() - window.startsAt.getTime() <= MAX_SAMPLED_SECONDS * 1000 ? 0 : deficitGrainFor(window);
    const inputs = [...fieldsFor(['vpd'], []), DAY_FIELD];
    const [rows, summaries, device, plugDay, extremeRows, readings] = self
      ? await Promise.all([
          this.read(seriesQuery(this.bucket, deviceId, fields, window)),
          this.read(summaryQuery(this.bucket, deviceId, fields, window)),
          self,
          deficit ? self.then(known => this.plugDayIn(known, window)) : null,
          measured.length > 0 ? this.read(extremesQuery(this.bucket, deviceId, measured, window)) : ([] as FluxRow[]),
          !deficit
            ? ([] as FluxRow[])
            : this.read(
                grainSeconds === 0
                  ? samplesQuery(this.bucket, deviceId, inputs, window)
                  : grainsQuery(this.bucket, deviceId, inputs, window, grainSeconds, [LEAF_FIELD, TEMPERATURE_FIELD]),
              ),
        ])
      : [[] as FluxRow[], [] as FluxRow[], UNKNOWN_DEVICE, null, [] as FluxRow[], [] as FluxRow[]];

    const grid = gridOf([...summaries, ...rows]);
    const valueAt = (field: string, instant: string): number | null => grid.valuesByField.get(field)?.get(instant) ?? null;
    const extremes = extremesByField(extremeRows);
    // Which half of the day a reading was taken in is the reading's own to say, as a live one's is: a fan by its
    // flag, a plug by its schedule or what the cameras saw then, everything else by its own lamp level (`vpdOf`).
    const halfOf = (at: (field: string) => number | null, time: number): boolean | null =>
      device.reportsDay ? saidOf(at(DAY_FIELD)) : (plugDay?.(time) ?? null);
    // A grain's leaf temperature counts only where leaf readings cover the grain as the air's do.
    const covered = grainSeconds === 0 ? readings : coveredGrains(readings, LEAF_FIELD, TEMPERATURE_FIELD);
    const deficitOf = (at: (field: string) => number | null, time: number) => vpdOf(readingsOf(at, halfOf(at, time)), device.factors);
    // A grain the lamp switched in is neither day nor night: it is worked out from its own samples, each by itself
    // (`switchedGrains`), which is what its lit and its dark part come to, weighted by their readings.
    const switched =
      grainSeconds === 0
        ? []
        : switchedGrains(covered, grainSeconds, (at, time) => litOf(readingsOf(at, halfOf(at, time))), device.reportsDay || plugDay !== null);
    const split =
      switched.length === 0 || switched.length > MAX_SWITCHED_GRAINS
        ? new Map<number, WorkedOut>()
        : workedOutBy(await this.samplesIn(deviceId, inputs, switched), { ...window, stepSeconds: grainSeconds }, deficitOf);
    const worked = workedOutBy(covered, window, (at, time) => split.get(time + grainSeconds * 500)?.mean ?? deficitOf(at, time), grainSeconds);
    const extremesAt = (name: Metric, instant: string): Extremes | null => {
      const field = fieldOfMetric(name);
      if (field !== null) return extremes.get(field)?.get(instant) ?? null;
      if (name === 'vpd') return worked.get(Date.parse(instant)) ?? null;

      // What is worked out from one reading alone rises and falls with it, so its extremes are that reading's.
      const end = (which: keyof Extremes) =>
        computedValue(
          name,
          readingsOf(input => extremes.get(input)?.get(instant)?.[which] ?? null),
          device.factors,
        );
      const [min, max] = [end('min'), end('max')];
      return min === null || max === null ? null : { min, max };
    };
    // A window no reading of the store's is left of - a day kept as its mean - has that mean to go by and no more.
    const computedAtWindow = (name: Metric, instant: string): number | null => {
      const known = name === 'vpd' ? worked.get(Date.parse(instant)) : undefined;
      if (known) return rounded(known.mean, name);

      const middle = Date.parse(instant) - window.stepSeconds * 500;
      return computedValue(
        name,
        readingsOf(
          input => valueAt(input, instant),
          halfOf(() => null, middle),
        ),
        device.factors,
      );
    };

    return {
      deviceId,
      startsAt: window.startsAt.toISOString(),
      endsAt: window.endsAt.toISOString(),
      stepSeconds: window.stepSeconds,
      metrics: request.metrics.map(name => {
        const field = fieldOfMetric(name);
        const at = (instant: string) => (field === null ? computedAtWindow(name, instant) : valueAt(field, instant));
        // A metric the device has no sensor for is answered as the empty series
        // it is, rather than as whatever the store kept before the sensor came
        // out - a panel is built from the points, and a chart of nothing is the
        // honest one.
        if (reportsNoSensor(device.hardware, name)) return { metric: name, points: pointsOf(grid.instants, () => null) };

        return {
          metric: name,
          points: grid.instants.map(instant => {
            const value = at(instant);
            const range = value === null || !request.extremes ? null : extremesAt(name, instant);
            // Left out where the window held one figure and the mean is that figure; never bent towards the mean.
            return { measuredAt: instant, value, ...(range && (range.max > range.min || range.min !== value) ? range : {}) };
          }),
        };
      }),
      outputs: outputs.map(name => ({
        output: name,
        points: pointsOf(grid.instants, instant => valueAt(fieldOfOutputMetric(name), instant)),
      })),
    };
  }

  /**
   * The same window, with the outputs answered as the states they are.
   *
   * Two reads rather than one, and they run together. The second costs a scan of
   * the outputs alone and comes back with as many rows as the device switched
   * something, so a season of one lamp is a few hundred rows where the curve
   * beside it is a few hundred windows - the promise that a long range costs
   * what a short one costs still holds.
   */
  public async history(deviceId: string, request: SeriesRequest, figures = false): Promise<DeviceHistory> {
    const outputs = request.outputs ?? [];
    // The fan's own day is read in the same scan as its output, so a chart of an AIR is shaded by its night.
    const extra = outputs.includes('fan') ? [DAY_FIELD] : [];
    // At the step the series settles on, so an output's figures stand under the reading of the same window.
    const stepSeconds = stepFor(request.startsAt, request.endsAt, request.stepSeconds);
    // Within three days an AIR's own day, and within a week and a day the lamp's switchings, are read at the device's
    // own rhythm, so a lamp's stretch is its samples' to the minute and the same on every zoom: read at the step, a
    // day said "06:00 bis 18:03" and a month "06:00 bis 18:05" of a lamp that ran from 06:02 to 18:02. A read of its
    // own beside the others, of one field or two: 25 ms over a day and 67 ms over three, at a sample every 5 s.
    const width = request.endsAt.getTime() - request.startsAt.getTime();
    const fine = width <= MAX_SAMPLED_SECONDS * 1000;
    const lamp = outputs.filter(output => output === 'light' && width <= LAMP_SAMPLED_SECONDS * 1000);
    const [series, coarse, sampled, lastSampleAt, counts] = await Promise.all([
      this.series(deviceId, request),
      this.switchingsOf(
        deviceId,
        outputs.filter(output => !lamp.includes(output)),
        request,
        fine ? [] : extra,
        switchingGrainFor(stepSeconds),
      ),
      this.switchingsOf(deviceId, lamp, request, fine ? extra : [], MIN_STEP_SECONDS),
      this.newestSampleIn(deviceId, outputs, request),
      figures ? this.countsOf(deviceId, outputs, { startsAt: request.startsAt, endsAt: request.endsAt, stepSeconds }) : null,
    ]);
    const switchings = new Map([...coarse, ...sampled]);
    // A device is heard in a window any of its fields has a point in. Where those windows leave a silence - by the
    // interval the device was keeping there, which its samples per window say (`quietLimits`) - the samples either
    // side of it say when it began and ended (`edgesAround`); a device without one is asked nothing.
    const window = { startsAt: request.startsAt, endsAt: request.endsAt, stepSeconds };
    const heard = new Set(
      [...series.metrics, ...series.outputs].flatMap(row => row.points.flatMap(point => (point.value === null ? [] : [point.measuredAt]))),
    );
    const samples = counts ? samplesOf(counts) : null;
    const stamps = [...heard].map(instant => Date.parse(instant)).sort((one, other) => one - other);
    const asked = figures
      ? edgesAround(
          stamps,
          window,
          quietLimits(
            stamps,
            stepSeconds * 1000,
            stamps.map(stamp => samples?.get(stamp)),
          ),
        )
      : [];
    const edges = asked.length === 0 || asked.length > MAX_EDGES ? null : edgesOf(await this.read(edgesQuery(this.bucket, deviceId, asked)), asked);
    const days = switchings.get(DAY_FIELD) ?? [];

    return {
      series,
      outputs: outputs.map(output => ({
        output,
        switchings: switchings.get(fieldOfOutputMetric(output)) ?? [],
        ...(counts
          ? {
              figures: figuresOf(
                series.outputs.find(one => one.output === output)?.points ?? [],
                counts.get(fieldOfOutputMetric(output)),
                OUTPUT_LEVEL[output] === undefined,
              ),
            }
          : {}),
      })),
      lastSampleAt,
      ...(edges ? { edges } : {}),
      ...(samples ? { samples } : {}),
      ...(days.length > 0 ? { days } : {}),
    };
  }

  /** How many samples every drawn window holds of each output, and in how many it ran, by the field it is stored under. A window of no width holds none. */
  private async countsOf(deviceId: string, outputs: readonly OutputMetric[], window: FluxWindow): Promise<Map<string, Map<string, OutputCount>>> {
    if (outputs.length === 0 || window.endsAt <= window.startsAt || window.stepSeconds <= 0) return new Map();

    const counted = outputs.filter(output => OUTPUT_LEVEL[output] !== undefined).map(fieldOfOutputMetric);
    return countsByField(await this.read(countsQuery(this.bucket, deviceId, outputs.map(fieldOfOutputMetric), counted, window)));
  }

  /**
   * One stored metric over a window for several devices, keyed by device: the
   * points a sparkline draws. A device that wrote nothing in the window has no
   * entry rather than an empty one.
   *
   * One read per device, side by side, and not one for the set. A set has to
   * be named with `contains()`, which the store does not push down: it then
   * reads every point every device on the install wrote in the window and
   * throws away all but these - on a home of six devices that was 1.8 s of the
   * 1.85 s the whole answer took. An `or` of equalities would be pushed down,
   * but fails as too deeply nested once the set is long. A tag equality per
   * device answers from the index, and the reads run at once.
   */
  public async trends(
    deviceIds: readonly string[],
    metric: Metric,
    window: Omit<SeriesRequest, 'metrics' | 'outputs'>,
  ): Promise<Map<string, SeriesPoint[]>> {
    const field = fieldOfMetric(metric);
    if (deviceIds.length === 0 || field === null) return new Map();

    const stepSeconds = stepFor(window.startsAt, window.endsAt, window.stepSeconds);
    const reads = await Promise.all(
      deviceIds.map(async deviceId => [deviceId, await this.read(seriesQuery(this.bucket, deviceId, [field], { ...window, stepSeconds }))] as const),
    );

    return new Map(
      reads
        .filter(([, rows]) => rows.length > 0)
        .map(([deviceId, rows]) => {
          const grid = gridOf(rows);
          return [deviceId, pointsOf(grid.instants, instant => grid.valuesByField.get(field)?.get(instant) ?? null)];
        }),
    );
  }

  /** One metric over a window, which is what an engine asks for rather than a whole answer. */
  public async points(deviceId: string, metric: Metric, window: Omit<SeriesRequest, 'metrics' | 'outputs'>): Promise<SeriesPoint[]> {
    const { metrics } = await this.series(deviceId, { ...window, metrics: [metric] });
    return metrics[0].points;
  }

  /**
   * Every raw sample of some metrics over a few short stretches, by metric and
   * oldest first: what a mean cannot say - the instant a reading crossed a
   * line. A metric worked out from others has none, and neither has a stretch
   * whose samples were summarised away.
   */
  public async rawSamples(deviceId: string, metrics: readonly Metric[], stretches: readonly TimeWindow[]): Promise<Map<Metric, SeriesPoint[]>> {
    const fields = metrics.flatMap(name => fieldOfMetric(name) ?? []);
    const samples = new Map<Metric, SeriesPoint[]>();
    if (fields.length === 0 || stretches.length === 0) return samples;

    for (const row of await this.samplesIn(deviceId, fields, stretches)) {
      const name = row._field ? metricOfField(row._field) : null;
      const value = finiteOrNull(row._value);
      if (!name || !row._time || value === null || isSentinel(row._field!, value)) continue;
      const points = samples.get(name) ?? [];
      points.push({ measuredAt: row._time, value });
      samples.set(name, points);
    }
    for (const points of samples.values()) points.sort((one, other) => Date.parse(one.measuredAt) - Date.parse(other.measuredAt));
    return samples;
  }

  /** The same, for an output: what an alarm on one reads back after a restart. */
  public async outputPoints(deviceId: string, output: OutputMetric, window: Omit<SeriesRequest, 'metrics' | 'outputs'>): Promise<SeriesPoint[]> {
    const { outputs } = await this.series(deviceId, { ...window, metrics: [], outputs: [output] });
    return outputs[0].points;
  }

  /**
   * When each of several devices last wrote anything, each counted only from
   * the instant its caller named, keyed by device.
   *
   * A device that wrote nothing since its instant is absent from `spokeAt`
   * rather than carried as a null, because "nothing since then" and "nothing
   * ever" are the same answer to the caller: the instant it already has stands.
   * A device the store did not answer for is a different fact and is named in
   * `unread`, because the caller's question is whether a device has fallen
   * silent, and a store that could not be asked is not evidence that it has.
   *
   * The reads are one per device and not one for the set, for the reason
   * `newestSampleQuery` gives. A few at a time, because the caller is a
   * loop over a whole fleet and a fleet's worth of reads one after another is a
   * pass that takes longer than the interval between passes; and under a budget,
   * because the loop this serves protects every device on the install and must
   * come round again even on the day the store is the thing that is ill.
   */
  public async newestSamplesOf(asked: readonly DeviceSince[], budgetMs: number = NEWEST_SAMPLES_BUDGET_MS): Promise<NewestSamples> {
    const spokeAt = new Map<string, Date>();
    const unread = new Set<string>();
    if (asked.length === 0) return { spokeAt, unread };

    const queue = [...asked];
    const until = Date.now() + budgetMs;
    let firstRefusal: unknown = null;

    // One timer for the whole call, which every lane races its read against.
    // The client's own timeout is a socket timeout and only fires on a
    // connection that has gone quiet, so a store that answers slowly rather
    // than not at all can hold a read open for as long as it likes; this is
    // what makes the budget a promise rather than an intention.
    let expire: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<null>(resolve => {
      expire = setTimeout(() => resolve(null), Math.max(0, until - Date.now()));
    });

    const lane = async (): Promise<void> => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        // Out of time: the rest are unasked rather than answered, and the pass
        // goes on with what it has.
        if (Date.now() >= until) {
          unread.add(next.deviceId);
          continue;
        }

        // The read is made unable to reject before it is raced. Past the
        // deadline nobody is waiting for it any more, and a rejection with no
        // caller left would reach the handler in `main.ts`, which ends the
        // process - one slow store taking the whole API down with it.
        const read = this.newestSampleAt(next.deviceId, next.since).then(
          at => ({ at }),
          (error: unknown) => {
            firstRefusal ??= error;
            return null;
          },
        );

        const answer = await Promise.race([read, expired]);
        if (!answer) unread.add(next.deviceId);
        else if (answer.at) spokeAt.set(next.deviceId, answer.at);
      }
    };

    try {
      await Promise.all(Array.from({ length: Math.min(NEWEST_SAMPLE_LANES, queue.length) }, lane));
    } finally {
      clearTimeout(expire);
    }

    // One line for the pass rather than one per device: a store that is down
    // refuses every read, and a fleet's worth of identical lines buries the
    // count, which is the part worth reading.
    if (unread.size > 0)
      logger.warn(`The store did not say when ${unread.size} of ${asked.length} devices last wrote: ${firstRefusal ?? 'out of time'}`);

    return { spokeAt, unread };
  }

  /** The newest raw sample one device wrote from an instant on, up to another or to the present, whatever field it was of. */
  private async newestSampleAt(deviceId: string, startsAt: Date, endsAt?: Date): Promise<Date | null> {
    const instants = instantsOf(await this.read(newestSampleQuery(this.bucket, deviceId, startsAt, endsAt)));
    return instants.length === 0 ? null : new Date(Math.max(...instants));
  }

  /**
   * The oldest raw sample a device has that is older than an instant, which is
   * where the retention sweep picks up. Null is "nothing that old is left",
   * which is how a device that has been swept says it is done.
   */
  public async oldestSampleBefore(deviceId: string, before: Date, from: Date | null = null): Promise<Date | null> {
    const instants = instantsOf(await this.read(oldestSampleQuery(this.bucket, deviceId, before, from)));
    return instants.length > 0 ? new Date(Math.min(...instants)) : null;
  }

  /**
   * The last sample a device wrote before a window and the first after it, each within the stretch it stood where the
   * window is read: where a silence across the whole window began, and where it ended - null where it has not.
   */
  public async samplesAround(deviceId: string, window: TimeWindow, stood: TimeWindow): Promise<{ before: Date | null; after: Date | null }> {
    const [before, after] = await Promise.all([
      stood.startsAt < window.startsAt ? this.newestSampleAt(deviceId, stood.startsAt, window.startsAt) : null,
      window.endsAt < stood.endsAt ? this.oldestSampleBefore(deviceId, stood.endsAt, window.endsAt) : null,
    ]);
    return { before, after };
  }

  /** How often a device's CO2 valve opened over a stretch (see `valveOpeningsQuery`); nought where it never reported one. */
  public async valveOpenings(deviceId: string, window: TimeWindow): Promise<number> {
    const rows = await this.read(valveOpeningsQuery(this.bucket, deviceId, window));
    return rows.reduce((sum, row) => sum + (finiteOrNull(row._value) ?? 0), 0);
  }

  /**
   * A stretch of a device's raw samples, read back as one figure a day. The
   * points are answered rather than written so that the sweep decides what to do
   * with them - and so that the arithmetic can be looked at without a store.
   */
  public async dailySummariesOf(deviceId: string, window: TimeWindow): Promise<DailySummary[]> {
    return dailySummariesOf(await this.read(dailyMeanQuery(this.bucket, deviceId, window)));
  }

  /**
   * The summaries, stored. They carry the same tag and the same field names as
   * the samples they stand for, so a read of them needs to know nothing but the
   * measurement they are in - and writing the same day twice replaces it, which
   * is what makes a sweep that is interrupted safe to run again.
   */
  public async writeDailySummaries(deviceId: string, summaries: readonly DailySummary[]): Promise<void> {
    if (summaries.length === 0) return;

    const writeApi = this.writer(deviceId);

    for (const day of summaries) {
      const point = new Point(SUMMARY_MEASUREMENT);
      for (const [field, value] of Object.entries(day.fields)) point.floatField(field, value);
      point.timestamp(day.at);
      writeApi.writePoint(point);
    }

    // Unlike a lost sample, a failure here has to reach the caller: the sweep
    // deletes what it has summarised, and deleting after a write that did not
    // happen is how a year of somebody's readings would go missing.
    await writeApi.close();
  }

  /**
   * The raw samples of a stretch, dropped. Only `status` - the summaries just
   * written are a measurement of their own and this must not take them with it.
   *
   * The client package has no delete API, so this is the HTTP one it would call.
   * The range is closed at the start and open at the end, which is what the
   * store does with it, so a chunk that ends where the next begins drops each
   * point exactly once.
   */
  public async dropRawSamples(deviceId: string, startsAt: Date, endsAt: Date): Promise<void> {
    const url = new URL('/api/v2/delete', this.config.url);
    url.searchParams.set('org', this.config.org!);
    url.searchParams.set('bucket', this.bucket);

    const answer = await fetch(url, {
      method: 'POST',
      headers: { authorization: `Token ${this.config.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ start: startsAt.toISOString(), stop: endsAt.toISOString(), predicate: rawSamplePredicate(deviceId) }),
    });

    if (!answer.ok) throw new Error(`The store refused to drop ${deviceId}'s raw samples: ${answer.status} ${await answer.text()}`);
  }

  /**
   * Every point a device wrote inside a stretch, dropped - its raw samples and
   * the daily summaries made of them alike. What a deleted account's devices
   * measured for it goes this way; a summary standing for a day the stretch
   * only touches goes with it, because it speaks for that day's readings.
   */
  public async dropEverySample(deviceId: string, startsAt: Date, endsAt: Date): Promise<void> {
    const url = new URL('/api/v2/delete', this.config.url);
    url.searchParams.set('org', this.config.org!);
    url.searchParams.set('bucket', this.bucket);

    const answer = await fetch(url, {
      method: 'POST',
      headers: { authorization: `Token ${this.config.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ start: startsAt.toISOString(), stop: endsAt.toISOString(), predicate: everySamplePredicate(deviceId) }),
    });

    if (!answer.ok) throw new Error(`The store refused to drop ${deviceId}'s samples: ${answer.status} ${await answer.text()}`);
  }

  // Org and bucket are required environment - without them there is no
  // database to write to or read from at all.
  private get bucket(): string {
    return this.config.bucket!;
  }

  private writer(deviceId: string): WriteApi {
    const writeApi = this.influx.getWriteApi(this.config.org!, this.bucket, 'ns');
    writeApi.useDefaultTags({ device_id: deviceId });
    return writeApi;
  }

  private read(query: string): Promise<FluxRow[]> {
    return this.influx.getQueryApi(this.config.org!).collectRows<FluxRow>(query);
  }

  /**
   * The newest raw sample the device wrote inside the window, which is how far a
   * lane may be drawn. `last()` answers one row per field, so the latest of them
   * is the last thing the device said about anything - the question is about the
   * device and not about one of its fields, and a lane whose own field fell
   * silent first is cut by its own points anyway.
   *
   * Only a caller that asked about an output pays for it. Nothing else reads it,
   * so a chart of the climate alone is the read it always was.
   */
  private async newestSampleIn(deviceId: string, outputs: readonly OutputMetric[], window: TimeWindow): Promise<string | null> {
    if (outputs.length === 0 || window.endsAt <= window.startsAt) return null;
    return (await this.newestSampleAt(deviceId, window.startsAt, window.endsAt))?.toISOString() ?? null;
  }

  /** The switchings of the outputs that were asked for, by the field they are stored under. A window of no width holds none. */
  private async switchingsOf(
    deviceId: string,
    outputs: readonly OutputMetric[],
    window: TimeWindow,
    extra: readonly string[] = [],
    grainSeconds?: number,
  ): Promise<Map<string, OutputSwitching[]>> {
    const fields = [...new Set([...outputs.map(fieldOfOutputMetric), ...extra])];
    if (fields.length === 0 || window.endsAt <= window.startsAt) return new Map();

    return switchingsByField(await this.read(switchingsQuery(this.bucket, deviceId, fields, window, grainSeconds)));
  }

  /** Every sample of some fields over several stretches, a few scripts of them side by side. */
  private async samplesIn(deviceId: string, fields: readonly string[], stretches: readonly TimeWindow[]): Promise<FluxRow[]> {
    const scripts = Array.from({ length: Math.ceil(stretches.length / STRETCHES_A_SCRIPT) }, (_, index) =>
      stretches.slice(index * STRETCHES_A_SCRIPT, (index + 1) * STRETCHES_A_SCRIPT),
    );
    return (await Promise.all(scripts.map(some => this.read(samplesInQuery(this.bucket, deviceId, fields, some))))).flat();
  }

  /** A device's own VPD offsets, lux factor and hardware report, and a plug's day; the defaults for a device that is no longer there. */
  private async selfOf(deviceId: string): Promise<DeviceSelf> {
    const device = await this.devices
      .findOne(
        { id: deviceId },
        { type: 1, spaceId: 1, settings: 1, 'state.hardware': 1, 'configuration.usedaynight': 1, 'configuration.daynight': 1 },
      )
      .lean();
    if (!device) return UNKNOWN_DEVICE;

    const plug = device.type === 'plug' ? { schedule: plugScheduleOf(device.type, device.configuration), spaceId: device.spaceId ?? null } : null;
    return { factors: device.settings, hardware: device.state?.hardware ?? {}, plug, reportsDay: device.type === 'fan' };
  }

  /**
   * Which half of the day a smart plug was in, for the leaf offset of its VPD
   * (ADR 0006). A plug has no lamp and says nothing of its day, so its own
   * schedule decides where it keeps one, exactly as its firmware does; else the
   * stills of the cameras where it stands, colour by day and grey by night;
   * else nothing, which is the night's offset as before. Null for every other
   * device, whose half is read off its lamp.
   */
  private async plugDayIn(device: DeviceSelf, window: FluxWindow): Promise<DayAt | null> {
    const schedule = device.plug?.schedule;
    if (schedule) return at => isDayAt(schedule, utcSecondsOf(at));

    const spaceId = device.plug?.spaceId;
    return spaceId && this.daylight ? this.daylight.dayIn(spaceId, window) : null;
  }

  /** The same at the one instant a live reading was taken at. */
  private async plugDayAt(device: DeviceSelf, at: Date | null): Promise<boolean | null> {
    if (!device.plug || !at) return null;

    const dayAt = await this.plugDayIn(device, { startsAt: at, endsAt: at, stepSeconds: 1 });
    return dayAt ? dayAt(at.getTime()) : null;
  }
}

/**
 * How old a computed value is: as old as the stalest reading it was built from.
 * A VPD from a fresh temperature and an hour-old humidity is an hour old.
 */
const computedAt = (name: 'vpd' | 'ppfd', latest: Map<string, { measuredAt: Date }>): Date | null => {
  const inputs = name === 'vpd' ? (['temperature', 'humidity'] as const) : (['lux'] as const);
  const instants = inputs.map(input => latest.get(fieldOfMetric(input) as string)?.measuredAt).filter((at): at is Date => at != null);

  return instants.length === inputs.length ? new Date(Math.min(...instants.map(at => at.getTime()))) : null;
};

/** What a reading's own flag says, where it carries one: a sample's is 0 or 1, a grain's the share of it that was day. */
const saidOf = (value: number | null): boolean | null => (value === null ? null : value > 0.5);

/**
 * How many stretches of samples one script reads, the scripts side by side. It costs about a millisecond a
 * stretch however they are bundled: the 238 grains a lamp switched in over four months, at a sample every five
 * seconds, were read in 232 ms - after the grains' own 200 ms, since they say which those are.
 */
const STRETCHES_A_SCRIPT = 60;

/** How many samples the device wrote in each drawn window: the most any one of its fields counted there. */
const samplesOf = (counts: ReadonlyMap<string, ReadonlyMap<string, OutputCount>>): Map<number, number> => {
  const samples = new Map<number, number>();
  for (const windows of counts.values()) {
    for (const [instant, { heard }] of windows) samples.set(Date.parse(instant), Math.max(heard, samples.get(Date.parse(instant)) ?? 0));
  }
  return samples;
};

/** As many edges of silences as one script asks about; a device slower than its step, silent between any two points, is asked none. */
const MAX_EDGES = 120;

/** A safety net: a flag flapping all season must not become a read of everything; such a read keeps its grains whole. */
const MAX_SWITCHED_GRAINS = 1500;

/** A computed figure as it goes out: what the sensors behind it can say, and no more. */
const rounded = (value: number, name: Metric): number => Number(value.toFixed(METRIC_DECIMALS[name]));

/** A field a device writes as 1 or 0, read back as the flag it is. Absent is null, not false. */
const flag = (latest: Map<string, { value: number }>, field: string): boolean | null => {
  const reading = latest.get(field);
  return reading ? reading.value > 0 : null;
};
