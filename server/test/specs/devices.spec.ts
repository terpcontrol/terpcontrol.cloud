import { anonymous, createAccount, loginAsAdmin, Session, unique } from '../support/api';
import { seedMeasurements } from '../support/control';
import { claimCodeOf, DeviceSimulator, DeviceType, provisionDevice, registerDevice, settle, startSimulator } from '../support/device';
import { setRow } from '../support/fixtures';

/**
 * A device from the moment it enrols to the moment somebody gives it up: who it
 * belongs to, where it stands, and what reaches the hardware.
 *
 * The two halves meet here. Enrolling and the claim code are the frozen device
 * protocol, in the device's own snake_case; everything a person does with the
 * device afterwards is `/v1`.
 */

let owner: Session;

beforeAll(async () => {
  owner = await createAccount('devices-owner');
});

describe('claiming a device', () => {
  it('gives it an owner and a place to stand, and says the place is new', async () => {
    const device = await registerDevice();

    const claimed = await owner.client
      .post('/v1/devices/claims')
      .send({ code: await claimCodeOf(device.deviceId) })
      .expect(201);

    expect(claimed.body.spaceCreated).toBe(true);
    expect(claimed.body.device).toMatchObject({ id: device.deviceId, ownerId: owner.userId, type: 'fridge' });
    expect(claimed.body.device.spaceId).toEqual(expect.any(String));
    expect(claimed.body.device.state.claimedAt).toEqual(expect.any(String));

    // The place is not called after the hardware - neither its type nor a scrap
    // of its id: without a name from the claim it is the server's word for it.
    const place = (await owner.client.get(`/v1/spaces/${claimed.body.device.spaceId}`).expect(200)).body;
    expect(place.name).toBe('Fridge');
  });

  it('calls the place it makes what the claim says, and counts on where the name is taken', async () => {
    const names = [];
    for (const type of ['fridge', 'fridge'] as const) {
      const device = await registerDevice(type);
      const claimed = await owner.client
        .post('/v1/devices/claims')
        .send({ code: await claimCodeOf(device.deviceId), spaceNames: { fridge: 'Kühlschrank', tent: 'Zelt' } })
        .expect(201);
      names.push((await owner.client.get(`/v1/spaces/${claimed.body.device.spaceId}`).expect(200)).body.name);
    }

    expect(names).toEqual(['Kühlschrank', 'Kühlschrank 2']);
  });

  it('takes the name the claim gives the place instead of inventing one', async () => {
    const device = await registerDevice('controller');

    const claimed = await owner.client
      .post('/v1/devices/claims')
      .send({ code: await claimCodeOf(device.deviceId), name: 'Tent 1' })
      .expect(201);

    const place = (await owner.client.get(`/v1/spaces/${claimed.body.device.spaceId}`).expect(200)).body;
    expect(place).toMatchObject({ name: 'Tent 1', kind: 'tent' });
  });

  it('never refuses a claim for a name: the place of a second device of one name counts on', async () => {
    const twin = await registerDevice('controller');

    const claimed = await owner.client
      .post('/v1/devices/claims')
      .send({ code: await claimCodeOf(twin.deviceId), name: 'Tent 1' })
      .expect(201);

    expect((await owner.client.get(`/v1/spaces/${claimed.body.device.spaceId}`).expect(200)).body.name).toBe('Tent 2');
  });

  it('refuses a claim into a room, and leaves the device to be claimed', async () => {
    const tent = (await owner.client.post('/v1/spaces').send({ kind: 'tent', name: 'Tent in a room', roomName: 'A room' }).expect(201)).body;
    const device = await registerDevice('fan');
    const code = await claimCodeOf(device.deviceId);

    const refused = await owner.client.post('/v1/devices/claims').send({ code, spaceId: tent.roomId }).expect(409);
    expect(refused.body.code).toBe('room_by_itself');
    await owner.client.post('/v1/devices/claims').send({ code, spaceId: tent.id }).expect(201);
  });

  /**
   * A member who may manage a host's place steers what stands in it. Hardware of their own does not stand there:
   * the host would end, move and give away a device that is not theirs, and it would be on no Start of its owner.
   */
  it('refuses a device in a place of another account, by a claim and by a move, with a sentence', async () => {
    const host = await createAccount('devices-host');
    const tent = (await host.client.post('/v1/spaces').send({ kind: 'tent', name: 'The host´s tent' }).expect(201)).body;
    const invite = (await host.client.post(`/v1/spaces/${tent.id}/invites`).send({ role: 'can_manage' }).expect(201)).body;
    await owner.client.post(`/v1/invites/${invite.code}/acceptances`).expect(201);

    const fan = await registerDevice('fan');
    const code = await claimCodeOf(fan.deviceId);
    const claimed = await owner.client.post('/v1/devices/claims').send({ code, spaceId: tent.id }).expect(409);
    expect(claimed.body).toMatchObject({ code: 'place_of_another_account', detail: 'A device stands only in a place of the account it belongs to.' });

    // The code is not spent by the refusal: the device is claimed into a place of its owner's, and stays there.
    const own = (await owner.client.post('/v1/devices/claims').send({ code }).expect(201)).body.device;
    expect((await owner.client.patch(`/v1/devices/${fan.deviceId}`).send({ spaceId: tent.id }).expect(409)).body.code).toBe(
      'place_of_another_account',
    );
    expect((await owner.client.get(`/v1/devices/${fan.deviceId}`).expect(200)).body.spaceId).toBe(own.spaceId);
    // Renaming it where it stands is still its owner's.
    await owner.client.patch(`/v1/devices/${fan.deviceId}`).send({ name: 'My fan' }).expect(200);
  });

  /**
   * The app asks where a device hangs before the code says what it is, so the claim carries the answer and the
   * server decides by the type: no place is made for a fan only to be removed a step later.
   */
  it('puts a device without a climate of its own into the place the claim says it joins, and gives a controller its own', async () => {
    const tent = (await owner.client.post('/v1/spaces').send({ kind: 'tent', name: 'Tent to join' }).expect(201)).body;
    const places = async () => (await owner.client.get('/v1/spaces?limit=200').expect(200)).body.items.length;
    const before = await places();

    const fan = await registerDevice('fan');
    const code = await claimCodeOf(fan.deviceId);
    const both = await owner.client.post('/v1/devices/claims').send({ code, spaceId: tent.id, joinSpaceId: tent.id }).expect(422);
    expect(both.body).toMatchObject({ code: 'two_places', detail: 'Name the place by `spaceId` or by `joinSpaceId`, not both.' });

    const joined = (await owner.client.post('/v1/devices/claims').send({ code, joinSpaceId: tent.id }).expect(201)).body;
    expect(joined).toMatchObject({ spaceCreated: false, device: { id: fan.deviceId, spaceId: tent.id } });
    expect(await places()).toBe(before);

    const controller = await registerDevice('controller');
    const own = (
      await owner.client
        .post('/v1/devices/claims')
        .send({ code: await claimCodeOf(controller.deviceId), joinSpaceId: tent.id })
        .expect(201)
    ).body;
    expect(own.spaceCreated).toBe(true);
    expect(own.device.spaceId).not.toBe(tent.id);
    expect(await places()).toBe(before + 1);
  });

  /**
   * A place has one climate (Chris, 2026-11-14): a second controller in a tent was written to by nothing, paused by no
   * maintenance and raised its own alarms under the first one's figures. A claim and a move are refused with a code
   * of their own; a fan still joins; a place that holds two from before keeps both.
   */
  it('refuses a second controller or fridge module in one place, by a claim and by a move, and lets a fan join', async () => {
    const first = await registerDevice('controller');
    const tent = (
      await owner.client
        .post('/v1/devices/claims')
        .send({ code: await claimCodeOf(first.deviceId) })
        .expect(201)
    ).body.device.spaceId;

    const second = await registerDevice('fridge');
    const code = await claimCodeOf(second.deviceId);
    const refused = await owner.client.post('/v1/devices/claims').send({ code, spaceId: tent }).expect(409);
    expect(refused.body).toMatchObject({ code: 'place_holds_a_climate', errors: [{ field: 'spaceId', code: 'climate_held' }] });

    // The code is not spent: the module is claimed into a place of its own, and cannot be moved in either.
    const own = (await owner.client.post('/v1/devices/claims').send({ code }).expect(201)).body.device;
    expect((await owner.client.patch(`/v1/devices/${second.deviceId}`).send({ spaceId: tent }).expect(409)).body.code).toBe('place_holds_a_climate');
    expect((await owner.client.get(`/v1/devices/${second.deviceId}`).expect(200)).body.spaceId).toBe(own.spaceId);

    const fan = await registerDevice('fan');
    await owner.client
      .post('/v1/devices/claims')
      .send({ code: await claimCodeOf(fan.deviceId), spaceId: tent })
      .expect(201);

    // Two that stand together from before: either is still renamed where it stands, and one moves out to a place of its own.
    await setRow('devices', { id: second.deviceId }, { spaceId: tent });
    await owner.client.patch(`/v1/devices/${second.deviceId}`).send({ name: 'Second climate' }).expect(200);
    await owner.client.patch(`/v1/devices/${second.deviceId}`).send({ spaceId: own.spaceId }).expect(200);
  });

  it('refuses a place to join that is another account´s or has ended, and the code still claims afterwards', async () => {
    const host = await createAccount('devices-join-host');
    const theirs = (await host.client.post('/v1/spaces').send({ kind: 'tent', name: 'A tent to manage' }).expect(201)).body;
    const invite = (await host.client.post(`/v1/spaces/${theirs.id}/invites`).send({ role: 'can_manage' }).expect(201)).body;
    await owner.client.post(`/v1/invites/${invite.code}/acceptances`).expect(201);
    const ended = (await owner.client.post('/v1/spaces').send({ kind: 'tent', name: 'A tent that ended' }).expect(201)).body;
    await owner.client.delete(`/v1/spaces/${ended.id}`).expect(204);

    const plug = await registerDevice('plug');
    const code = await claimCodeOf(plug.deviceId);
    expect((await owner.client.post('/v1/devices/claims').send({ code, joinSpaceId: theirs.id }).expect(409)).body.code).toBe(
      'place_of_another_account',
    );
    // An ended place takes nothing, whichever of the two fields names it - as a move into one is refused.
    expect((await owner.client.post('/v1/devices/claims').send({ code, joinSpaceId: ended.id }).expect(409)).body.code).toBe('space_archived');
    expect((await owner.client.post('/v1/devices/claims').send({ code, spaceId: ended.id }).expect(409)).body.code).toBe('space_archived');

    const claimed = (await owner.client.post('/v1/devices/claims').send({ code }).expect(201)).body;
    expect(claimed.spaceCreated).toBe(true);
    expect((await owner.client.patch(`/v1/devices/${plug.deviceId}`).send({ spaceId: ended.id }).expect(409)).body.code).toBe('space_archived');
  });

  /**
   * Two devices standing in one place carry different names, as places do: a
   * toast, an alarm and Steuerung name a device. A claim is never refused for
   * one - it counts on -, a rename and a move are.
   */
  it('refuses a second device of one name in a place, by a rename and by a move, and counts a claim´s name on', async () => {
    const tent = (
      await owner.client
        .post('/v1/spaces')
        .send({ kind: 'tent', name: unique('Tent of names') })
        .expect(201)
    ).body;
    const claimInto = async (type: DeviceType, body: Record<string, unknown>) => {
      const device = await registerDevice(type);
      return (
        await owner.client
          .post('/v1/devices/claims')
          .send({ code: await claimCodeOf(device.deviceId), ...body })
          .expect(201)
      ).body.device;
    };

    const fan = await claimInto('fan', { joinSpaceId: tent.id, name: 'Abluft' });
    const plug = await claimInto('plug', { joinSpaceId: tent.id, name: 'Abluft' });
    expect(plug.name).toBe('Abluft 2');

    const renamed = await owner.client.patch(`/v1/devices/${plug.id}`).send({ name: ' ABLUFT ' }).expect(409);
    expect(renamed.body).toMatchObject({ code: 'name_taken', detail: 'Another device here is already called "Abluft".' });
    expect(renamed.body.errors).toEqual([{ field: 'name', code: 'taken', detail: 'Names are unique among the devices of one place.' }]);

    const elsewhere = await claimInto('fan', { name: 'Abluft' });
    const moved = await owner.client.patch(`/v1/devices/${elsewhere.id}`).send({ spaceId: tent.id }).expect(409);
    expect(moved.body).toMatchObject({ code: 'name_taken', errors: [{ field: 'spaceId', code: 'taken' }] });
    expect((await owner.client.get(`/v1/devices/${elsewhere.id}`).expect(200)).body.spaceId).not.toBe(tent.id);

    // Moved and renamed in one write, it fits; a device named only by its type is told apart by the app, not refused.
    await owner.client.patch(`/v1/devices/${elsewhere.id}`).send({ spaceId: tent.id, name: 'Umluft' }).expect(200);
    const unnamed = await claimInto('fan', { joinSpaceId: tent.id });
    await claimInto('fan', { joinSpaceId: tent.id });
    expect(unnamed.name).toBe('fan');
    expect(fan.name).toBe('Abluft');
  });

  it('tells the owner of a device that they already added it', async () => {
    const device = await provisionDevice(owner);

    const refused = await owner.client
      .post('/v1/devices/claims')
      .send({ code: await claimCodeOf(device.deviceId) })
      .expect(409);

    expect(refused.body.code).toBe('device_already_yours');
    expect(refused.body.detail).toMatch(/already added this device/);
  });

  it('puts it into a space that was named instead of making a second one', async () => {
    const first = await registerDevice();
    const made = await owner.client
      .post('/v1/devices/claims')
      .send({ code: await claimCodeOf(first.deviceId) })
      .expect(201);

    // A fan: a second controller or fridge module is refused a place that holds a climate.
    const second = await registerDevice('fan');
    const joined = await owner.client
      .post('/v1/devices/claims')
      .send({ code: await claimCodeOf(second.deviceId), spaceId: made.body.device.spaceId })
      .expect(201);

    expect(joined.body.spaceCreated).toBe(false);
    expect(joined.body.device.spaceId).toBe(made.body.device.spaceId);
  });

  it('spends the code, so the same one cannot be used twice', async () => {
    const device = await registerDevice();
    const code = await claimCodeOf(device.deviceId);

    await owner.client.post('/v1/devices/claims').send({ code }).expect(201);

    const again = await createAccount('devices-latecomer');
    const refused = await again.client.post('/v1/devices/claims').send({ code }).expect(404);
    expect(refused.body.code).toBe('claim_code_unknown');
  });

  it('refuses a device somebody already owns, even with a fresh code', async () => {
    const device = await provisionDevice(owner);
    const stranger = await createAccount('devices-stranger');

    const refused = await stranger.client
      .post('/v1/devices/claims')
      .send({ code: await claimCodeOf(device.deviceId) })
      .expect(409);

    expect(refused.body.code).toBe('device_claimed');
  });

  it('will not put a device into somebody else´s space', async () => {
    const mine = await provisionDevice(owner);
    const space = (await owner.client.get(`/v1/devices/${mine.deviceId}`).expect(200)).body.spaceId;

    const stranger = await createAccount('devices-space-stranger');
    const theirs = await registerDevice();

    await stranger.client
      .post('/v1/devices/claims')
      .send({ code: await claimCodeOf(theirs.deviceId), spaceId: space })
      .expect(404);
  });
});

describe('giving a device up', () => {
  it('leaves it claimable, and keeps nothing the previous owner decided about it', async () => {
    const device = await provisionDevice(owner);
    await owner.client.post(`/v1/devices/${device.deviceId}/alarm-rules`).send(aRule()).expect(201);

    await owner.client.delete(`/v1/devices/${device.deviceId}/claim`).expect(204);

    // Gone from the owner's listing, and nobody's again.
    const listed = await owner.client.get('/v1/devices').expect(200);
    expect(listed.body.items.some((entry: { id: string }) => entry.id === device.deviceId)).toBe(false);
    // Support reads it as given up, not as hardware nobody ever added.
    const admin = await loginAsAdmin();
    const read = (await admin.client.get(`/v1/devices/${device.deviceId}`).expect(200)).body;
    expect(read.ownerId).toBeNull();
    expect(read.state.released).toEqual({ at: expect.any(String), by: 'given_up' });

    const next = await createAccount('devices-next-owner');
    const claimed = await next.client
      .post('/v1/devices/claims')
      .send({ code: await claimCodeOf(device.deviceId) })
      .expect(201);
    expect(claimed.body.device.ownerId).toBe(next.userId);
    // The next owner is not told what became of the one before.
    expect(claimed.body.device.state.released).toBeNull();

    // The rules the first owner wrote did not come with it.
    const rules = await next.client.get(`/v1/devices/${device.deviceId}/alarm-rules`).expect(200);
    expect(rules.body.items).toEqual([]);
  });
});

describe('what a stranger and a device´s owner may do', () => {
  it('hides a device from everyone but the people it belongs to', async () => {
    const device = await provisionDevice(owner);
    const stranger = await createAccount('devices-outsider');

    await stranger.client.get(`/v1/devices/${device.deviceId}`).expect(404);
    await stranger.client.post(`/v1/devices/${device.deviceId}/commands`).send({ kind: 'reboot' }).expect(404);
    await anonymous().get(`/v1/devices/${device.deviceId}`).expect(401);
  });
});

describe('what reaches the hardware', () => {
  let device: Awaited<ReturnType<typeof provisionDevice>>;
  let simulator: DeviceSimulator;

  beforeAll(async () => {
    device = await provisionDevice(owner);
    simulator = await startSimulator(device);
    await settle();
  });

  afterAll(async () => {
    await simulator?.close();
  });

  it('sends the configuration a client wrote, and hands the same document back', async () => {
    const configuration = { day: { temperature: 24 }, night: { temperature: 20 } };
    simulator.clear();

    await owner.client.put(`/v1/devices/${device.deviceId}/configuration`).send({ configuration }).expect(200);

    const sent = await simulator.waitFor('configuration');
    expect(JSON.parse(sent.payload)).toEqual(configuration);

    const read = await owner.client.get(`/v1/devices/${device.deviceId}/configuration`).expect(200);
    expect(read.body.configuration).toEqual(configuration);
  });

  /**
   * Steuerung named a preset by figures that happened to match one - a plan's "Veg" step holding a flowering
   * preset's figures read as that flowering preset. What names one is what the device was put on, until a figure
   * is set by hand: the figures are then the grower's own (Chris, 2026-11-14).
   */
  it('keeps the climate preset a device was put on, by a save or by its place, until a target is set by hand', async () => {
    const fridge = await provisionDevice(owner);
    const presetOf = async () => (await owner.client.get(`/v1/devices/${fridge.deviceId}`).expect(200)).body.control.preset;
    const configuration = { workmode: 'small', day: { temperature: 24, humidity: 60 }, night: { temperature: 20, humidity: 55 } };

    await owner.client
      .put(`/v1/devices/${fridge.deviceId}/configuration`)
      .send({ configuration, preset: { stage: 'vegetative', preset: null } })
      .expect(200);
    expect(await presetOf()).toEqual({ stage: 'vegetative', preset: null });

    // Regulation switched off and on moves no figure, and the name stands.
    await owner.client
      .patch(`/v1/devices/${fridge.deviceId}/configuration`)
      .send({ set: { control: false } })
      .expect(200);
    await owner.client
      .patch(`/v1/devices/${fridge.deviceId}/configuration`)
      .send({ set: { control: true } })
      .expect(200);
    expect(await presetOf()).toEqual({ stage: 'vegetative', preset: null });

    // A target set by hand makes the figures the grower's own: no preset is named any more.
    await owner.client
      .put(`/v1/devices/${fridge.deviceId}/configuration`)
      .send({ configuration: { ...configuration, day: { temperature: 26, humidity: 60 } } })
      .expect(200);
    expect(await presetOf()).toBeNull();

    const spaceId = (await owner.client.get(`/v1/devices/${fridge.deviceId}`).expect(200)).body.spaceId;
    await owner.client.post(`/v1/spaces/${spaceId}/preset-applications`).send({ stage: 'flowering', preset: 'late_flowering' }).expect(201);
    expect(await presetOf()).toEqual({ stage: 'flowering', preset: 'late_flowering' });
  });

  it('refuses a figure the firmware would misread, or one outside its range, naming each, and sends the device nothing', async () => {
    const configuration = { day: { temperature: 24 }, night: { temperature: 20 } };
    await owner.client.put(`/v1/devices/${device.deviceId}/configuration`).send({ configuration }).expect(200);
    await settle();
    simulator.clear();

    // Extended JSON, as a database tool writes a figure: the firmware's as<float>() reads it as 0 °C.
    const refused = await owner.client
      .put(`/v1/devices/${device.deviceId}/configuration`)
      .send({ configuration: { day: { temperature: 24, humidity: '60' }, night: { temperature: { $numberInt: '20' } }, lights: { limit: 140 } } })
      .expect(400);
    expect(refused.body).toMatchObject({ status: 400, code: 'validation_failed' });
    expect(refused.body.errors).toEqual([
      { field: 'configuration.day.humidity', code: 'invalid_type', detail: expect.any(String) },
      { field: 'configuration.night.temperature', code: 'invalid_type', detail: expect.any(String) },
      { field: 'configuration.lights.limit', code: 'too_big', detail: expect.any(String) },
    ]);

    await settle();
    expect(simulator.messagesOn('configuration')).toEqual([]);
    expect((await owner.client.get(`/v1/devices/${device.deviceId}/configuration`).expect(200)).body.configuration).toEqual(configuration);

    // A plan step and a template go to the device as well, every hour they run.
    const step = {
      name: 'Veg',
      stage: 'vegetative',
      duration: { value: 1, unit: 'weeks' },
      settings: { night: { temperature: { $numberInt: '20' } } },
      waitForConfirmation: false,
      confirmationMessage: null,
    };
    const plan = await owner.client
      .put(`/v1/devices/${device.deviceId}/plan`)
      .send({ templateId: null, name: 'Figures', loop: false, notify: { mode: 'off', email: null, writeEntries: false }, steps: [step] })
      .expect(400);
    expect(plan.body.errors.map((error: { field: string }) => error.field)).toEqual(['steps.0.settings.night.temperature']);
    const template = await owner.client
      .post('/v1/plan-templates')
      .send({ name: 'Figures', isPublic: false, steps: [step] })
      .expect(400);
    expect(template.body.errors.map((error: { field: string }) => error.field)).toEqual(['steps.0.settings.night.temperature']);
  });

  /**
   * A target typed outside the range a person may set it in is refused, never
   * moved into it: 99 °C was written as 35 °C. A figure the device already holds
   * outside it - its own menu's, an older app's - is kept while it is not changed.
   */
  it('refuses a target outside the range it is set in, by hand and in a plan step, and writes nothing', async () => {
    const configuration = { day: { temperature: 24, humidity: 60 }, night: { temperature: 20, humidity: 95 }, co2: { target: 0 } };
    await setRow('devices', { id: device.deviceId }, { configuration });
    simulator.clear();

    const refused = await owner.client
      .put(`/v1/devices/${device.deviceId}/configuration`)
      .send({ configuration: { ...configuration, day: { temperature: 99, humidity: 60 }, night: { temperature: 3, humidity: 95 } } })
      .expect(400);
    expect(refused.body.errors).toEqual([
      { field: 'configuration.day.temperature', code: 'too_big', detail: 'This target is set from 15 to 35.' },
      { field: 'configuration.night.temperature', code: 'too_small', detail: 'This target is set from 15 to 35.' },
    ]);
    await settle();
    expect(simulator.messagesOn('configuration')).toEqual([]);
    expect((await owner.client.get(`/v1/devices/${device.deviceId}/configuration`).expect(200)).body.configuration).toEqual(configuration);

    // The night's 95 % and the CO2 target of 0 were there before and are not the save's to answer for.
    await owner.client
      .put(`/v1/devices/${device.deviceId}/configuration`)
      .send({ configuration: { ...configuration, day: { temperature: 35, humidity: 60 } } })
      .expect(200);

    const step = {
      name: 'Too warm',
      stage: 'vegetative',
      duration: { value: 1, unit: 'weeks' },
      settings: { day: { temperature: 36 }, co2: { target: 1600 } },
      waitForConfirmation: false,
      confirmationMessage: null,
    };
    const plan = await owner.client
      .put(`/v1/devices/${device.deviceId}/plan`)
      .send({ templateId: null, name: 'Ranges', loop: false, notify: { mode: 'off', email: null, writeEntries: false }, steps: [step] })
      .expect(400);
    expect(plan.body.errors).toEqual([
      { field: 'steps.0.settings.co2.target', code: 'too_big', detail: 'This target is set from 400 to 1500.' },
      { field: 'steps.0.settings.day.temperature', code: 'too_big', detail: 'This target is set from 15 to 35.' },
    ]);
  });

  it('changes a setting by name, decides the work mode from it, and holds a fridge to what the server tunes itself', async () => {
    const fridge = await provisionDevice(owner);
    const listening = await startSimulator(fridge);
    try {
      await settle();
      const configuration = {
        workmode: 'off',
        day: { temperature: 24, humidity: 50 },
        daynight: { day: 21600, night: 64800, maxDehumidifySeconds: 60 },
      };
      await owner.client.put(`/v1/devices/${fridge.deviceId}/configuration`).send({ configuration }).expect(200);

      const off = await owner.client.get(`/v1/devices/${fridge.deviceId}`).expect(200);
      expect(off.body.control).toEqual({
        running: false,
        drying: false,
        mode: 'standard',
        preset: null,
        energySaving: false,
        // Nothing chosen about germination: what holds where nobody said.
        germinationChoices: { warnTooHumid: false, humidifierHolds: true },
      });
      // A dry day target dehumidifies from the target itself, in short runs on the long average.
      expect(off.body.configuration.daynight).toEqual({
        day: 21600,
        night: 64800,
        maxDehumidifySeconds: 900,
        targetHumidityDiff: 0,
        useLongHumidityAvg: 1,
        linearChange: 1,
      });

      listening.clear();
      const on = await owner.client
        .patch(`/v1/devices/${fridge.deviceId}/configuration`)
        .send({ set: { control: true, energySaving: true } })
        .expect(200);
      expect(on.body.control).toMatchObject({ running: true, drying: false, mode: 'standard', energySaving: true });
      expect(on.body.configuration.workmode).toBe('full');
      expect(JSON.parse((await listening.waitFor('configuration')).payload).workmode).toBe('full');

      const refused = await owner.client
        .patch(`/v1/devices/${fridge.deviceId}/configuration`)
        .send({ set: { fanSpeed: 3, compressorRest: 30 } })
        .expect(422);
      expect(refused.body.code).toBe('setting_refused');
      expect(refused.body.errors.map((error: { field: string }) => error.field)).toEqual(['set.fanSpeed', 'set.compressorRest']);

      const stranger = await createAccount('devices-settings-outsider');
      await stranger.client
        .patch(`/v1/devices/${fridge.deviceId}/configuration`)
        .send({ set: { control: false } })
        .expect(404);
    } finally {
      await listening.close();
    }
  });

  it('changes the fine settings a few growers need by name, each where its device has it', async () => {
    const fridge = await provisionDevice(owner, 'fridge');
    await owner.client
      .put(`/v1/devices/${fridge.deviceId}/configuration`)
      .send({ configuration: { workmode: 'small', lights: { limit: 80, sunrise: 15, sunset: 15 }, fans: { external: 100, internal: 100 } } })
      .expect(200);

    const changed = await owner.client
      .patch(`/v1/devices/${fridge.deviceId}/configuration`)
      .send({ set: { sunrise: 30, sunset: 0, maintenanceLight: true, clipFan: 40, innerFans: 60 } })
      .expect(200);
    expect(changed.body.configuration.lights).toEqual({ limit: 80, sunrise: 30, sunset: 0, maintenanceOn: 1 });
    expect(changed.body.configuration.fans).toEqual({ external: 40, internal: 60 });

    // The inner fans keep the tenth the firmware never goes below.
    const refused = await owner.client
      .patch(`/v1/devices/${fridge.deviceId}/configuration`)
      .send({ set: { innerFans: 5, sunrise: 90 } })
      .expect(422);
    expect(refused.body.errors.map((error: { field: string }) => error.field)).toEqual(['set.innerFans', 'set.sunrise']);

    // A tent controller dims its lamp on the same ramp, and has no fans of its own.
    const tent = await provisionDevice(owner, 'controller');
    await owner.client
      .put(`/v1/devices/${tent.deviceId}/configuration`)
      .send({ configuration: { workmode: 'small', lights: { limit: 100 } } })
      .expect(200);
    await owner.client
      .patch(`/v1/devices/${tent.deviceId}/configuration`)
      .send({ set: { sunrise: 20 } })
      .expect(200);
    await owner.client
      .patch(`/v1/devices/${tent.deviceId}/configuration`)
      .send({ set: { clipFan: 20 } })
      .expect(422);
  });

  it('keeps the leaf offsets and the lux factor within what a leaf or a lamp can be', async () => {
    const device = await provisionDevice(owner, 'controller');
    const settings = { vpdLeafOffsetDay: -3, vpdLeafOffsetNight: -1, ppfdLuxFactor: 0.0122 };

    const written = await owner.client.patch(`/v1/devices/${device.deviceId}`).send({ settings }).expect(200);
    expect(written.body.settings).toEqual(settings);

    await owner.client
      .patch(`/v1/devices/${device.deviceId}`)
      .send({ settings: { ...settings, ppfdLuxFactor: 15 } })
      .expect(400);
    await owner.client
      .patch(`/v1/devices/${device.deviceId}`)
      .send({ settings: { ...settings, vpdLeafOffsetDay: -40 } })
      .expect(400);
    expect((await owner.client.get(`/v1/devices/${device.deviceId}`).expect(200)).body.settings).toEqual(settings);
  });

  it('says of a device that never reported its configuration that it has none, on both routes alike', async () => {
    const silent = await provisionDevice(owner, 'controller');

    const whole = await owner.client.get(`/v1/devices/${silent.deviceId}`).expect(200);
    expect(whole.body.configuration).toBeNull();

    // Not an empty document, which reads as settings that are empty.
    const read = await owner.client.get(`/v1/devices/${silent.deviceId}/configuration`).expect(200);
    expect(read.body).toEqual({ configuration: null });
  });

  it('translates a command into the words the firmware understands', async () => {
    simulator.clear();

    const published = await owner.client.post(`/v1/devices/${device.deviceId}/commands`).send({ kind: 'maintenance', forSeconds: 300 }).expect(202);
    expect(published.body).toMatchObject({ publishedAt: expect.any(String), deviceOnline: expect.any(Boolean) });

    // The device counts in whole minutes, which is what the protocol module turns
    // the contract's seconds into.
    const sent = await simulator.waitFor('command');
    expect(JSON.parse(sent.payload)).toEqual({ action: 'maintenance', durationMinutes: 5 });
  });

  it('refuses the firmware bench test, which the contract does not offer', async () => {
    await owner.client
      .post(`/v1/devices/${device.deviceId}/commands`)
      .send({ kind: 'test', outputs: { heater: 100 } })
      .expect(400);
    await owner.client.post(`/v1/devices/${device.deviceId}/commands`).send({ kind: 'stop_test' }).expect(400);
  });

  it('answers what the device measured, with the age of every reading', async () => {
    await simulator.reportStatus({ temperature: 21.5, humidity: 55 });
    await settle(1000);

    const live = await owner.client.get(`/v1/devices/${device.deviceId}/live`).expect(200);

    expect(live.body.metrics.temperature).toMatchObject({ value: 21.5, state: 'live' });
    expect(live.body.metrics.humidity).toMatchObject({ value: 55 });
    // A device that is heard holds whatever is stored.
    expect(live.body.pending).toBeNull();
  });

  it('says the lowest and the highest sample of a window only to a caller who asks for them', async () => {
    const device = await provisionDevice(owner, 'controller');
    const end = Math.floor(Date.now() / 3600_000) * 3600_000;
    await seedMeasurements(
      [20, 26].map((temperature, index) => ({ device_id: device.deviceId, time: end - (index + 1) * 600_000, fields: { temperature } })),
    );
    const asked = {
      metrics: 'temperature',
      startsAt: new Date(end - 2 * 3600_000).toISOString(),
      endsAt: new Date(end).toISOString(),
      stepSeconds: 3600,
    };
    const lastOf = async (more: object) =>
      (
        await owner.client
          .get(`/v1/devices/${device.deviceId}/series`)
          .query({ ...asked, ...more })
          .expect(200)
      ).body.metrics[0].points.at(-1);

    expect(await lastOf({ extremes: true })).toMatchObject({ value: 23, min: 20, max: 26 });
    const plain = await lastOf({});
    expect(plain.value).toBe(23);
    expect(plain).not.toHaveProperty('min');
  });

  /**
   * The light output runs at a level rather than on or off, and the level is a
   * series: no read answers an output's newest value on its own, so a screen
   * that draws a dimmer asks for the shortest series there is - and has no
   * reading to ask for beside it.
   */
  it('answers a series asked for an output alone, with no metric named at all', async () => {
    await simulator.reportStatus({ temperature: 21.5 }, { light: 40 });
    await settle(1000);

    const series = await owner.client
      .get(`/v1/devices/${device.deviceId}/series`)
      .query({ startsAt: new Date(Date.now() - 900_000).toISOString(), endsAt: new Date().toISOString(), stepSeconds: 30 })
      .query('outputs=light')
      .expect(200);

    expect(series.body.metrics).toEqual([]);
    expect(series.body.outputs).toHaveLength(1);
    expect(series.body.outputs[0].output).toBe('light');
    expect(series.body.outputs[0].points.filter((point: { value: number | null }) => point.value !== null)).toContainEqual(
      expect.objectContaining({ value: 40 }),
    );
  });
});

describe('a device that changes hands', () => {
  it('shows the next owner nothing the last one measured', async () => {
    const device = await provisionDevice(owner, 'plug');
    const simulator = await startSimulator(device);
    try {
      await simulator.reportStatus({ temperature: 23.5 });
      await settle(1000);
      await owner.client.delete(`/v1/devices/${device.deviceId}/claim`).expect(204);

      const next = await createAccount('devices-next-owner');
      await next.client
        .post('/v1/devices/claims')
        .send({ code: await claimCodeOf(device.deviceId) })
        .expect(201);

      const asked = new Date(Date.now() - 3_600_000);
      const series = await next.client
        .get(`/v1/devices/${device.deviceId}/series`)
        .query({ startsAt: asked.toISOString(), endsAt: new Date().toISOString(), metrics: 'temperature' })
        .expect(200);

      const points = series.body.metrics.flatMap((metric: { points: { value: number | null }[] }) => metric.points);
      expect(points.filter((point: { value: number | null }) => point.value !== null)).toEqual([]);
      // The window is answered from the claim, which is where this owner's readings begin.
      expect(new Date(series.body.startsAt).getTime()).toBeGreaterThan(asked.getTime());
    } finally {
      await simulator.close();
    }
  });

  it('tells the next owner none of the lines it wrote for the last one, whose place keeps them', async () => {
    const device = await provisionDevice(owner, 'plug');
    const place = (await owner.client.get(`/v1/devices/${device.deviceId}`).expect(200)).body.spaceId;
    const simulator = await startSimulator(device);
    try {
      await simulator.publish('log', { message: 'message-device-booted', severity: 0 });
      await settle(1000);
      const theirs = (await owner.client.get('/v1/entries').query({ deviceId: device.deviceId }).expect(200)).body.items;
      expect(theirs).toHaveLength(1);
      await owner.client.delete(`/v1/devices/${device.deviceId}/claim`).expect(204);

      const next = await createAccount('devices-next-owner');
      const { device: claimed } = (
        await next.client
          .post('/v1/devices/claims')
          .send({ code: await claimCodeOf(device.deviceId) })
          .expect(201)
      ).body;
      await simulator.publish('log', { message: 'message-device-booted', severity: 0 });
      await settle(1000);

      for (const scope of [{ deviceId: claimed.id }, { spaceId: claimed.spaceId }]) {
        const told = (await next.client.get('/v1/entries').query(scope).expect(200)).body.items;
        expect(told.map((line: { spaceId: string }) => line.spaceId)).toEqual([claimed.spaceId]);
      }
      await next.client.get(`/v1/entries/${theirs[0].id}`).expect(404);

      const kept = (await owner.client.get('/v1/entries').query({ spaceId: place }).expect(200)).body.items;
      expect(kept.map((line: { id: string }) => line.id)).toEqual([theirs[0].id]);
    } finally {
      await simulator.close();
    }
  });
});

describe('how a device updates', () => {
  it('starts on stable, and lets its owner choose the channel and, on the manual one, a version from the builds offered', async () => {
    const device = await provisionDevice(owner, 'plug');
    const before = (await owner.client.get(`/v1/devices/${device.deviceId}`).expect(200)).body.firmware;
    expect(before.channel).toBe('stable');

    const off = await owner.client
      .patch(`/v1/devices/${device.deviceId}`)
      .send({ firmware: { channel: 'manual', targetId: before.targetId } })
      .expect(200);
    expect(off.body.firmware).toEqual({ channel: 'manual', targetId: before.targetId });

    const admin = await loginAsAdmin();
    const classes = await admin.client.get('/v1/admin/device-classes').expect(200);
    const plugClass = classes.body.items.find((entry: { name: string }) => entry.name === 'plug');
    const upload = async () =>
      (
        await admin.client
          .post('/v1/admin/firmwares')
          .send({ classId: plugClass.id, name: 'plug', version: unique('v') })
          .expect(201)
      ).body;
    // One that never shipped, one that becomes the stable build, one newer than that.
    const forgotten = await upload();
    const stable = await upload();
    await admin.client
      .patch(`/v1/admin/device-classes/${plugClass.id}`)
      .send({ firmwareIds: { ...plugClass.firmwareIds, stable: stable.id } })
      .expect(200);
    const newer = await upload();

    try {
      const offered = (await owner.client.get(`/v1/devices/${device.deviceId}/firmwares`).expect(200)).body.items;
      const offeredIds = offered.map((build: { id: string }) => build.id);
      expect(offeredIds).toEqual(expect.arrayContaining([stable.id, newer.id]));
      expect(offeredIds).not.toContain(forgotten.id);
      expect(offered.find((build: { id: string }) => build.id === stable.id).channels).toEqual(['stable']);
      expect(offered.find((build: { id: string }) => build.id === newer.id).channels).toEqual([]);

      // What a channel hands out is said also where the build is not offered by hand, on every page of the list.
      await admin.client
        .patch(`/v1/admin/device-classes/${plugClass.id}`)
        .send({ firmwareIds: { ...plugClass.firmwareIds, stable: stable.id, beta: stable.id, alpha: forgotten.id } })
        .expect(200);
      const listed = (await owner.client.get(`/v1/devices/${device.deviceId}/firmwares`).query({ limit: 1 }).expect(200)).body;
      expect(listed.items).toHaveLength(1);
      expect(listed.current).toHaveLength(2);
      expect(listed.current).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: stable.id, channels: ['stable', 'beta'] }),
          expect.objectContaining({ id: forgotten.id, channels: ['alpha'] }),
        ]),
      );

      // An administrator is offered the same: the last stable builds and what came after, not every build.
      const asAdmin = (await admin.client.get(`/v1/devices/${device.deviceId}/firmwares`).expect(200)).body.items;
      expect(asAdmin.map((build: { id: string }) => build.id)).toEqual(offeredIds);

      const picked = await owner.client
        .patch(`/v1/devices/${device.deviceId}`)
        .send({ firmware: { channel: 'manual', targetId: newer.id } })
        .expect(200);
      expect(picked.body.firmware).toEqual({ channel: 'manual', targetId: newer.id });

      const refused = await owner.client
        .patch(`/v1/devices/${device.deviceId}`)
        .send({ firmware: { channel: 'manual', targetId: forgotten.id } })
        .expect(403);
      expect(refused.body.code).toBe('firmware_pin_admin_only');

      // A release channel decides the build itself, so nobody but the operator pins one beside it.
      await owner.client
        .patch(`/v1/devices/${device.deviceId}`)
        .send({ firmware: { channel: 'beta', targetId: stable.id } })
        .expect(403);

      // A channel chosen alone leaves the target as the server holds it - the
      // rollout moves it on its own, and the owner's page may not know yet.
      await admin.client
        .patch(`/v1/devices/${device.deviceId}`)
        .send({ firmware: { channel: 'stable', targetId: stable.id } })
        .expect(200);
      const followed = await owner.client
        .patch(`/v1/devices/${device.deviceId}`)
        .send({ firmware: { channel: 'alpha' } })
        .expect(200);
      expect(followed.body.firmware).toEqual({ channel: 'alpha', targetId: stable.id });

      // Any other build is the operator's to put a device on, by the API.
      const pinned = await admin.client
        .patch(`/v1/devices/${device.deviceId}`)
        .send({ firmware: { channel: 'manual', targetId: forgotten.id } })
        .expect(200);
      expect(pinned.body.firmware).toEqual({ channel: 'manual', targetId: forgotten.id });
    } finally {
      // The class goes back to its own stable build, so no other device of it is moved by this one.
      await admin.client.patch(`/v1/admin/device-classes/${plugClass.id}`).send({ firmwareIds: plugClass.firmwareIds }).expect(200);
    }
  });

  it('offers the same builds page after page: the cursor continues the offer rather than replacing it', async () => {
    const device = await provisionDevice(owner, 'plug');
    const admin = await loginAsAdmin();
    const classes = await admin.client.get('/v1/admin/device-classes').expect(200);
    const plugClass = classes.body.items.find((entry: { name: string }) => entry.name === 'plug');
    const upload = async () =>
      (
        await admin.client
          .post('/v1/admin/firmwares')
          .send({ classId: plugClass.id, name: 'plug', version: unique('v') })
          .expect(201)
      ).body;
    const forgotten = await upload();
    const stable = await upload();
    await admin.client
      .patch(`/v1/admin/device-classes/${plugClass.id}`)
      .send({ firmwareIds: { ...plugClass.firmwareIds, stable: stable.id } })
      .expect(200);
    const newer = await upload();

    try {
      const walked: string[] = [];
      let cursor: string | null = null;
      do {
        const page: { items: { id: string }[]; nextCursor: string | null } = (
          await owner.client
            .get(`/v1/devices/${device.deviceId}/firmwares`)
            .query({ limit: 1, ...(cursor ? { cursor } : {}) })
            .expect(200)
        ).body;
        walked.push(...page.items.map(build => build.id));
        cursor = page.nextCursor;
      } while (cursor !== null);

      expect(walked).toEqual(expect.arrayContaining([stable.id, newer.id]));
      expect(walked).not.toContain(forgotten.id);
    } finally {
      await admin.client.patch(`/v1/admin/device-classes/${plugClass.id}`).send({ firmwareIds: plugClass.firmwareIds }).expect(200);
    }
  });
});

describe('the settings of a stand-alone module', () => {
  const plugDocument = {
    workmode: 'co2',
    usedaynight: 0,
    daynight: { day: 21600, night: 79200 },
    co2: { mode: 'periodic', period: 30, duration: 5, on: 600, off: 1000 },
    fan: '',
  };

  it('changes a smart socket by name, its timer included, and keeps the rest of its document', async () => {
    const plug = await provisionDevice(owner, 'plug');
    await owner.client.put(`/v1/devices/${plug.deviceId}/configuration`).send({ configuration: plugDocument }).expect(200);

    const changed = await owner.client
      .patch(`/v1/devices/${plug.deviceId}/configuration`)
      .send({ set: { plugMode: 'timer', timerWindows: [{ ontime: 36000, duration: 15 }] } })
      .expect(200);
    expect(changed.body.configuration).toMatchObject({
      workmode: 'timer',
      timer: { timeframes: [{ ontime: 36000, duration: 15 }] },
      co2: { period: 30 },
    });
    expect(changed.body.control).toBeNull();

    const refused = await owner.client
      .patch(`/v1/devices/${plug.deviceId}/configuration`)
      .send({ set: { timerWindows: [{ ontime: 36000, duration: 0 }] } })
      .expect(400);
    expect(refused.body.status).toBe(400);
  });

  it('slows an AIR fan of the same owner while a socket doses CO2, and no fan of anybody else', async () => {
    const plug = await provisionDevice(owner, 'plug');
    const fan = await provisionDevice(owner, 'fan');
    await owner.client.put(`/v1/devices/${plug.deviceId}/configuration`).send({ configuration: plugDocument }).expect(200);
    await owner.client
      .put(`/v1/devices/${fan.deviceId}/configuration`)
      .send({ configuration: { mode: 0, min_speed: 30 } })
      .expect(200);

    const coupled = await owner.client.put(`/v1/devices/${plug.deviceId}/co2-fan`).send({ fanId: fan.deviceId, speed: 25 }).expect(200);
    expect(JSON.parse(coupled.body.configuration.fan)).toEqual({ device_id: fan.deviceId, speed: 25 });
    const slowed = await owner.client.get(`/v1/devices/${fan.deviceId}`).expect(200);
    expect(slowed.body.configuration.co2inject).toEqual({
      device_id: plug.deviceId,
      speed: 25,
      usedaynight: 0,
      day: 21600,
      night: 79200,
      period: 30,
      duration: 5,
    });

    const stranger = await createAccount('devices-fan-outsider');
    const theirs = await provisionDevice(stranger, 'fan');
    await owner.client.put(`/v1/devices/${plug.deviceId}/co2-fan`).send({ fanId: theirs.deviceId, speed: 25 }).expect(404);
    const notPlug = await owner.client.put(`/v1/devices/${fan.deviceId}/co2-fan`).send({ fanId: fan.deviceId, speed: 25 }).expect(422);
    expect(notPlug.body.code).toBe('not_a_plug');

    await owner.client.put(`/v1/devices/${plug.deviceId}/co2-fan`).send({ fanId: null, speed: 100 }).expect(200);
    expect((await owner.client.get(`/v1/devices/${fan.deviceId}`).expect(200)).body.configuration.co2inject).toEqual({});
  });
});

const aRule = () => ({
  name: 'Too hot',
  watch: { kind: 'reading', metric: 'temperature', upper: 30, lower: null },
  forSeconds: 60,
  severity: 'warning',
  enabled: true,
  cooldownSeconds: 600,
  repeatSeconds: 0,
  delivery: { mode: 'routing', custom: null },
});
