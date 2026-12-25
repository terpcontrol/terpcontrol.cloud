import { Inject, Injectable, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { SeriesPoint } from '@fg2/shared-types/v1';
import { growOriginOf } from '@fg2/shared-types/v1-schemas';
import { CameraStay, placesOf } from '@common/v1/camera-placements';
import { stoodIn } from '@common/v1/device-placements';
import { isCut, livedStays, seenGrows } from '@common/v1/grow-sight';
import { Span } from '@common/v1/range';
import { MODEL_V1 } from '@database/models';
import { CameraDocument } from '@database/schemas/v1/cameras.schema';
import { EntryDocument } from '@database/schemas/v1/entries.schema';
import { GrowDocument } from '@database/schemas/v1/grows.schema';
import { StoredDevice } from '@database/schemas/v1/devices.schema';
import { MembershipDocument } from '@database/schemas/v1/memberships.schema';
import { SpaceDocument } from '@database/schemas/v1/spaces.schema';
import { logger } from '@utils/logger';
import { GrowStay, growStaysOf, PhaseStay, phaseStaysOf } from '../grow/grow-phases';
import { spacesDuring } from '../grow/grow-places';
import { steeringOf } from '../timeline/timeline-window';
import { SERIES_READER, SeriesReader } from './series-reader';

/**
 * What a composed film knows beyond its frames: which day of the grow each one
 * is, how the tent was kept while they were taken, what somebody wrote, and
 * when the light was off.
 *
 * All four are read once per render rather than per frame - a film of a week is
 * a few thousand frames and four queries. Every one of them may come back
 * empty: a camera on a balcony has no controller, a tent has no grow in it, a
 * span holds no diary line. An overlay with nothing to draw draws nothing, and
 * the render goes on - a person asked for a film, not for a reason.
 */

/** A caption, and the instant it belongs to; the frames around it carry it. */
interface TimelapseCaption {
  at: Date;
  text: string;
}

export interface TimelapseContext {
  /** Where the grow these frames are of begins (`growOriginOf`), its day 1; null where no grow stood here. */
  growOrigin: Date | null;
  temperature: SeriesPoint[];
  humidity: SeriesPoint[];
  /** The light output over the span, which is what says a frame was taken in the dark. */
  light: SeriesPoint[];
  captions: TimelapseCaption[];
  /** The language the camera's owner last used the app in; English where none is known. */
  language?: string;
  /** The owner's zone, whose midnights a grow's days change at; UTC where none is known. */
  zone?: string | null;
}

/** The least a light value speaks for on either side: a short outage in the night leaves the pictures of it dark. */
const LIGHT_REACH_MS = 60 * 60 * 1000;

/** Enough points for a curve a thumb-sized chart can draw, whatever the span. */
const CURVE_POINTS = 240;

/** Which curves of a span are read; `orFail` says that none is worse than no film, for a store that does not answer. */
interface CurveWants {
  climate: boolean;
  light: boolean;
  orFail?: boolean;
}

/** No more than this many lines are drawn; a busy week would otherwise be nothing but captions. */
const MAX_CAPTIONS = 60;

@Injectable()
export class TimelapseContextService {
  constructor(
    @InjectModel(MODEL_V1.grow) private readonly grows: Model<GrowDocument>,
    @InjectModel(MODEL_V1.entry) private readonly entries: Model<EntryDocument>,
    @InjectModel(MODEL_V1.device) private readonly devices: Model<StoredDevice>,
    @InjectModel(MODEL_V1.space) private readonly spaces: Model<SpaceDocument>,
    @InjectModel(MODEL_V1.membership) private readonly memberships: Model<MembershipDocument>,
    @Optional() @Inject(SERIES_READER) private readonly series: SeriesReader | null,
  ) {}

  /**
   * Everything the overlays of one render draw from. What is not asked for is
   * not read, so a plain film costs nothing here - except the light, which a
   * render reads whenever the dark frames are to be left out. `stays` is when
   * the camera stood where the film shows, inside the span asked for.
   */
  public async contextFor(
    camera: Pick<CameraDocument, 'deviceId'>,
    stays: readonly CameraStay[],
    span: Span,
    wants: CurveWants & { dayCounter: boolean; captions: boolean },
  ): Promise<TimelapseContext & { lightReachMs: number }> {
    const grow = wants.dayCounter || wants.captions ? await this.growIn(placesOf(stays), span) : null;
    const [climate, captions] = await Promise.all([
      this.climateOf(camera, stays, span, wants),
      wants.captions ? this.captionsOf(grow, stays, span) : Promise.resolve([]),
    ]);

    return {
      growOrigin: grow ? growOriginOf(grow) : null,
      ...climate,
      lightReachMs: Math.max(2 * stepSecondsOf(span) * 1000, LIGHT_REACH_MS),
      captions,
    };
  }

  /**
   * A film of a whole grow becomes that grow's film: the public diary shows
   * "Der ganze Grow als Film" from `filmMediaId`, and nothing ever set it, so a
   * grower who rendered one in HD found it only on the camera page. Whose film
   * it is, is said by where it begins: two grows may have shared the place.
   */
  public async attachGrowFilm(stays: readonly CameraStay[], span: Span, mediaId: string): Promise<void> {
    const grow = (await this.growsIn(placesOf(stays), span)).find(one => beginsAt(one, span.startsAt));
    if (!grow) return;

    // A film that runs on past what the grow's owner may see of a place it shows is the place's and not the grow's.
    // The place is asked of the stored stay: one nothing is seen of names none.
    const [seen] = await seenGrows({ spaces: this.spaces, memberships: this.memberships }, [grow], null);
    const pastSight = seen.placements.some(
      (stay, index) => isCut(stay) && stays.some(filmed => filmed.spaceId === grow.placements[index].spaceId && filmed.endsAt > stay.seenUntil!),
    );
    if (pastSight) return;

    await this.grows.updateOne({ id: grow.id }, { $set: { filmMediaId: mediaId } });
  }

  /** Of the places a camera stood in over a grow's or a phase's span, those that grow stood in; all where none begins there. */
  public async placesOfGrow(places: readonly (string | null)[], span: Span): Promise<(string | null)[]> {
    const grow = begunAt(await this.growsIn(places, span), span.startsAt);
    if (!grow) return [...places];

    const stood = spacesDuring(grow, span.startsAt, span.endsAt);
    return places.filter(spaceId => spaceId !== null && stood.includes(spaceId));
  }

  /** When grows stood in a place, stay by stay; one still there has no end. */
  public async growStaysIn(spaceId: string): Promise<{ startsAt: Date; endsAt: Date | null }[]> {
    const grows = await this.grows
      .find({ 'placements.spaceId': spaceId }, { id: 1, placements: 1, endedAt: 1 })
      .lean<Pick<GrowDocument, 'placements' | 'endedAt'>[]>();

    return grows
      .flatMap(livedStays)
      .filter(stay => stay.spaceId === spaceId)
      .map(({ startedAt, endedAt }) => ({ startsAt: startedAt, endsAt: endedAt }));
  }

  /** The phases grows went through in a place, each as far as the grow stood there. */
  public async phasesIn(spaceId: string, now: Date): Promise<PhaseStay[]> {
    const grows = await this.grows.find({ 'placements.spaceId': spaceId }).lean<GrowDocument[]>();
    return grows.flatMap(grow => phaseStaysOf(grow, now)).filter(stay => stay.spaceId === spaceId);
  }

  /** The grows that stood in a place, each as far as it stood there. */
  public async wholeGrowsIn(spaceId: string, now: Date): Promise<GrowStay[]> {
    const grows = await this.grows.find({ 'placements.spaceId': spaceId }).lean<GrowDocument[]>();
    return grows.flatMap(grow => growStaysOf(grow, now)).filter(stay => stay.spaceId === spaceId);
  }

  /**
   * The grow the frames are of: the one that, or a phase of which, begins where
   * the film does, else the last begun of those that stood where it shows.
   */
  private async growIn(places: readonly (string | null)[], span: Span): Promise<GrowDocument | null> {
    const grows = await this.growsIn(places, span);
    return begunAt(grows, span.startsAt) ?? grows[0] ?? null;
  }

  /** The grows that stood in these places while the frames were taken, the last begun first. */
  private async growsIn(places: readonly (string | null)[], span: Span): Promise<GrowDocument[]> {
    const spaceIds = places.filter(spaceId => spaceId !== null);
    if (spaceIds.length === 0) return [];

    const candidates = await this.grows
      .find({ 'placements.spaceId': { $in: spaceIds } })
      .sort({ startedAt: -1 })
      .limit(10)
      .lean<GrowDocument[]>();

    return candidates.filter(grow => spacesDuring(grow, span.startsAt, span.endsAt).some(spaceId => spaceId !== null && spaceIds.includes(spaceId)));
  }

  /**
   * The temperature, the humidity and the light of the span, stay by stay: from
   * the device the camera hangs off where that stood in the place too, otherwise
   * from the one that steers the place.
   */
  private async climateOf(
    camera: Pick<CameraDocument, 'deviceId'>,
    stays: readonly CameraStay[],
    span: Span,
    wants: CurveWants,
  ): Promise<Pick<TimelapseContext, 'temperature' | 'humidity' | 'light'>> {
    const { series } = this;
    if (!series || (!wants.climate && !wants.light)) return { temperature: [], humidity: [], light: [] };

    const parts = await Promise.all(stays.map(stay => this.climateDuring(series, camera, stay, stepSecondsOf(span), wants)));

    return {
      temperature: parts.flatMap(part => part.temperature),
      humidity: parts.flatMap(part => part.humidity),
      light: parts.flatMap(part => part.light),
    };
  }

  private async climateDuring(
    series: SeriesReader,
    camera: Pick<CameraDocument, 'deviceId'>,
    during: CameraStay,
    stepSeconds: number,
    { climate, light, orFail }: CurveWants,
  ): Promise<Pick<TimelapseContext, 'temperature' | 'humidity' | 'light'>> {
    const empty = { temperature: [], humidity: [], light: [] };
    const source = await this.sourceOf(camera, during);
    if (source === null) return empty;
    const { deviceId, stay } = source;

    try {
      const answer = await series.series(deviceId, {
        metrics: climate ? ['temperature', 'humidity'] : [],
        outputs: light ? ['light'] : [],
        startsAt: stay.startsAt,
        endsAt: stay.endsAt,
        stepSeconds,
      });

      return {
        temperature: answer.metrics.find(series => series.metric === 'temperature')?.points ?? [],
        humidity: answer.metrics.find(series => series.metric === 'humidity')?.points ?? [],
        light: answer.outputs.find(series => series.output === 'light')?.points ?? [],
      };
    } catch (e) {
      if (orFail) throw e;
      // A film is worth more than its curve: a store that will not answer costs
      // the overlay and not the render.
      logger.error(`No climate for a timelapse of device ${deviceId}: ${e}`);
      return empty;
    }
  }

  /**
   * The device a stay of the camera is told by, over the part of it that device
   * stood there: the one it hangs off, else the one whose readings the place's
   * own curves are (`steeringOf`), else the first claimed. In no place it is
   * the one it hangs off, wherever that is.
   */
  private async sourceOf(camera: Pick<CameraDocument, 'deviceId'>, during: CameraStay): Promise<{ deviceId: string; stay: Span } | null> {
    const stood = during.spaceId === null ? [] : await stoodIn(this.devices, [during.spaceId], during, { type: 1, configuration: 1 });
    const steering = steeringOf(stood.map(one => one.device));
    const source = stood.find(one => one.device.id === camera.deviceId) ?? stood.find(one => one.device.id === steering?.id) ?? stood[0];
    if (source) return { deviceId: source.device.id, stay: source.stay };

    return during.spaceId === null && camera.deviceId ? { deviceId: camera.deviceId, stay: during } : null;
  }

  /**
   * The lines somebody wrote in the span. A device's line carries a message key
   * rather than words - the translations are the client's - so only what a
   * person typed becomes a caption.
   */
  private async captionsOf(grow: GrowDocument | null, stays: readonly CameraStay[], span: Span): Promise<TimelapseCaption[]> {
    const here = stays.flatMap(({ spaceId, startsAt, endsAt }) => (spaceId ? [{ spaceId, occurredAt: { $gte: startsAt, $lte: endsAt } }] : []));
    if (!grow && here.length === 0) return [];

    const of = grow ? { growId: grow.id, occurredAt: { $gte: span.startsAt, $lte: span.endsAt } } : { $or: here };
    const rows = await this.entries
      .find({ ...of, text: { $ne: null } })
      .sort({ occurredAt: 1 })
      .limit(MAX_CAPTIONS)
      .lean<EntryDocument[]>();

    return rows.flatMap(entry => (entry.text ? [{ at: entry.occurredAt, text: entry.text }] : []));
  }
}

/** Of the grows a film may be of, the one that, or a phase of which, begins where the film does. */
const begunAt = (grows: readonly GrowDocument[], at: Date): GrowDocument | undefined =>
  grows.find(grow => beginsAt(grow, at)) ?? grows.find(grow => grow.phases.some(phase => phase.startedAt.getTime() === at.getTime()));

/** How far apart the readings of a span are asked for. */
const stepSecondsOf = (span: Span): number => Math.max(Math.round((span.endsAt.getTime() - span.startsAt.getTime()) / 1000 / CURVE_POINTS), 60);

/** Whether a grow begins at this instant: its start as it was set, or its day 1 where a phase was dated before that. */
const beginsAt = (grow: GrowDocument, at: Date): boolean =>
  grow.startedAt.getTime() === at.getTime() || growOriginOf(grow).getTime() === at.getTime();
