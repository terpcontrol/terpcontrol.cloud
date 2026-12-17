import { FIRMWARE_UPDATE_LINE } from '@common/v1/device-messages';
import { MigrationContext, MigrationStep } from '../migration';

interface UpdateLine {
  id: string;
  deviceId: string | null;
  message: { params: string[] };
}

interface Build {
  id: string;
  classId: string;
  version: string;
}

/**
 * Names the builds on the update lines written before a device line carried its
 * build: which one the device took and which one it ran before, as What's new
 * and the log line's "What changed" read them.
 *
 * The line says both by name, "<before> -> <after>", each the build's version -
 * or its id, where the build had no version, or "unknown", where the device's
 * build was not known. A name is looked up among the builds of the device's
 * class; a build that is no longer there, or a name two builds share, leaves the
 * line as it was. A line given its builds is no longer read, so a second run
 * writes nothing.
 */
export const buildsOfPastUpdates: MigrationStep = {
  name: '040-builds-of-past-updates',

  async run(context: MigrationContext): Promise<void> {
    const entries = context.db.collection<UpdateLine>('entries');
    const lines = await entries
      .find({ kind: 'system', 'message.key': FIRMWARE_UPDATE_LINE, firmware: null }, { projection: { id: 1, deviceId: 1, message: 1 } })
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
      .find({}, { projection: { id: 1, classId: 1, version: 1 } })
      .toArray();

    /** The one build of the class a line's name is, by id or by version. */
    const named = (classId: string | null, name: string | undefined): Build | null => {
      if (!name) return null;
      const byId = builds.find(build => build.id === name);
      if (byId) return byId;
      const found = builds.filter(build => build.version === name && (classId === null || build.classId === classId));
      return found.length === 1 ? found[0] : null;
    };

    const given = lines.flatMap(line => {
      const [before, after] = (line.message.params[0] ?? '').split(' -> ').map(part => part.trim());
      const classId = line.deviceId ? (classOf.get(line.deviceId) ?? null) : null;
      const to = named(classId, after);
      if (!to) return [];
      const from = before === 'unknown' ? null : named(to.classId, before);
      return [{ id: line.id, firmware: { id: to.id, version: to.version, previousId: from?.id ?? null } }];
    });

    context.count('entries.updateBuildsNamed', given.length);
    context.count('entries.updateBuildsUnknown', lines.length - given.length);
    if (context.dryRun || given.length === 0) return;

    await entries.bulkWrite(given.map(({ id, firmware }) => ({ updateOne: { filter: { id }, update: { $set: { firmware } } } })));
  },
};
