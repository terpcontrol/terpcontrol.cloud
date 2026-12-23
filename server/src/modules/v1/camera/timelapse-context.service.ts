import { Inject, Injectable, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { SeriesPoint } from '@fg2/shared-types/v1';
import { growOriginOf } from '@fg2/shared-types/v1-schemas';
import { stoodIn } from '@common/v1/device-placements';
import { isCut, seenGrows } from '@common/v1/grow-sight';
import { Span } from '@common/v1/range';
import { MODEL_V1 } from '@database/models';
import { CameraDocument } from '@database/schemas/v1/cameras.schema';
import { EntryDocument } from '@database/schemas/v1/entries.schema';
import { GrowDocument } from '@database/schemas/v1/grows.schema';
import { StoredDevice } from '@database/schemas/v1/devices.schema';
import { MembershipDocument } from '@database/schemas/v1/memberships.schema';
import { SpaceDocument } from '@database/schemas/v1/spaces.schema';
import { logger } from '@utils/logger';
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
   * render reads whenever the dark frames are to be left out.
   */
  public async contextFor(
    camera: Pick<CameraDocument, 'spaceId' | 'deviceId'>,
    span: Span,
    wants: { dayCounter: boolean; climate: boolean; captions: boolean; light: boolean },
  ): Promise<TimelapseContext & { lightReachMs: number }> {
    const grow = wants.dayCounter || wants.captions ? await this.growIn(camera.spaceId, span) : null;
    const [climate, captions] = await Promise.all([
      this.climateOf(camera, span, wants.climate, wants.light),
      wants.captions ? this.captionsOf(grow, camera.spaceId, span) : Promise.resolve([]),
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
  public async attachGrowFilm(camera: Pick<CameraDocument, 'spaceId'>, span: Span, mediaId: string): Promise<void> {
    const grow = (await this.growsIn(camera.spaceId, span)).find(one => beginsAt(one, span.startsAt));
    if (!grow) return;

    // A film that runs on past what the grow's owner may see of the camera's place is the place's and not the grow's.
    // The place is asked of the stored stay: one nothing is seen of names none.
    const [seen] = await seenGrows({ spaces: this.spaces, memberships: this.memberships }, [grow], null);
    const here = seen.placements.filter((_, index) => grow.placements[index].spaceId === camera.spaceId);
    if (here.some(stay => isCut(stay) && stay.seenUntil! < span.endsAt)) return;

    await this.grows.updateOne({ id: grow.id }, { $set: { filmMediaId: mediaId } });
  }

  /**
   * The grow the frames are of: the one that, or a phase of which, begins where
   * the film does, else the last begun of those that stood in this space.
   */
  private async growIn(spaceId: string | null, span: Span): Promise<GrowDocument | null> {
    const grows = await this.growsIn(spaceId, span);
    const at = span.startsAt.getTime();

    return (
      grows.find(grow => beginsAt(grow, span.startsAt)) ??
      grows.find(grow => grow.phases.some(phase => phase.startedAt.getTime() === at)) ??
      grows[0] ??
      null
    );
  }

  /** The grows that stood in this space while the frames were taken, the last begun first. */
  private async growsIn(spaceId: string | null, span: Span): Promise<GrowDocument[]> {
    if (spaceId === null) return [];

    const candidates = await this.grows.find({ 'placements.spaceId': spaceId }).sort({ startedAt: -1 }).limit(10).lean<GrowDocument[]>();

    return candidates.filter(grow => spacesDuring(grow, span.startsAt, span.endsAt).includes(spaceId));
  }

  /**
   * The temperature, the humidity and the light of the span, from the device
   * the camera hangs off, otherwise from the one that steers the place it is in.
   */
  private async climateOf(
    camera: Pick<CameraDocument, 'spaceId' | 'deviceId'>,
    span: Span,
    climate: boolean,
    light: boolean,
  ): Promise<Pick<TimelapseContext, 'temperature' | 'humidity' | 'light'>> {
    const empty = { temperature: [], humidity: [], light: [] };
    if (!this.series || (!climate && !light)) return empty;

    const source = camera.deviceId ? { deviceId: camera.deviceId, stay: span } : await this.steeringIn(camera.spaceId, span);
    if (source === null) return empty;
    const { deviceId, stay } = source;

    try {
      const answer = await this.series.series(deviceId, {
        metrics: climate ? ['temperature', 'humidity'] : [],
        outputs: light ? ['light'] : [],
        startsAt: stay.startsAt,
        endsAt: stay.endsAt,
        stepSeconds: stepSecondsOf(span),
      });

      return {
        temperature: answer.metrics.find(series => series.metric === 'temperature')?.points ?? [],
        humidity: answer.metrics.find(series => series.metric === 'humidity')?.points ?? [],
        light: answer.outputs.find(series => series.output === 'light')?.points ?? [],
      };
    } catch (e) {
      // A film is worth more than its curve: a store that will not answer costs
      // the overlay and not the render.
      logger.error(`No climate for a timelapse of device ${deviceId}: ${e}`);
      return empty;
    }
  }

  /**
   * The device whose readings the place's own curves are (`steeringOf`), over
   * the part of the span it stood there; the first claimed where none there
   * holds targets.
   */
  private async steeringIn(spaceId: string | null, span: Span): Promise<{ deviceId: string; stay: Span } | null> {
    if (spaceId === null) return null;

    const stood = await stoodIn(this.devices, [spaceId], span, { type: 1, configuration: 1 });
    const steering = steeringOf(stood.map(one => one.device));
    const source = stood.find(one => one.device.id === steering?.id) ?? stood[0];
    return source ? { deviceId: source.device.id, stay: source.stay } : null;
  }

  /**
   * The lines somebody wrote in the span. A device's line carries a message key
   * rather than words - the translations are the client's - so only what a
   * person typed becomes a caption.
   */
  private async captionsOf(grow: GrowDocument | null, spaceId: string | null, span: Span): Promise<TimelapseCaption[]> {
    const of = grow ? { growId: grow.id } : spaceId ? { spaceId } : null;
    if (of === null) return [];

    const rows = await this.entries
      .find({ ...of, occurredAt: { $gte: span.startsAt, $lte: span.endsAt }, text: { $ne: null } })
      .sort({ occurredAt: 1 })
      .limit(MAX_CAPTIONS)
      .lean<EntryDocument[]>();

    return rows.flatMap(entry => (entry.text ? [{ at: entry.occurredAt, text: entry.text }] : []));
  }
}

/** How far apart the readings of a span are asked for. */
const stepSecondsOf = (span: Span): number => Math.max(Math.round((span.endsAt.getTime() - span.startsAt.getTime()) / 1000 / CURVE_POINTS), 60);

/** Whether a grow begins at this instant: its start as it was set, or its day 1 where a phase was dated before that. */
const beginsAt = (grow: GrowDocument, at: Date): boolean =>
  grow.startedAt.getTime() === at.getTime() || growOriginOf(grow).getTime() === at.getTime();
