import { FIRMWARE_UPDATE_LINE } from '@common/v1/device-messages';
import { MigrationContext, MigrationStep } from '../migration';

interface UpdateLine {
  id: string;
  deviceId: string | null;
  occurredAt: Date;
  message: { params: string[] };
}

interface Build {
  id: string;
  classId: string;
  version: string;
  createdAt: Date;
}

/**
 * Names the builds on the update lines written before a device line carried its
 * build: which one the device took and which one it ran before, as What's new
 * and the log line's "What changed" read them.
 *
 * The line says both by name, "<before> -> <after>", each the build's version -
 * or its id, where the build had no version, or "unknown", where the device's
 * build was not known. A name is looked up among the builds of the device's
 * class. Where a release ran twice, two builds share a version: the one with its
 * files uploaded counts - the other's release failed and no device ran it - and
 * of those the last made before the line. A build that is no longer there, or a
 * name that still leaves two, leaves the line as it was. A line given its builds is no longer read, so a second run
 * writes nothing.
 */
export const buildsOfPastUpdates: MigrationStep = {
  name: '040-builds-of-past-updates',

  async run(context: MigrationContext): Promise<void> {
    const entries = context.db.collection<UpdateLine>('entries');
    const lines = await entries
      .find(
        { kind: 'system', 'message.key': FIRMWARE_UPDATE_LINE, firmware: null },
        { projection: { id: 1, deviceId: 1, occurredAt: 1, message: 1 } },
      )
      .toArray();
    if (lines.length === 0) return;

    const deviceIds = [...new Set(lines.map(line => line.deviceId).filter((id): id is string => id !== null))];
    const devices = await context.db
      .collection<{ id: string; classId: string | null }>('devices')
      .find({ id: { $in: deviceIds } }, { projection: { id: 1, classId: 1 } })
      .toArray();
    const classOf = new Map(devices.map(device => [device.id, device.classId]));
    const builds = await context.db
      .collection<Build>('firmwares')
      .find({}, { projection: { id: 1, classId: 1, version: 1, createdAt: 1 } })
      .toArray();
    const uploaded = new Set(await context.db.collection<{ firmwareId: string }>('firmwareBinaries').distinct('firmwareId'));

    /** The one build of the class a line's name is, by id or by version, as it stood when the line was written. */
    const named = (classId: string | null, name: string | undefined, at: Date): Build | null => {
      if (!name) return null;
      const byId = builds.find(build => build.id === name);
      if (byId) return byId;
      let found = builds.filter(build => build.version === name && (classId === null || build.classId === classId));
      if (found.length > 1 && found.some(build => uploaded.has(build.id))) found = found.filter(build => uploaded.has(build.id));
      if (found.length > 1 && classId !== null) {
        const made = found.filter(build => build.createdAt <= at).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
        found = made.slice(0, 1);
      }
      return found.length === 1 ? found[0] : null;
    };

    const given = lines.flatMap(line => {
      const [before, after] = (line.message.params[0] ?? '').split(' -> ').map(part => part.trim());
      const classId = line.deviceId ? (classOf.get(line.deviceId) ?? null) : null;
      const to = named(classId, after, line.occurredAt);
      if (!to) return [];
      const from = before === 'unknown' ? null : named(to.classId, before, line.occurredAt);
      return [{ id: line.id, firmware: { id: to.id, version: to.version, previousId: from?.id ?? null } }];
    });

    context.count('entries.updateBuildsNamed', given.length);
    context.count('entries.updateBuildsUnknown', lines.length - given.length);
    if (context.dryRun || given.length === 0) return;

    await entries.bulkWrite(given.map(({ id, firmware }) => ({ updateOne: { filter: { id }, update: { $set: { firmware } } } })));
  },
};
