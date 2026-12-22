import type { mongo } from 'mongoose';
import { CameraStay, placesOf, staysOf } from '@common/v1/camera-placements';
import { MigrationContext, MigrationStep } from '../migration';

const CAMERAS = 'cameras';
const DEVICES = 'devices';
const MEDIA = 'media';

interface Placement {
  spaceId: string | null;
  startedAt: Date;
  endedAt: Date | null;
}

interface PlacedCamera {
  id: string;
  createdAt?: Date;
  deviceId?: string | null;
  spaceId?: string | null;
  removedAt?: Date | null;
  placements?: Placement[];
  state?: { firstStillAt?: Date | null };
}

interface Film {
  id: string;
  cameraId: string | null;
  kind: string;
  capturedAt: Date;
  endsAt?: Date | null;
  picturesGone?: boolean;
  filmedIn?: (string | null)[] | null;
}

/**
 * Gives every camera the record of where it stood, and every film the places
 * it shows, which is what says whose its pictures are
 * (`common/v1/camera-placements.ts`).
 *
 * Until now a camera row said only where it stands, and every picture it ever
 * took went by that. The past is known for one kind of camera: one that hangs
 * off a device goes where the device goes, and a device's moves have been on
 * record since `026-device-placements`. So where the two stand - or, for a
 * camera taken away since, stood when it was - in the same place, the camera is
 * given the device's stays from when it was made.
 *
 * Every other camera is said to have always stood where it stands, which is
 * what the app took for true until now: a stream camera moved by hand, a camera
 * whose device was changed or given up, and any move from before a device's were
 * recorded. Where it stood before is written down nowhere, so pictures from
 * before such a move stay with the place it stands in.
 *
 * A film made across a move shows both places and is for those who have both,
 * which is its owner and seldom anybody else. A stay no still was taken in is no
 * place of the film: a device given up and claimed again into the same tent
 * stood nowhere in between, and its film is still the tent's. That is said only
 * where the stills can tell - not where retention deleted them.
 *
 * Only a camera and a film without the field are touched, so a second run finds
 * nothing.
 */
export const cameraPlacements: MigrationStep = {
  name: '044-camera-placements',

  async run(context: MigrationContext): Promise<void> {
    const cameras = context.db.collection<PlacedCamera>(CAMERAS);
    const devices = context.db.collection<{ id: string; placements?: Placement[] }>(DEVICES);
    const media = context.db.collection<Film>(MEDIA);

    const cursor = cameras.find({}, { projection: { id: 1, createdAt: 1, deviceId: 1, spaceId: 1, removedAt: 1, placements: 1, state: 1 } });
    for await (const row of cursor) {
      const camera = { ...row, spaceId: row.spaceId ?? null };

      if (!camera.placements) {
        const device = camera.deviceId ? await devices.findOne({ id: camera.deviceId }, { projection: { placements: 1 } }) : null;
        const along = staysWithItsDevice(camera, device?.placements ?? [], context.at);
        camera.placements = along ?? [{ spaceId: camera.spaceId, startedAt: camera.createdAt ?? context.at, endedAt: null }];

        if (along) context.count(along.length > 1 ? 'cameras.movedWithTheirDevice' : 'cameras.whereTheirDeviceStood');
        else context.count(camera.spaceId ? 'cameras.takenAsNeverMoved' : 'cameras.standingNowhere');
        if (!context.dryRun) {
          await cameras.updateOne({ id: camera.id, placements: { $exists: false } }, { $set: { placements: camera.placements } });
        }
      }

      const films = await media
        .find(
          { cameraId: camera.id, kind: 'timelapse', filmedIn: { $exists: false } },
          { projection: { id: 1, capturedAt: 1, endsAt: 1, picturesGone: 1 } },
        )
        .toArray();
      const placed: { id: string; filmedIn: (string | null)[] }[] = [];
      for (const film of films) placed.push({ id: film.id, filmedIn: await placesShown(media, camera, film) });
      context.count('media.filmsPlaced', placed.length);
      context.count('media.filmsAcrossAMove', placed.filter(film => film.filmedIn.length > 1).length);
      if (!context.dryRun && placed.length > 0) {
        await media.bulkWrite(placed.map(({ id, filmedIn }) => ({ updateOne: { filter: { id }, update: { $set: { filmedIn } } } })));
      }
    }
  },
};

/** The places of a film: where the camera stood in its span, but for the stays nothing was taken in. */
const placesShown = async (media: mongo.Collection<Film>, camera: PlacedCamera, film: Film): Promise<(string | null)[]> => {
  const stays = staysOf({ ...camera, spaceId: camera.spaceId ?? null }, spanOf(film));
  if (film.picturesGone || placesOf(stays).length < 2) return placesOf(stays);

  const pictured: CameraStay[] = [];
  for (const stay of stays) if (!(await isEmpty(media, camera, stay))) pictured.push(stay);
  return placesOf(pictured.length > 0 ? pictured : stays);
};

/** Whether nothing was taken in a stay: no still is left of it, and its stills cannot have been deleted for their age. */
const isEmpty = async (media: mongo.Collection<Film>, camera: PlacedCamera, { startsAt, endsAt }: CameraStay): Promise<boolean> => {
  const still = (capturedAt: object) => media.findOne({ cameraId: camera.id, kind: 'still', capturedAt }, { projection: { _id: 1 } });
  if (await still({ $gte: startsAt, $lt: endsAt })) return false;

  // Retention deletes from the oldest on, so where an older one is left these were never there.
  const first = camera.state?.firstStillAt;
  return (first && first >= endsAt) || (await still({ $lt: startsAt })) !== null;
};

/** From a film's first frame to its last, which counts as part of it. */
const spanOf = (film: Film): { startsAt: Date; endsAt: Date } => ({
  startsAt: film.capturedAt,
  endsAt: new Date(Math.max(film.capturedAt.getTime(), film.endsAt?.getTime() ?? 0) + 1),
});

/**
 * The stays of a camera's device since the camera was made, up to when it was
 * taken away; nothing where the device then stood somewhere else than the
 * camera, which had been put there by hand.
 */
const staysWithItsDevice = (camera: PlacedCamera, placements: Placement[], now: Date): Placement[] | null => {
  const until = camera.removedAt ?? now;
  const made = camera.createdAt ?? now;
  const during = placements
    .filter(stay => stay.startedAt <= until && (stay.endedAt === null || stay.endedAt > made))
    .map(stay => ({ spaceId: stay.spaceId, startedAt: stay.startedAt, endedAt: stay.endedAt && stay.endedAt <= until ? stay.endedAt : null }));
  if (during.length === 0 || (during.at(-1)!.endedAt === null ? during.at(-1)!.spaceId : null) !== camera.spaceId) return null;

  // Its first stay reaches back, as the device's does - unless the device was put there only after the camera was made.
  const came = during[0].startedAt;
  return came > made && during[0].startedAt !== placements[0].startedAt ? [{ spaceId: null, startedAt: made, endedAt: came }, ...during] : during;
};
