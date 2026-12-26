import { createAccount, loginAsAdmin, Session, unique } from '../support/api';
import { provisionDevice, settle, startSimulator } from '../support/device';
import { rowsIn, setRow } from '../support/fixtures';

/**
 * The change notes a release attaches to its builds (`changelog/`), read back
 * the ways a grower meets them: choosing a build, and from the log line of an
 * update. What's new is the app's own notes.
 */

let owner: Session;
let admin: Session;
let plugClassId: string;

beforeAll(async () => {
  owner = await createAccount('changelog-owner');
  admin = await loginAsAdmin();
  const classes = await admin.client.get('/v1/admin/device-classes').expect(200);
  plugClassId = classes.body.items.find((entry: { name: string }) => entry.name === 'plug').id;
});

const note = (id: string, text: string, extra: Record<string, unknown> = {}) => ({
  id,
  type: 'fixed',
  important: false,
  action: null,
  text,
  ...extra,
});

/** A build of the plug class with the notes its release attached, made after every build before it. */
const build = async (changes: ReturnType<typeof note>[]): Promise<{ id: string; version: string }> => {
  await settle(5);
  const made = (
    await admin.client
      .post('/v1/admin/firmwares')
      .send({ classId: plugClassId, name: 'plug', version: unique('v') })
      .expect(201)
  ).body;
  const patched = await admin.client.patch(`/v1/admin/firmwares/${made.id}`).send({ changes }).expect(200);
  expect(patched.body.changes).toEqual(changes);
  return made;
};

describe('the changes between two builds', () => {
  it('lists the notes of every build in between, one line per note with its newest text, important ones first', async () => {
    const device = await provisionDevice(owner, 'plug');
    const running = await build([note(unique('old'), 'Already on the device.')]);
    const feature = unique('drying-fan');
    await build([note(feature, 'The fan stops during compressor pauses.')]);
    const safety = unique('heater');
    const target = await build([
      note(feature, 'The fan stops during compressor pauses, also after a restart.'),
      note(safety, 'The heater no longer stays on with a poor connection.', {
        important: true,
        action: 'Restart the device once.',
        translations: { de: { text: 'Die Heizung bleibt nicht mehr an.', action: 'Starte das Gerät einmal neu.' } },
      }),
    ]);
    await setRow('devices', { id: device.deviceId }, { 'state.firmwareId': running.id });

    const forward = (await owner.client.get(`/v1/devices/${device.deviceId}/firmwares/${target.id}/changes`).expect(200)).body;
    expect(forward).toMatchObject({
      direction: 'newer',
      since: 'running',
      from: { id: running.id, version: running.version },
      to: { id: target.id, version: target.version },
      notes: [
        note(safety, 'The heater no longer stays on with a poor connection.', {
          important: true,
          action: 'Restart the device once.',
          translations: { de: { text: 'Die Heizung bleibt nicht mehr an.', action: 'Starte das Gerät einmal neu.' } },
        }),
        note(feature, 'The fan stops during compressor pauses, also after a restart.'),
      ],
    });

    // Going back lists what the device would lose: the builds left behind, not the one gone back to.
    await setRow('devices', { id: device.deviceId }, { 'state.firmwareId': target.id });
    const back = (await owner.client.get(`/v1/devices/${device.deviceId}/firmwares/${running.id}/changes`).expect(200)).body;
    expect(back.direction).toBe('older');
    expect(back.notes.map((one: { id: string }) => one.id)).toEqual([safety, feature]);

    const same = (await owner.client.get(`/v1/devices/${device.deviceId}/firmwares/${target.id}/changes`).expect(200)).body;
    expect(same).toMatchObject({ direction: 'same', notes: [] });
  });

  it('says only the chosen build’s notes for a device whose running build the cloud does not hold', async () => {
    const device = await provisionDevice(owner, 'plug');
    const target = await build([note(unique('own'), 'Its own note.')]);
    await setRow('devices', { id: device.deviceId }, { 'state.firmwareId': 'flashed-by-hand' });

    const changes = (await owner.client.get(`/v1/devices/${device.deviceId}/firmwares/${target.id}/changes`).expect(200)).body;
    expect(changes).toMatchObject({ direction: 'unknown', since: 'own', from: null });
    expect(changes.notes).toHaveLength(1);
  });

  it('lists, for an update, what it changed against the build before - lost where it went back -, and a build’s own notes when asked', async () => {
    const device = await provisionDevice(owner, 'plug');
    const stable = await build([note(unique('shipped'), 'Shipped with the stable build.')]);
    await setRow('firmwares', { id: stable.id }, { wasStable: true });
    const first = unique('first-test');
    const test = await build([note(first, 'Came with the first test build.')]);
    const second = unique('second-test');
    const installed = await build([note(second, 'Came with the second test build.')]);
    const changes = async (to: string, query: object) =>
      (await owner.client.get(`/v1/devices/${device.deviceId}/firmwares/${to}/changes`).query(query).expect(200)).body;
    const ids = (answer: { notes: { id: string }[] }) => answer.notes.map(one => one.id);

    // Counted from the build before, not from the last stable one.
    const update = await changes(installed.id, { since: 'previous', previous: test.id });
    expect(update).toMatchObject({ direction: 'newer', since: 'previous', from: { id: test.id }, to: { id: installed.id } });
    expect(ids(update)).toEqual([second]);

    const back = await changes(stable.id, { since: 'previous', previous: installed.id });
    expect(back).toMatchObject({ direction: 'older', since: 'previous', from: { id: installed.id }, to: { id: stable.id } });
    expect(ids(back)).toEqual([second, first]);

    const own = await changes(installed.id, { since: 'own' });
    expect(own).toMatchObject({ direction: 'unknown', since: 'own', from: null, to: { id: installed.id } });
    expect(ids(own)).toEqual([second]);

    const url = `/v1/devices/${device.deviceId}/firmwares/${installed.id}/changes`;
    await owner.client.get(url).query({ since: 'yesterday' }).expect(400);
    const stranger = await createAccount('changelog-range-stranger');
    await stranger.client.get(url).query({ since: 'previous', previous: test.id }).expect(404);
  });

  it('is not answered to a stranger, nor for a build of another class', async () => {
    const device = await provisionDevice(owner, 'plug');
    const target = await build([]);
    const stranger = await createAccount('changelog-stranger');
    // A device somebody may not see is one that is not there, as on every device route.
    await stranger.client.get(`/v1/devices/${device.deviceId}/firmwares/${target.id}/changes`).expect(404);

    const fridge = await provisionDevice(owner, 'fridge');
    await owner.client.get(`/v1/devices/${fridge.deviceId}/firmwares/${target.id}/changes`).expect(404);
  });
});

describe('a device line names its build', () => {
  it('on what the device logs, and on a finished update with the build before it; What’s new lists no update', async () => {
    const device = await provisionDevice(owner, 'plug');
    const before = await build([]);
    const after = await build([note(unique('news'), 'Shows in What’s new.')]);
    await setRow('devices', { id: device.deviceId }, { 'state.firmwareId': before.id });

    const sim = await startSimulator(device);
    try {
      await sim.publish('log', { message: 'message-device-booted:SW', severity: 0, time: Date.now() });
      await settle();
      const [logged] = await rowsIn('entries', { deviceId: device.deviceId, 'message.key': 'message-device-booted' });
      expect(logged.firmware).toEqual({ id: before.id, version: before.version, previousId: null });

      await setRow('devices', { id: device.deviceId }, { 'firmware.channel': 'manual', 'firmware.targetId': after.id });
      await sim.publish('fetch', { firmware_id: after.id });
      await settle();
    } finally {
      await sim.close();
    }

    const [finished] = await rowsIn('entries', { deviceId: device.deviceId, 'message.key': 'message-firmware-update-complete-with-ids' });
    expect(finished.firmware).toEqual({ id: after.id, version: after.version, previousId: before.id });

    // The device's page lists its installs by the key of their line, and nobody else is answered them.
    const installs = { deviceId: device.deviceId, kinds: 'system', message: 'message-firmware-update-complete-with-ids' };
    const listed = (await owner.client.get('/v1/entries').query(installs).expect(200)).body.items;
    expect(listed.map((one: { id: string }) => one.id)).toEqual([finished.id]);
    await (await createAccount('installs-stranger')).client.get('/v1/entries').query(installs).expect(404);

    const news = (await owner.client.get('/v1/news').expect(200)).body.items;
    expect(news.find((one: { id: string }) => one.id === finished.id)).toBeUndefined();
  });
});

describe('when What’s new was read', () => {
  it('is kept with the account', async () => {
    const at = new Date().toISOString();
    const me = await owner.client
      .patch('/v1/me')
      .send({ preferences: { newsSeenAt: at } })
      .expect(200);
    expect(me.body.preferences.newsSeenAt).toBe(at);
  });
});
