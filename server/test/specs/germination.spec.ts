import { createAccount, Session } from '../support/api';
import { claimCodeOf, DeviceCredentials, DeviceType, provisionDevice, registerDevice, settle, startSimulator } from '../support/device';

/**
 * Germination over HTTP: the one meaning the stage has wherever it is chosen -
 * a climate preset, a grow's phase, the targets saved for it - for a fridge and
 * a tent controller alike. Germination is dark: the firmware's `breed` mode,
 * holding one temperature round the clock without light or CO2. Every other
 * stage brings the device back to its standard mode - where its climate is
 * written: a phase that is only recorded writes no device, whatever its stage.
 */

const HOUR = 3600;

let owner: Session;

const document = (over: Record<string, unknown> = {}) => ({
  workmode: 'small',
  day: { temperature: 25, humidity: 60 },
  night: { temperature: 20, humidity: 55 },
  co2: { target: 900 },
  daynight: { day: 6 * HOUR, night: 22 * HOUR },
  lights: { limit: 80, sunrise: 15, sunset: 15 },
  ...over,
});

/** A lamp module's document: flat, its window and its brightness at the top. */
const LAMP = { day: 7 * HOUR, night: 23 * HOUR, limit: 70, sunrise: 10, sunset: 10, max_temperature: 35 };

const configurationOf = async (device: DeviceCredentials) =>
  (await owner.client.get(`/v1/devices/${device.deviceId}/configuration`).expect(200)).body.configuration;

const controlOf = async (device: DeviceCredentials) => (await owner.client.get(`/v1/devices/${device.deviceId}`).expect(200)).body.control;

/** A device claimed into a place of its own, with a document of its own. */
const placed = async (type: DeviceType): Promise<{ device: DeviceCredentials; spaceId: string }> => {
  const device = await provisionDevice(owner, type);
  await owner.client.put(`/v1/devices/${device.deviceId}/configuration`).send({ configuration: document() }).expect(200);
  return { device, spaceId: (await owner.client.get(`/v1/devices/${device.deviceId}`).expect(200)).body.spaceId };
};

/** The rules the stage wrote on a device, by name, with what each watches. */
const stageRules = async (device: DeviceCredentials): Promise<Record<string, unknown>> => {
  const rules = (await owner.client.get(`/v1/devices/${device.deviceId}/alarm-rules`).expect(200)).body.items.filter(
    (rule: { origin: string }) => rule.origin === 'preset',
  );
  return Object.fromEntries(rules.map((rule: { name: string; watch: unknown }) => [rule.name, rule.watch]));
};

const growIn = async (spaceId: string): Promise<string> =>
  (
    await owner.client
      .post('/v1/grows')
      .send({ name: 'Seeds', type: 'photoperiod', plants: [{ strain: 'Gelato', count: 3 }], spaceId })
      .expect(201)
  ).body.id;

beforeAll(async () => {
  owner = await createAccount('germination-owner');
});

describe('the germination preset', () => {
  it.each<DeviceType>(['fridge', 'controller'])(
    'darkens a %s at the germination temperature, and leaves the rest of its climate for the seedling',
    async type => {
      const { device, spaceId } = await placed(type);

      await owner.client.post(`/v1/spaces/${spaceId}/preset-applications`).send({ stage: 'germination' }).expect(201);

      // 24 °C and 75 % in the night's place (owner's decision G3); the day, the lamp and the light hours stay for the seedling.
      expect(await configurationOf(device)).toMatchObject({
        workmode: 'breed',
        night: { temperature: 24, humidity: 75 },
        day: { temperature: 25, humidity: 60 },
        lights: { limit: 80 },
        daynight: { day: 6 * HOUR, night: 22 * HOUR },
      });
      expect(await controlOf(device)).toMatchObject({
        running: true,
        mode: 'germination',
        afterGermination: { nightTemperature: 20, nightHumidity: 55 },
      });

      await owner.client.post(`/v1/spaces/${spaceId}/preset-applications`).send({ stage: 'seedling' }).expect(201);

      expect(await configurationOf(device)).toMatchObject({
        workmode: 'small',
        day: { temperature: 24, humidity: 70 },
        night: { temperature: 21, humidity: 65 },
        lights: { limit: 40 },
      });
      expect(await controlOf(device)).toMatchObject({ mode: 'standard' });
    },
  );

  /**
   * Germination is dark for every lamp of the place (ADR 0007): a lamp module beside the controller has a brightness of
   * its own that no work mode reaches, and burnt on under "Keimung · dunkel". It goes to nothing with the place, one
   * that joins later too, and has its brightness back with the next climate or once it has left.
   */
  it('darkens every lamp module of the place with it, one that joins later too, and gives their light back after', async () => {
    const { device, spaceId } = await placed('controller');
    const lamp = async () => {
      const one = await registerDevice('light');
      await owner.client
        .post('/v1/devices/claims')
        .send({ code: await claimCodeOf(one.deviceId), joinSpaceId: spaceId })
        .expect(201);
      return one;
    };
    const first = await lamp();
    await owner.client.put(`/v1/devices/${first.deviceId}/configuration`).send({ configuration: LAMP }).expect(200);

    await owner.client.post(`/v1/spaces/${spaceId}/preset-applications`).send({ stage: 'germination' }).expect(201);
    expect(await configurationOf(first)).toMatchObject({ limit: 0, day: 7 * HOUR, night: 23 * HOUR });
    expect(await configurationOf(device)).toMatchObject({ workmode: 'breed' });

    // One claimed now has no settings yet: it is put dark as its first arrive, as the hardware sends them.
    const later = await lamp();
    const sim = await startSimulator(later);
    try {
      await settle();
      await sim.publish('fetch', { firmware_id: 'lamp', configuration: LAMP });
      for (let tries = 0; tries < 50 && (await configurationOf(later))?.limit !== 0; tries++) await settle(100);
    } finally {
      await sim.close();
    }
    expect(await configurationOf(later)).toMatchObject({ limit: 0 });
    // Taken out of the place, a lamp has its light back.
    await owner.client.patch(`/v1/devices/${later.deviceId}`).send({ spaceId: null }).expect(200);
    expect(await configurationOf(later)).toMatchObject({ limit: 70 });

    await owner.client.post(`/v1/spaces/${spaceId}/preset-applications`).send({ stage: 'seedling' }).expect(201);
    expect(await configurationOf(first)).toMatchObject({ limit: 70 });
  });

  /**
   * A lamp lit in a germinating place - by hand since, or never handed the dark - is brought back in line by applying
   * "Keimung · dunkel" again from Steuerung, which saves the targets with the preset; its kept brightness is served, and
   * its rules page says the place germinates, which its "too humid" rests by.
   */
  it('brings a lamp that burns where the place germinates back in line when germination is applied again', async () => {
    const { device, spaceId } = await placed('controller');
    const lamp = await registerDevice('light');
    await owner.client
      .post('/v1/devices/claims')
      .send({ code: await claimCodeOf(lamp.deviceId), joinSpaceId: spaceId })
      .expect(201);
    await owner.client.put(`/v1/devices/${lamp.deviceId}/configuration`).send({ configuration: LAMP }).expect(200);
    await owner.client.post(`/v1/spaces/${spaceId}/preset-applications`).send({ stage: 'germination' }).expect(201);
    expect((await owner.client.get(`/v1/devices/${lamp.deviceId}`).expect(200)).body.state).toMatchObject({ limitBeforeDark: 70 });
    expect((await owner.client.get(`/v1/devices/${lamp.deviceId}/alarm-rules`).expect(200)).body.germination).toEqual({
      warnTooHumid: false,
      humidifierHolds: true,
    });

    await owner.client
      .put(`/v1/devices/${lamp.deviceId}/configuration`)
      .send({ configuration: { ...LAMP, limit: 90 } })
      .expect(200);
    await owner.client
      .put(`/v1/devices/${device.deviceId}/configuration`)
      .send({ configuration: await configurationOf(device), germination: true, preset: { stage: 'germination', preset: null } })
      .expect(200);

    expect(await configurationOf(lamp)).toMatchObject({ limit: 0 });
    await owner.client.post(`/v1/spaces/${spaceId}/preset-applications`).send({ stage: 'seedling' }).expect(201);
    expect(await configurationOf(lamp)).toMatchObject({ limit: 70 });
    expect((await owner.client.get(`/v1/devices/${lamp.deviceId}/alarm-rules`).expect(200)).body).toMatchObject({
      germination: null,
      regulationOff: false,
    });
    await owner.client
      .patch(`/v1/devices/${device.deviceId}/configuration`)
      .send({ set: { control: false } })
      .expect(200);
    expect((await owner.client.get(`/v1/devices/${lamp.deviceId}/alarm-rules`).expect(200)).body).toMatchObject({ regulationOff: true });
  });

  /** Drying is as dark for a lamp module as germination (Chris, 2026-11-15). */
  it('darkens every lamp module of the place while it dries too, and gives their light back when the drying ends', async () => {
    const { device, spaceId } = await placed('controller');
    const lamp = await registerDevice('light');
    await owner.client
      .post('/v1/devices/claims')
      .send({ code: await claimCodeOf(lamp.deviceId), joinSpaceId: spaceId })
      .expect(201);
    await owner.client.put(`/v1/devices/${lamp.deviceId}/configuration`).send({ configuration: LAMP }).expect(200);

    await owner.client.post(`/v1/spaces/${spaceId}/preset-applications`).send({ stage: 'drying' }).expect(201);
    expect(await configurationOf(device)).toMatchObject({ workmode: 'dry' });
    expect(await configurationOf(lamp)).toMatchObject({ limit: 0 });

    await owner.client.post(`/v1/spaces/${spaceId}/preset-applications`).send({ stage: 'flowering' }).expect(201);
    expect(await configurationOf(lamp)).toMatchObject({ limit: 70 });
  });

  it('brings a fridge back onto its energy saving when germination ends', async () => {
    const { device, spaceId } = await placed('fridge');
    await owner.client
      .patch(`/v1/devices/${device.deviceId}/configuration`)
      .send({ set: { energySaving: true } })
      .expect(200);

    await owner.client.post(`/v1/spaces/${spaceId}/preset-applications`).send({ stage: 'germination' }).expect(201);
    expect((await configurationOf(device)).workmode).toBe('breed');

    await owner.client.post(`/v1/spaces/${spaceId}/preset-applications`).send({ stage: 'vegetative' }).expect(201);
    expect((await configurationOf(device)).workmode).toBe('full');
    expect(await controlOf(device)).toMatchObject({ mode: 'standard', energySaving: true });
  });

  it('watches the temperature it holds, and the air past where seeds go mouldy', async () => {
    const { device, spaceId } = await placed('controller');
    await growIn(spaceId);

    await owner.client.post(`/v1/spaces/${spaceId}/preset-applications`).send({ stage: 'germination' }).expect(201);

    const rules = (await owner.client.get(`/v1/devices/${device.deviceId}/alarm-rules`).expect(200)).body.items.filter(
      (rule: { origin: string }) => rule.origin === 'preset',
    );
    const watched = Object.fromEntries(rules.map((rule: { name: string; watch: unknown }) => [rule.name, rule.watch]));
    expect(Object.keys(watched).sort()).toEqual(['CO₂ too high', 'Too cold', 'Too hot', 'Too humid']);
    expect(watched['Too hot']).toMatchObject({ metric: 'temperature', upper: 29 });
    expect(watched['Too cold']).toMatchObject({ metric: 'temperature', lower: 20 });
    // It rests unless the grower asks to be warned (`a "too humid" alarm in germination` below).
    expect(watched['Too humid']).toMatchObject({ metric: 'humidity', upper: 90, lower: null });
  });
});

describe('a grow entering germination', () => {
  it('darkens the place where its climate is asked for, and the next stage brings the light back only with its climate', async () => {
    const { device, spaceId } = await placed('fridge');
    const grow = await growIn(spaceId);

    await owner.client.post(`/v1/grows/${grow}/phases`).send({ stage: 'germination', climate: true }).expect(201);
    const dark = await configurationOf(device);
    expect(dark).toMatchObject({ workmode: 'breed', night: { temperature: 24 } });

    // The seedling stage as a record: the device goes on germinating, and what it will come back to is still kept.
    await owner.client.post(`/v1/grows/${grow}/phases`).send({ stage: 'seedling' }).expect(201);
    expect(await configurationOf(device)).toEqual(dark);
    expect((await controlOf(device)).afterGermination).toBeDefined();

    // The vegetative stage with its climate: the light is back.
    await owner.client.post(`/v1/grows/${grow}/phases`).send({ stage: 'vegetative', climate: true }).expect(201);
    expect(await configurationOf(device)).toMatchObject({ workmode: 'small' });
    expect((await controlOf(device)).afterGermination).toBeUndefined();
  });

  it('darkens nothing where only the phase is written', async () => {
    const { device, spaceId } = await placed('controller');
    const grow = await growIn(spaceId);

    await owner.client.post(`/v1/grows/${grow}/phases`).send({ stage: 'germination' }).expect(201);

    expect(await configurationOf(device)).toMatchObject({ workmode: 'small', night: { temperature: 20 } });
    const read = (await owner.client.get(`/v1/grows/${grow}`).expect(200)).body;
    expect(read.summary.stage).toBe('germination');
  });

  it('leaves the alarms of a device that keeps its light where only the phase is written', async () => {
    const { device, spaceId } = await placed('controller');
    const grow = await growIn(spaceId);
    await owner.client.post(`/v1/grows/${grow}/phases`).send({ stage: 'flowering', climate: true }).expect(201);
    const flowering = await stageRules(device);
    expect(Object.keys(flowering).sort()).toEqual(['CO₂ too high', 'Too cold', 'Too hot', 'Too humid']);

    await owner.client.post(`/v1/grows/${grow}/phases`).send({ stage: 'germination' }).expect(201);

    // "Too cold" under 20 °C would trip every flowering night, which keeps its 18 °C.
    expect(await stageRules(device)).toEqual(flowering);
  });

  it('takes the germination alarms where the device already germinates, or the climate follows the phase', async () => {
    const dark = await placed('controller');
    const seeds = await growIn(dark.spaceId);
    await owner.client
      .put(`/v1/devices/${dark.device.deviceId}/configuration`)
      .send({ configuration: document({ night: { temperature: 24, humidity: 55 } }), germination: true })
      .expect(200);
    await owner.client.post(`/v1/grows/${seeds}/phases`).send({ stage: 'germination' }).expect(201);
    expect(Object.keys(await stageRules(dark.device)).sort()).toEqual(['CO₂ too high', 'Too cold', 'Too hot', 'Too humid']);

    // The new-grow sheet: the phase recorded first, and the place put on its climate a moment later.
    const lit = await placed('fridge');
    const sown = await growIn(lit.spaceId);
    await owner.client.post(`/v1/grows/${sown}/phases`).send({ stage: 'germination' }).expect(201);
    expect(await stageRules(lit.device)).toEqual({});
    await owner.client.post(`/v1/spaces/${lit.spaceId}/preset-applications`).send({ stage: 'germination' }).expect(201);
    expect(await configurationOf(lit.device)).toMatchObject({ workmode: 'breed' });
    expect(await stageRules(lit.device)).toMatchObject({ 'Too cold': { lower: 20 }, 'Too hot': { upper: 29 }, 'Too humid': { upper: 90 } });
  });
});

/**
 * "Lassen, wie sie sind": a phase without a climate is a record. Drying entered so once put the tent into drying and
 * its light off, and taking the phase back left it there. So the route is asked for every stage, over a device that
 * runs its light, one that dries and one that germinates: the document is the same before and after.
 */
describe('a phase entered without its climate', () => {
  const STAGES = ['germination', 'seedling', 'vegetative', 'flowering', 'drying', 'curing'];
  const held = { lit: {}, drying: { drying: true }, germinating: { germination: true } };

  it.each(Object.keys(held) as (keyof typeof held)[])(
    'writes nothing to a device that is %s, whatever the stage, and is the grower´s own',
    async how => {
      const { device, spaceId } = await placed('controller');
      await owner.client
        .put(`/v1/devices/${device.deviceId}/configuration`)
        .send({ configuration: document(), ...held[how] })
        .expect(200);
      const before = await configurationOf(device);
      const grow = await growIn(spaceId);

      for (const stage of STAGES) {
        const phase = (await owner.client.post(`/v1/grows/${grow}/phases`).send({ stage, preset: null }).expect(201)).body;
        expect(await configurationOf(device)).toEqual(before);
        expect(phase).toMatchObject({ stage, source: 'human', setBy: owner.userId });
      }

      // Taking the last one back writes nothing either.
      const read = (await owner.client.get(`/v1/grows/${grow}`).expect(200)).body;
      await owner.client.delete(`/v1/grows/${grow}/phases/${read.phases.at(-1).id}`).expect(204);
      expect(await configurationOf(device)).toEqual(before);
    },
  );

  it.each(STAGES)('writes the climate of %s where it is asked for, with the stage´s own mode, and the phase is still the grower´s', async stage => {
    const { device, spaceId } = await placed('controller');
    const grow = await growIn(spaceId);

    const phase = (await owner.client.post(`/v1/grows/${grow}/phases`).send({ stage, climate: true }).expect(201)).body;

    const expected = stage === 'curing' ? 'small' : stage === 'drying' ? 'dry' : stage === 'germination' ? 'breed' : 'small';
    expect((await configurationOf(device)).workmode).toBe(expected);
    expect(phase).toMatchObject({ stage, source: 'human', setBy: owner.userId });
    expect((await owner.client.get(`/v1/grows/${grow}`).expect(200)).body.summary.isAuto).toBe(false);
  });

  it('leaves the alarms of a lit tent as they are where drying is only recorded', async () => {
    const { device, spaceId } = await placed('controller');
    const grow = await growIn(spaceId);
    await owner.client.post(`/v1/grows/${grow}/phases`).send({ stage: 'flowering', climate: true }).expect(201);
    const flowering = await stageRules(device);

    await owner.client.post(`/v1/grows/${grow}/phases`).send({ stage: 'drying' }).expect(201);

    expect(await stageRules(device)).toEqual(flowering);
  });
});

describe('the targets saved for germination', () => {
  it('germinate in the dark, and come back to the standard mode when saved for anything else', async () => {
    const { device } = await placed('controller');

    await owner.client
      .put(`/v1/devices/${device.deviceId}/configuration`)
      .send({ configuration: document({ night: { temperature: 24, humidity: 55 } }), germination: true })
      .expect(200);
    expect(await configurationOf(device)).toMatchObject({ workmode: 'breed', night: { temperature: 24 } });

    // Saved without saying, it goes on germinating.
    await owner.client
      .put(`/v1/devices/${device.deviceId}/configuration`)
      .send({ configuration: document({ night: { temperature: 23, humidity: 55 } }) })
      .expect(200);
    expect(await configurationOf(device)).toMatchObject({ workmode: 'breed', night: { temperature: 23 } });

    await owner.client
      .put(`/v1/devices/${device.deviceId}/configuration`)
      .send({ configuration: document({ night: { temperature: 21, humidity: 65 } }), germination: false, drying: false })
      .expect(200);
    expect(await configurationOf(device)).toMatchObject({ workmode: 'small', night: { temperature: 21 } });
  });
});

describe('the operating mode of a tent controller', () => {
  it('offers germination in the dark and the greenhouse mode beside the standard', async () => {
    const { device } = await placed('controller');

    const answer = await owner.client
      .patch(`/v1/devices/${device.deviceId}/configuration`)
      .send({ set: { mode: 'germination' } })
      .expect(200);
    expect(answer.body.control).toMatchObject({ running: true, mode: 'germination' });
    // The mode keeps the night's temperature, and brings germination's humidity for a humidifier to hold.
    expect(answer.body.configuration).toMatchObject({ workmode: 'breed', night: { temperature: 20, humidity: 75 } });

    await owner.client
      .patch(`/v1/devices/${device.deviceId}/configuration`)
      .send({ set: { mode: 'standard' } })
      .expect(200);
    // Begun where no climate had a name, it ends on "Sämling · mit Licht" (Chris, 2026-11-16).
    expect(await configurationOf(device)).toMatchObject({
      workmode: 'small',
      day: { temperature: 24, humidity: 70 },
      night: { temperature: 21, humidity: 65 },
    });

    // The display offers the greenhouse mode, so the app does too.
    const greenhouse = await owner.client
      .patch(`/v1/devices/${device.deviceId}/configuration`)
      .send({ set: { mode: 'greenhouse' } })
      .expect(200);
    expect(greenhouse.body.control).toMatchObject({ running: true, mode: 'greenhouse' });
    expect(await configurationOf(device)).toMatchObject({ workmode: 'temp', night: { temperature: 21 } });
  });
});

/**
 * What germination does about the humidity (owner's decision G2): the grower
 * chooses whether the "too humid" alarms go on warning and whether a
 * humidifier socket goes on holding the night's humidity. Chosen wherever
 * germination is set - the targets, the operating mode, a phase or a preset
 * with its climate, a plan step - and kept on the device.
 */
describe('the choices germination makes about the humidity', () => {
  const bandOf = async (device: DeviceCredentials) => (await configurationOf(device)).daynight?.targetHumidityDiff;

  it('rest the alarms and keep a humidifier holding until somebody says otherwise, and are kept where the targets are saved', async () => {
    const { device } = await placed('controller');
    expect((await controlOf(device)).germinationChoices).toEqual({ warnTooHumid: false, humidifierHolds: true });

    await owner.client
      .put(`/v1/devices/${device.deviceId}/configuration`)
      .send({
        configuration: document({ night: { temperature: 24, humidity: 80 } }),
        germination: true,
        germinationChoices: { warnTooHumid: true, humidifierHolds: true },
      })
      .expect(200);

    expect(await controlOf(device)).toMatchObject({ mode: 'germination', germinationChoices: { warnTooHumid: true, humidifierHolds: true } });
    // The humidity a humidifier holds is the night's, written as the page showed it.
    expect(await configurationOf(device)).toMatchObject({ workmode: 'breed', night: { temperature: 24, humidity: 80 } });
  });

  it('rest a humidifier for the germination a preset starts, and only for germination', async () => {
    const { device, spaceId } = await placed('controller');

    await owner.client
      .post(`/v1/spaces/${spaceId}/preset-applications`)
      .send({ stage: 'germination', germinationChoices: { humidifierHolds: false } })
      .expect(201);
    expect(await bandOf(device)).toBe(100);
    expect((await controlOf(device)).germinationChoices).toEqual({ warnTooHumid: false, humidifierHolds: false });

    // The seedling brings the light back, and the humidifier holds again with the band it had.
    await owner.client
      .post(`/v1/spaces/${spaceId}/preset-applications`)
      .send({ stage: 'seedling', germinationChoices: { warnTooHumid: true } })
      .expect(201);
    expect(await bandOf(device)).not.toBe(100);
    // The choice was for that germination, and a choice sent with another stage is none: the defaults hold again.
    expect((await controlOf(device)).germinationChoices).toEqual({ warnTooHumid: false, humidifierHolds: true });
  });

  it('come with a phase that writes the germination climate, and with the operating mode by name', async () => {
    const { device, spaceId } = await placed('fridge');
    const grow = await growIn(spaceId);

    await owner.client
      .post(`/v1/grows/${grow}/phases`)
      .send({ stage: 'germination', climate: true, germinationChoices: { warnTooHumid: true, humidifierHolds: false } })
      .expect(201);
    expect(await controlOf(device)).toMatchObject({ mode: 'germination', germinationChoices: { warnTooHumid: true, humidifierHolds: false } });
    expect(await bandOf(device)).toBe(100);

    const answer = await owner.client
      .patch(`/v1/devices/${device.deviceId}/configuration`)
      .send({ set: { germinationHumidifier: true, germinationWarnTooHumid: false } })
      .expect(200);
    expect(answer.body.control.germinationChoices).toEqual({ warnTooHumid: false, humidifierHolds: true });
    expect(await bandOf(device)).toBe(5);
  });

  it('hold germination´s own humidity with a humidifier, sent as the night´s and resting at nothing', async () => {
    const { device, spaceId } = await placed('fridge');
    const simulator = await startSimulator(device);
    try {
      await settle();
      await owner.client.post(`/v1/spaces/${spaceId}/preset-applications`).send({ stage: 'germination' }).expect(201);
      const held = JSON.parse((await simulator.waitFor('configuration', 10_000, payload => JSON.parse(payload).workmode === 'breed')).payload);
      expect(held).toMatchObject({ workmode: 'breed', night: { temperature: 24, humidity: 75 } });
      // The fridge is tuned from the night it holds, which leaves its humidifier the five points the help promises.
      expect(held.daynight).toMatchObject({ targetHumidityDiff: 5 });

      simulator.clear();
      await owner.client
        .patch(`/v1/devices/${device.deviceId}/configuration`)
        .send({ set: { germinationHumidifier: false } })
        .expect(200);
      const resting = JSON.parse((await simulator.waitFor('configuration')).payload);
      expect(resting).toMatchObject({ night: { humidity: 0 }, daynight: { targetHumidityDiff: 100 } });
      // What the grower is shown, and what comes back once the humidifier may hold again, is germination's 75 %.
      expect(await configurationOf(device)).toMatchObject({ night: { temperature: 24, humidity: 75 } });
    } finally {
      await simulator.close();
    }
  });

  it('are kept on a germination step of a plan, and on no other', async () => {
    const { device } = await placed('controller');
    const choices = { warnTooHumid: true, humidifierHolds: false };

    const plan = await owner.client
      .put(`/v1/devices/${device.deviceId}/plan`)
      .send({
        templateId: null,
        name: 'Seeds',
        loop: false,
        notify: { mode: 'off', email: null, writeEntries: false },
        steps: [
          {
            name: 'Keimung',
            stage: 'germination',
            duration: { value: 4, unit: 'days' },
            settings: { night: { temperature: 24 } },
            waitForConfirmation: false,
            confirmationMessage: null,
            germinationChoices: choices,
          },
          {
            name: 'Sämling',
            stage: 'seedling',
            duration: { value: 2, unit: 'weeks' },
            settings: {},
            waitForConfirmation: false,
            confirmationMessage: null,
            germinationChoices: choices,
          },
        ],
      })
      .expect(200);

    expect(plan.body.steps.map((step: { germinationChoices: unknown }) => step.germinationChoices)).toEqual([choices, null]);
  });

  it('rest the stage´s "too humid" while the device germinates, give one to a device asked to warn, and leave a person´s own awake', async () => {
    const { device } = await placed('controller');
    const simulator = await startSimulator(device);
    const alertsOf = async (ruleId: string) =>
      (
        (await owner.client.get(`/v1/alerts?deviceId=${device.deviceId}`).expect(200)).body.items as {
          ruleId: string;
          resolvedAt: string | null;
          rested: boolean;
          watched: { watch: { upper: number } };
        }[]
      ).filter(alert => alert.ruleId === ruleId);
    try {
      await settle();
      const own = (
        await owner.client
          .post(`/v1/devices/${device.deviceId}/alarm-rules`)
          .send({
            name: 'Zu feucht',
            watch: { kind: 'reading', metric: 'humidity', upper: 70, lower: null },
            forSeconds: 0,
            severity: 'warning',
            enabled: true,
            cooldownSeconds: 0,
            repeatSeconds: 0,
            delivery: { mode: 'routing', custom: null },
          })
          .expect(201)
      ).body;
      await owner.client
        .patch(`/v1/devices/${device.deviceId}/configuration`)
        .send({ set: { mode: 'germination' } })
        .expect(200);

      // An alarm a person set up is theirs, and watches through germination.
      await simulator.reportStatus({ temperature: 24, humidity: 92 });
      await settle(1500);
      expect(await alertsOf(own.id)).toHaveLength(1);

      // Asked to warn, a device whose germination no phase wrote gets the stage's "too humid", at germination's line.
      await owner.client
        .patch(`/v1/devices/${device.deviceId}/configuration`)
        .send({ set: { germinationWarnTooHumid: true } })
        .expect(200);
      const rules = (await owner.client.get(`/v1/devices/${device.deviceId}/alarm-rules`).expect(200)).body.items as {
        id: string;
        origin: string;
        watch: { metric: string; upper: number };
      }[];
      const stage = rules.find(one => one.origin === 'preset' && one.watch.metric === 'humidity')!;
      expect(stage.watch).toMatchObject({ upper: 90 });
      // Twenty minutes is longer than a test waits; what a person sets on a stage's rule stays the stage's rule.
      await owner.client.patch(`/v1/alarm-rules/${stage.id}`).send({ forSeconds: 0 }).expect(200);

      await simulator.reportStatus({ temperature: 24, humidity: 93 });
      await settle(1500);
      const raised = await alertsOf(stage.id);
      expect(raised).toHaveLength(1);
      expect(raised[0]).toMatchObject({ resolvedAt: null, rested: false, watched: { watch: { upper: 90 } } });

      // Told to rest, the open alert goes quiet with the save, said to have rested rather than resolved.
      await owner.client
        .patch(`/v1/devices/${device.deviceId}/configuration`)
        .send({ set: { germinationWarnTooHumid: false } })
        .expect(200);
      const rested = await alertsOf(stage.id);
      expect(rested).toHaveLength(1);
      expect(rested[0].resolvedAt).not.toBeNull();
      expect(rested[0].rested).toBe(true);
    } finally {
      await simulator.close();
    }
  });
});

/**
 * A phase chosen at the claim, before the device first reported, had nothing to be written into: the device kept its
 * own figures, nothing said so, and Start called them "Alles im Ziel". The place keeps the climate it was put on, and
 * the device is put on it as its first settings arrive.
 */
describe('a climate chosen before the device first sent its settings', () => {
  it('reaches the device with its first settings, and names the preset it was put on', async () => {
    const device = await provisionDevice(owner, 'controller');
    const spaceId = (await owner.client.get(`/v1/devices/${device.deviceId}`).expect(200)).body.spaceId;
    const applied = await owner.client.post(`/v1/spaces/${spaceId}/preset-applications`).send({ stage: 'seedling' }).expect(201);
    expect(applied.body.deviceIds).toEqual([]);
    // Said while it waits - "Sämling wird gesetzt, sobald …" -, and no longer once it is set.
    const awaited = async () => (await owner.client.get(`/v1/devices/${device.deviceId}`).expect(200)).body.state.awaitedClimate;
    expect(await awaited()).toEqual({ stage: 'seedling', preset: null });

    const sim = await startSimulator(device);
    try {
      await settle();
      await sim.publish('fetch', { firmware_id: 'awaited-climate', configuration: document() });
      for (let tries = 0; tries < 50 && (await controlOf(device))?.preset?.stage !== 'seedling'; tries++) await settle(100);

      expect(await controlOf(device)).toMatchObject({ preset: { stage: 'seedling' } });
      expect(await awaited()).toBeNull();
      expect(await configurationOf(device)).toMatchObject({
        day: { temperature: 24, humidity: 70 },
        night: { temperature: 21, humidity: 65 },
        lights: { limit: 40 },
      });
    } finally {
      await sim.close();
    }
  });

  /**
   * The settings are held to its type and sent back before the climate is written, and the server hears both sends: the
   * first of them says "small", which is no word from the device that the spell is over.
   */
  it('keeps a fridge germinating or drying that is put on it with its first settings', async () => {
    for (const [stage, workmode] of [
      ['germination', 'breed'],
      ['drying', 'dry'],
    ]) {
      const device = await provisionDevice(owner, 'fridge');
      const spaceId = (await owner.client.get(`/v1/devices/${device.deviceId}`).expect(200)).body.spaceId;
      await owner.client.post(`/v1/spaces/${spaceId}/preset-applications`).send({ stage }).expect(201);

      const sim = await startSimulator(device);
      try {
        await settle();
        await sim.publish('fetch', { firmware_id: 'awaited-spell', configuration: document() });
        for (let tries = 0; tries < 50 && (await configurationOf(device))?.workmode !== workmode; tries++) await settle(100);
        await settle(1000);

        expect(await configurationOf(device)).toMatchObject({ workmode });
        expect(await controlOf(device)).toMatchObject({ preset: { stage } });
      } finally {
        await sim.close();
      }
    }
  });

  /** "Was wächst hier?" sets the phase and its climate in one answer: the grow's phase waits on the device all the same. */
  it('reaches it from the phase a new grow is started in, as from a preset applied to the place', async () => {
    const device = await provisionDevice(owner, 'controller');
    const spaceId = (await owner.client.get(`/v1/devices/${device.deviceId}`).expect(200)).body.spaceId;
    const grow = (
      await owner.client
        .post('/v1/grows')
        .send({ name: 'Awaited run', type: 'photoperiod', plants: [{ strain: 'Amnesia', count: 1 }], spaceId })
        .expect(201)
    ).body;
    await owner.client.post(`/v1/grows/${grow.id}/phases`).send({ stage: 'vegetative', preset: null, climate: true }).expect(201);

    const sim = await startSimulator(device);
    try {
      await settle();
      await sim.publish('fetch', { firmware_id: 'awaited-phase', configuration: document() });
      for (let tries = 0; tries < 50 && (await controlOf(device))?.preset?.stage !== 'vegetative'; tries++) await settle(100);

      expect(await controlOf(device)).toMatchObject({ preset: { stage: 'vegetative' } });
    } finally {
      await sim.close();
    }
  });
});
