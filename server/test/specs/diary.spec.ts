import { anonymous, createAccount, demoSession, Session, unique } from '../support/api';
import { seedMeasurements, SeedPoint } from '../support/control';
import { provisionDevice } from '../support/device';
import { shareLinkOnGrow } from '../support/fixtures';
import { A_PICTURE } from '../support/pictures';

/**
 * The diary over HTTP: the timeline read and written, the diary by the day,
 * its pictures and the report.
 *
 * The unit suite has the arithmetic and the access matrix against a database.
 * What it cannot see is the measurement store, the picture store and the guards
 * a request passes on its way in, so what is checked here is the rest of the
 * way: that a day's climate and a chapter's day and night averages really come
 * back through Flux and are told apart by the light the device wrote rather
 * than by a clock, that a chapter is judged against the targets the phase
 * recorded, that an uploaded picture arrives and is stored as one, and that a
 * stranger is told the grow is not there.
 */

const MINUTES = 60_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const SAMPLE_MINUTES = 30;

const DAY_TEMPERATURE = 25;
const NIGHT_TEMPERATURE = 20;

let owner: Session;
let stranger: Session;
let growId: string;
let now: number;

/** A week on 12/12, sampled every half hour: twelve hours lit at the day target and twelve dark at the night one. */
const aWeek = (deviceId: string, until: number): SeedPoint[] => {
  const seeds: SeedPoint[] = [];

  for (let ago = 7 * 24 * 60; ago > 0; ago -= SAMPLE_MINUTES) {
    const lit = Math.floor(ago / 60) % 24 < 12;

    seeds.push({
      time: until - ago * MINUTES,
      device_id: deviceId,
      fields: { temperature: lit ? DAY_TEMPERATURE : NIGHT_TEMPERATURE, humidity: 55, out_light: lit ? 1 : 0 },
    });
  }

  return seeds;
};

/** A grow three weeks old that flipped to flower a week ago, in a tent whose controller has been keeping it. */
beforeAll(async () => {
  owner = await createAccount('diary-owner');
  stranger = await createAccount('diary-stranger');
  now = Date.now();

  const device = await provisionDevice(owner, 'controller');
  await owner.client
    .put(`/v1/devices/${device.deviceId}/configuration`)
    .send({ configuration: { day: { temperature: DAY_TEMPERATURE, humidity: 55 }, night: { temperature: NIGHT_TEMPERATURE, humidity: 55 } } })
    .expect(200);

  const spaceId = (await owner.client.get(`/v1/devices/${device.deviceId}`).expect(200)).body.spaceId;
  const startedAt = new Date(now - 20 * DAY_MS).toISOString();

  const grow = (
    await owner.client
      .post('/v1/grows')
      .send({ name: 'Diary run', type: 'photoperiod', spaceId, startedAt, plants: [{ strain: 'Amnesia', count: 2 }] })
      .expect(201)
  ).body;
  growId = grow.id;

  await owner.client.post(`/v1/grows/${growId}/phases`).send({ stage: 'vegetative', startedAt }).expect(201);
  await owner.client
    .post(`/v1/grows/${growId}/phases`)
    .send({ stage: 'flowering', startedAt: new Date(now - 6 * DAY_MS).toISOString() })
    .expect(201);

  await seedMeasurements(aWeek(device.deviceId, now));
});

describe('the diary by the day', () => {
  interface Day {
    dayNumber: number;
    climate: { temperature: number | null; humidity: number | null } | null;
    events: { kind: string }[];
  }

  it('is a card for every date the grow lived, newest first, in the weeks of its calendar', async () => {
    const page = (await owner.client.get(`/v1/grows/${growId}/diary?limit=1`).expect(200)).body;

    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({ weekNumber: 3, dayFrom: 15, dayTo: 21, stage: 'flowering', stageWeek: 1 });
    expect(page.items[0].days.map((day: Day) => day.dayNumber)).toEqual([21, 20, 19, 18, 17, 16, 15]);
    expect(page.nextCursor).not.toBeNull();
  });

  it('says how a day was and what the lamp did, through the store', async () => {
    const page = (await owner.client.get(`/v1/grows/${growId}/diary?limit=1`).expect(200)).body;
    // Yesterday: a whole date of twelve hours at each target.
    const yesterday: Day = page.items[0].days[1];

    expect(yesterday.climate?.temperature).toBeCloseTo((DAY_TEMPERATURE + NIGHT_TEMPERATURE) / 2, 0);
    expect(yesterday.climate?.humidity).toBe(55);
    expect(yesterday.events.some(event => event.kind === 'light')).toBe(true);
  });

  it('is not there for a stranger', async () => {
    await stranger.client.get(`/v1/grows/${growId}/diary`).expect(404);
  });
});

describe('the report', () => {
  it('is one chapter per phase, judged against the targets the phase recorded', async () => {
    const report = (await owner.client.get(`/v1/grows/${growId}/report`).expect(200)).body;

    expect(report).toMatchObject({ growId, name: 'Diary run', dayCount: 21, plantCount: 2, strains: ['Amnesia'] });
    expect(report.phases.map((chapter: { stage: string }) => chapter.stage)).toEqual(['flowering', 'vegetative']);
    expect(report.phases[0]).toMatchObject({ dayFrom: 15, dayTo: null, spaceIds: [expect.any(String)] });
    // Held at the target of whichever half of the cycle it was in, all week.
    expect(report.phases[0].inBandPercent).toBe(100);
  });

  it('states the photoperiod it measured', async () => {
    // The chapter's day and night averages are split by the lamp's switchings,
    // so the hours were read for every chapter and then dropped: the report
    // said nothing about light.
    const report = (await owner.client.get(`/v1/grows/${growId}/report`).expect(200)).body;

    expect(report.phases[0].lightHours).toBeCloseTo(12, 0);
  });

  it('is not there for a stranger', async () => {
    await stranger.client.get(`/v1/grows/${growId}/report`).expect(404);
  });
});

describe('the timeline', () => {
  it('answers the grow´s own lines, newest first', async () => {
    const page = (await owner.client.get(`/v1/entries?growId=${growId}`).expect(200)).body;

    expect(page.items.map((line: { kind: string; values: { stage: string } }) => [line.kind, line.values.stage])).toEqual([
      ['phase', 'flowering'],
      ['phase', 'vegetative'],
    ]);
    expect(page.items[0].authorId).toBe(owner.userId);
  });

  it('filters by kind, and refuses a kind that is not one', async () => {
    await owner.client.get(`/v1/entries?growId=${growId}&kinds=water`).expect(200);
    await owner.client.get(`/v1/entries?growId=${growId}&kinds=gardening`).expect(400);
  });

  it('is about exactly one thing', async () => {
    await owner.client.get('/v1/entries').expect(400);
  });

  it('is not there for a stranger', async () => {
    await stranger.client.get(`/v1/entries?growId=${growId}`).expect(404);
  });
});

/**
 * Writing it. The unit suite has the access matrix, the undo window and the
 * feed's arithmetic against a database; what only the wire shows is the shapes
 * a multipart upload arrives in, the global refusal a demo session meets, and
 * that a line written through `POST /entries` is one the timeline reads back.
 */
describe('writing the diary', () => {
  it('writes one line and reads it straight back off the timeline', async () => {
    const written = (
      await owner.client
        .post('/v1/entries')
        .send({ kind: 'note', growId, text: 'Topped the two in front.', values: { kind: 'note' } })
        .expect(201)
    ).body;

    expect(written).toMatchObject({ source: 'human', authorId: owner.userId, growId, text: 'Topped the two in front.' });
    expect(written.undoUntil).toEqual(expect.any(String));

    const page = (await owner.client.get(`/v1/entries?growId=${growId}&kinds=note`).expect(200)).body;
    expect(page.items.map((line: { id: string }) => line.id)).toEqual([written.id]);
  });

  /** The app sends a line again when the connection broke before the answer, and the diary held it twice. */
  it('writes a line that is sent again once, told by the id it was sent with and by nothing else', async () => {
    const line = { growId, occurredAt: new Date(now - 60_000).toISOString(), kind: 'water', values: { kind: 'water', litres: 2 } };
    const send = async (over: object = {}): Promise<string> =>
      (
        await owner.client
          .post('/v1/entries')
          .send({ ...line, ...over })
          .expect(201)
      ).body.id;
    const water = async (): Promise<string[]> =>
      (await owner.client.get(`/v1/entries?growId=${growId}&kinds=water`).expect(200)).body.items.map((one: { id: string }) => one.id);
    const before = (await water()).length;

    const first = await send({ sendId: 'a'.repeat(32) });
    expect(await send({ sendId: 'a'.repeat(32) })).toBe(first);
    expect(await water()).toHaveLength(before + 1);

    // Two cans of the same size in the same minute are two, and so are two from an app that gives no id.
    const second = await send({ sendId: 'b'.repeat(32) });
    expect(new Set([first, second, await send(), await send()]).size).toBe(4);

    // Sent again while the first is still being written.
    const together = await Promise.all(Array.from({ length: 4 }, () => send({ sendId: 'c'.repeat(32) })));
    expect(new Set(together).size).toBe(1);
    expect(await water()).toHaveLength(before + 5);

    // Taken back, it is no longer there, and sent once more it is written again.
    await owner.client.delete(`/v1/entries/${first}`).expect(204);
    expect(await send({ sendId: 'a'.repeat(32) })).not.toBe(first);
  });

  it('takes a picture in whatever the phone took it as, and stores one JPEG of it', async () => {
    // A PNG, so the JPEG that comes back proves the conversion rather than the passthrough.
    const picture = (
      await owner.client.post('/v1/media').field('kind', 'photo').field('growId', growId).attach('file', A_PICTURE, 'leaf.png').expect(201)
    ).body;

    expect(picture).toMatchObject({ kind: 'photo', mime: 'image/jpeg', growId, uploadedBy: owner.userId });

    const entry = (
      await owner.client
        .post('/v1/entries')
        .send({ kind: 'photo', growId, mediaIds: [picture.id], values: { kind: 'photo' } })
        .expect(201)
    ).body;
    expect(entry.mediaIds).toEqual([picture.id]);

    const bytes = await owner.client.get(`/v1/media/${picture.id}/content`).expect(200);
    expect(bytes.headers['content-type']).toContain('image/jpeg');
  });

  it('refuses a file that is not a picture at all', async () => {
    await owner.client
      .post('/v1/media')
      .field('kind', 'photo')
      .field('growId', growId)
      .attach('file', Buffer.from('not a picture'), 'notes.txt')
      .expect(422);
  });

  it('refuses a photo that is of nothing', async () => {
    await owner.client.post('/v1/media').field('kind', 'photo').attach('file', A_PICTURE, 'leaf.png').expect(400);
  });

  it('answers one line on its own, to whoever may read the diary it is in', async () => {
    const written = (
      await owner.client
        .post('/v1/entries')
        .send({ kind: 'training', growId, values: { kind: 'training' } })
        .expect(201)
    ).body;

    expect((await owner.client.get(`/v1/entries/${written.id}`).expect(200)).body).toMatchObject({ id: written.id, kind: 'training' });
    await stranger.client.get(`/v1/entries/${written.id}`).expect(404);
  });

  it('undoes one´s own line, and then says there is none', async () => {
    const entry = (
      await owner.client
        .post('/v1/entries')
        .send({ kind: 'water', growId, values: { kind: 'water', litres: 2 } })
        .expect(201)
    ).body;

    await owner.client.delete(`/v1/entries/${entry.id}`).expect(204);
    await owner.client.delete(`/v1/entries/${entry.id}`).expect(404);
  });

  /**
   * A plant deleted after a line named it: the line still records it, and correcting the line's words or figures sent
   * that plant again and was refused 404 - the line could never be put right. A plant it is newly about still has to
   * be there.
   */
  it('corrects a line that names a plant deleted since, keeping what it recorded', async () => {
    const plants: string[] = (await owner.client.get(`/v1/grows/${growId}/plants`).expect(200)).body.items.map((plant: { id: string }) => plant.id);
    const extra = (await owner.client.post(`/v1/grows/${growId}/plants`).send({ strain: 'Amnesia' }).expect(201)).body.id as string;
    const readings = [
      { key: 'ph', value: 6.2, plantId: plants[0] },
      { key: 'ph', value: 5.9, plantId: extra },
    ];
    const measured = (
      await owner.client
        .post('/v1/entries')
        .send({ kind: 'measurement', growId, plantIds: [plants[0], extra], values: { kind: 'measurement', readings } })
        .expect(201)
    ).body;
    const watered = (
      await owner.client
        .post('/v1/entries')
        .send({ kind: 'water', growId, plantIds: [plants[0], extra], values: { kind: 'water', litres: 1.5 } })
        .expect(201)
    ).body;
    await owner.client.delete(`/v1/plants/${extra}`).expect(204);

    const corrected = await owner.client
      .patch(`/v1/entries/${measured.id}`)
      .send({ growId, plantIds: [plants[0], extra], text: 'Second plant gone', values: { kind: 'measurement', readings } })
      .expect(200);
    expect(corrected.body).toMatchObject({ text: 'Second plant gone', plantIds: [plants[0], extra], values: { readings } });
    await owner.client
      .patch(`/v1/entries/${watered.id}`)
      .send({ growId, plantIds: [plants[0], extra], values: { kind: 'water', litres: 2 } })
      .expect(200);

    // A gone plant is no new subject of a line.
    const fresh = await owner.client
      .patch(`/v1/entries/${watered.id}`)
      .send({ plantIds: [plants[1], extra] })
      .expect(200);
    expect(fresh.body.plantIds).toEqual([plants[1], extra]);
    const refused = await owner.client
      .patch(`/v1/entries/${watered.id}`)
      .send({ plantIds: ['no-such-plant'] })
      .expect(404);
    expect(refused.body.code).toBe('plant_not_found');
  });

  it('refuses a watering of no water or of more than a tent is given, and names the end it broke', async () => {
    for (const [kind, litres, code] of [
      ['water', 999, 'too_big'],
      ['feed', 101, 'too_big'],
      ['water', 0, 'too_small'],
      ['water', -3, 'too_small'],
    ] as const) {
      const refused = await owner.client.post('/v1/entries').send({ kind, growId, values: { kind, litres } }).expect(400);
      expect(refused.body.code).toBe('validation_failed');
      expect(refused.body.errors).toEqual([expect.objectContaining({ field: 'values.litres', code })]);
    }

    await owner.client
      .post('/v1/entries')
      .send({ kind: 'water', growId, values: { kind: 'water', litres: 100 } })
      .expect(201);
  });

  it('is not there for a stranger, and not open to a demo session', async () => {
    const line = { kind: 'note', growId, values: { kind: 'note' } };

    await stranger.client.post('/v1/entries').send(line).expect(404);
    await (await demoSession()).client.post('/v1/entries').send(line).expect(403);
  });

  it('is read through a share link and never written through one', async () => {
    const token = unique('share');
    await shareLinkOnGrow(growId, token);

    await anonymous().get(`/v1/entries?growId=${growId}&share=${token}`).expect(200);
    await anonymous()
      .post('/v1/entries')
      .set('X-Share-Token', token)
      .send({ kind: 'note', growId, values: { kind: 'note' } })
      .expect(401);
  });
});

describe('the pictures of the diary', () => {
  it('are the diary´s weeks with each day´s picture and photo lines and no climate, for the owner and through a link', async () => {
    const picture = (
      await owner.client.post('/v1/media').field('kind', 'photo').field('growId', growId).attach('file', A_PICTURE, 'bud.png').expect(201)
    ).body;
    const photo = (
      await owner.client
        .post('/v1/entries')
        .send({ kind: 'photo', growId, mediaIds: [picture.id], values: { kind: 'photo' } })
        .expect(201)
    ).body;
    await owner.client
      .post('/v1/entries')
      .send({ kind: 'note', growId, text: 'No picture here', values: { kind: 'note' } })
      .expect(201);

    const diary = (await owner.client.get(`/v1/grows/${growId}/diary?limit=1`).expect(200)).body;
    const pictures = (await owner.client.get(`/v1/grows/${growId}/pictures?limit=1`).expect(200)).body;

    expect(pictures.nextCursor).toBe(diary.nextCursor);
    expect(pictures.items[0]).toMatchObject({ weekNumber: 3, dayFrom: 15, dayTo: 21, stage: 'flowering', stageWeek: 1 });
    expect(pictures.items[0].days.map((day: { dayNumber: number }) => day.dayNumber)).toEqual([21, 20, 19, 18, 17, 16, 15]);
    // Last in the file, so the lines the writing specs left are today's too: of them, only those with a picture.
    const today: { id: string; mediaIds: string[] }[] = pictures.items[0].days[0].entries;
    expect(today.map(line => line.id)).toContain(photo.id);
    expect(today.every(line => line.mediaIds.length > 0)).toBe(true);
    expect(diary.items[0].days[0].entries.filter((line: { mediaIds: string[] }) => line.mediaIds.length > 0)).toEqual(today);
    expect(Object.keys(pictures.items[0].days[0]).sort()).toEqual(['date', 'dayNumber', 'entries', 'still']);
    expect(pictures).not.toHaveProperty('people');

    const token = unique('pictures');
    await shareLinkOnGrow(growId, token);
    const linked = (await anonymous().get(`/v1/grows/${growId}/pictures?limit=1`).set('X-Share-Token', token).expect(200)).body;
    expect(linked.items[0].days[0].entries.map((line: { id: string }) => line.id)).toContain(photo.id);

    const earlier = (await owner.client.get(`/v1/grows/${growId}/pictures?limit=8&cursor=${pictures.nextCursor}`).expect(200)).body;
    expect(earlier.items.map((week: { weekNumber: number }) => week.weekNumber)).toEqual([2, 1]);
    expect(earlier.nextCursor).toBeNull();
  });

  it('are not there for a stranger', async () => {
    await stranger.client.get(`/v1/grows/${growId}/pictures`).expect(404);
  });
});
