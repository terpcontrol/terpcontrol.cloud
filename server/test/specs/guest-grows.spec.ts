import { createAccount, Session } from '../support/api';
import { provisionDevice } from '../support/device';
import { setRow } from '../support/fixtures';
import { A_JPEG } from '../support/pictures';

/**
 * A guest's grow in a host's place, as the host meets it.
 *
 * The owner of the place sees it, also once the guest is gone, and it does not lose its place. They read it, write into
 * it, end it and move it; deleting, publishing, sharing and exporting it stays with whose grow it is (Chris, 2026-12-22).
 */

const daysAgo = (days: number): string => new Date(Date.now() - days * 24 * 3600 * 1000).toISOString();

interface World {
  host: Session;
  guest: Session;
  tent: string;
  other: string;
  device: string;
  grow: string;
  note: string;
}

const world = async (name: string): Promise<World> => {
  const [host, guest] = [await createAccount(`${name}-host`), await createAccount(`${name}-guest`)];
  const { deviceId } = await provisionDevice(host, 'controller');
  await host.client
    .put(`/v1/devices/${deviceId}/configuration`)
    .send({ configuration: { day: { temperature: 24, humidity: 55 }, night: { temperature: 20, humidity: 55 } } })
    .expect(200);
  const tent = (await host.client.get(`/v1/devices/${deviceId}`).expect(200)).body.spaceId as string;
  const other = (await host.client.post('/v1/spaces').send({ name: 'Second tent', kind: 'tent' }).expect(201)).body.id as string;

  const { code } = (await host.client.post(`/v1/spaces/${tent}/invites`).send({ role: 'can_manage' }).expect(201)).body;
  await guest.client.post(`/v1/invites/${code}/acceptances`).expect(201);
  const plants = [{ strain: 'Amnesia', count: 2 }];
  const grow = (
    await guest.client
      .post('/v1/grows')
      .send({ name: 'Guest run', type: 'photoperiod', startedAt: daysAgo(10), plants, spaceId: tent })
      .expect(201)
  ).body.id as string;
  await guest.client
    .post(`/v1/grows/${grow}/phases`)
    .send({ stage: 'vegetative', startedAt: daysAgo(10) })
    .expect(201);
  const note = (
    await guest.client
      .post('/v1/entries')
      .send({ kind: 'note', growId: grow, spaceId: tent, text: 'As the guest wrote it', values: { kind: 'note' } })
      .expect(201)
  ).body.id as string;

  return { host, guest, tent, other, device: deviceId, grow, note };
};

const uploaded = async (session: Session, growId: string): Promise<string> =>
  (
    await session.client
      .post('/v1/media')
      .field({ kind: 'photo', growId })
      .attach('file', A_JPEG, { filename: 'a.jpg', contentType: 'image/jpeg' })
      .expect(201)
  ).body.id;

const listed = async (session: Session, query = ''): Promise<{ id: string; owner: unknown }[]> =>
  (await session.client.get(`/v1/grows${query}`).expect(200)).body.items;

describe.each([
  ['while the guest is there', false],
  ['after the guest is gone', true],
])('the owner of the place, %s', (_, gone) => {
  let one: World;
  let guestIs: { id: string; handle: string };

  beforeAll(async () => {
    one = await world(gone ? 'guest-grow-gone' : 'guest-grow-here');
    guestIs = { id: one.guest.userId, handle: (await one.guest.client.get('/v1/me').expect(200)).body.handle };
    if (gone) await one.host.client.delete(`/v1/spaces/${one.tent}/members/${one.guest.userId}`).expect(204);
  });

  it('finds the grow in their lists and opens it, told whose it is', async () => {
    const here = { id: one.grow, owner: guestIs };

    expect(await listed(one.host)).toEqual([expect.objectContaining(here)]);
    expect(await listed(one.host, `?spaceId=${one.tent}`)).toEqual([expect.objectContaining(here)]);
    expect((await one.host.client.get(`/v1/grows/${one.grow}`).expect(200)).body).toMatchObject(here);
    expect((await one.guest.client.get(`/v1/grows/${one.grow}`).expect(200)).body.owner).toBeNull();
    expect((await one.host.client.get('/v1/home/grows').expect(200)).body.items).toEqual([
      expect.objectContaining({ growId: one.grow, owner: guestIs }),
    ]);
    await one.host.client.get(`/v1/grows/${one.grow}/report`).expect(200);
  });

  it('writes into it, corrects a line of it with their name on that, and takes out only what they wrote', async () => {
    const line = (
      await one.host.client
        .post('/v1/entries')
        .send({ kind: 'note', growId: one.grow, text: 'Mine', values: { kind: 'note' } })
        .expect(201)
    ).body.id;
    const changed = (await one.host.client.patch(`/v1/entries/${one.note}`).send({ text: 'As the host left it' }).expect(200)).body;
    expect(changed).toMatchObject({ authorId: one.guest.userId, editedBy: one.host.userId });

    const diary = JSON.stringify((await one.guest.client.get(`/v1/grows/${one.grow}/diary?limit=50`).expect(200)).body.people);
    expect(diary).toContain(one.host.userId);
    await one.host.client.delete(`/v1/entries/${one.note}`).expect(403);
    await one.host.client.delete(`/v1/entries/${line}`).expect(204);

    const corrected = (await one.guest.client.patch(`/v1/entries/${one.note}`).send({ text: 'As the guest wants it' }).expect(200)).body;
    expect(corrected).toMatchObject({ authorId: one.guest.userId, editedBy: null });
  });

  it('may not delete, publish, share or export it, nor take a plant out', async () => {
    const plant = (await one.host.client.get(`/v1/grows/${one.grow}/plants`).expect(200)).body.items[0].id;

    await one.host.client.delete(`/v1/grows/${one.grow}`).expect(403);
    await one.host.client.patch(`/v1/grows/${one.grow}`).send({ visibility: 'public' }).expect(403);
    await one.host.client.patch(`/v1/grows/${one.grow}`).send({ publicCameras: false }).expect(403);
    await one.host.client
      .post('/v1/share-links')
      .send({ kind: 'view', subject: { type: 'grow', id: one.grow } })
      .expect(403);
    await one.host.client.post(`/v1/grows/${one.grow}/export`).expect(403);
    await one.host.client.delete(`/v1/plants/${plant}`).expect(403);
  });

  it('takes nothing out of what the guest recorded by another way either', async () => {
    const [theirs, mine] = [await uploaded(one.guest, one.grow), await uploaded(one.host, one.grow)];
    const line = (
      await one.guest.client
        .post('/v1/entries')
        .send({ kind: 'photo', growId: one.grow, text: 'My bud', mediaIds: [theirs], occurredAt: daysAgo(2), values: { kind: 'photo' } })
        .expect(201)
    ).body.id;
    const own = (
      await one.host.client
        .post('/v1/grows')
        .send({ name: 'Own run', type: 'photoperiod', startedAt: daysAgo(10), plants: [{ strain: 'Haze', count: 1 }], spaceId: one.other })
        .expect(201)
    ).body.id;
    const { phases } = (await one.host.client.get(`/v1/grows/${one.grow}`).expect(200)).body;

    expect((await one.host.client.delete(`/v1/media/${theirs}`).expect(403)).body.code).toBe('not_yours_to_delete');
    for (const less of [{ growId: own }, { mediaIds: [] }, { mediaIds: [mine] }, { text: null }, { text: ' ' }]) {
      expect((await one.host.client.patch(`/v1/entries/${line}`).send(less).expect(403)).body.code).toBe('not_yours_to_delete');
    }
    await one.host.client.delete(`/v1/grows/${one.grow}/phases/${phases[0].id}`).expect(403);

    // More is no less, and what is the host's own stays theirs to take back.
    await one.host.client
      .patch(`/v1/entries/${line}`)
      .send({ mediaIds: [theirs, mine], occurredAt: daysAgo(3) })
      .expect(200);
    await one.guest.client
      .patch(`/v1/entries/${line}`)
      .send({ mediaIds: [theirs] })
      .expect(200);
    await one.host.client.delete(`/v1/media/${mine}`).expect(204);
    await one.guest.client.get(`/v1/media/${theirs}`).expect(200);
    await one.host.client.delete(`/v1/grows/${own}`).expect(204);
  });

  it('corrects a guest´s reading and puts no other in its place, nor takes a line off its plant', async () => {
    const [plant, other] = (await one.host.client.get(`/v1/grows/${one.grow}/plants`).expect(200)).body.items.map((row: { id: string }) => row.id);
    const water = (key: string, value: number) => ({ values: { kind: 'water', litres: 2, readings: [{ key, value, plantId: null }] } });
    const line = (
      await one.guest.client
        .post('/v1/entries')
        .send({ kind: 'water', growId: one.grow, plantIds: [plant], ...water('ph', 6.1) })
        .expect(201)
    ).body.id;
    const patch = (body: object) => one.host.client.patch(`/v1/entries/${line}`).send(body);

    for (const less of [water('ec', 1.4), { plantIds: [other] }, { plantIds: [] }]) {
      expect((await patch(less).expect(403)).body.code).toBe('not_yours_to_delete');
    }
    await patch({ ...water('ph', 6.3), plantIds: [plant, other] }).expect(200);
  });

  it('takes back no phase of somebody whose account is gone', async () => {
    const phase = (await one.guest.client.post(`/v1/grows/${one.grow}/phases`).send({ stage: 'vegetative' }).expect(201)).body.id;
    await setRow('entries', { 'values.phaseId': phase }, { authorId: null });
    await one.host.client.delete(`/v1/grows/${one.grow}/phases/${phase}`).expect(403);

    await setRow('entries', { 'values.phaseId': phase }, { source: 'plan' });
    await one.host.client.delete(`/v1/grows/${one.grow}/phases/${phase}`).expect(204);
  });

  it('corrects a plant and what it weighed, and takes back no harvest or end but their own', async () => {
    const add = async (label: string): Promise<string> =>
      (await one.guest.client.post(`/v1/grows/${one.grow}/plants`).send({ strain: 'Haze', label }).expect(201)).body.id;
    const cut = (session: Session, plant: string) =>
      session.client
        .post(`/v1/grows/${one.grow}/harvests`)
        .send({ plantIds: [plant], wetWeightG: 100, dryWeightG: 20 })
        .expect(201);
    const [theirs, mine, dead] = [await add('Theirs'), await add('Mine'), await add('Dead')];
    const { harvest } = (await cut(one.guest, theirs)).body.plants[0];
    await one.guest.client.patch(`/v1/plants/${dead}`).send({ status: 'ended' }).expect(200);
    const patch = (plant: string, body: object) => one.host.client.patch(`/v1/plants/${plant}`).send(body);

    const less = [{ harvest: null }, { status: 'active' }, { status: 'ended' }, { harvest: { ...harvest, dryWeightG: null } }];
    for (const body of less) expect((await patch(theirs, body).expect(403)).body.code).toBe('not_yours_to_delete');
    await patch(dead, { status: 'active' }).expect(403);
    const corrected = { strain: 'Super Haze', status: 'harvested', harvest: { ...harvest, dryWeightG: 22 } };
    expect((await patch(theirs, corrected).expect(200)).body).toMatchObject(corrected);

    // The guest took back the plant's first harvest and left its line: the one that counts is the host's own.
    await cut(one.guest, mine);
    await one.guest.client.patch(`/v1/plants/${mine}`).send({ status: 'active', harvest: null }).expect(200);
    await cut(one.host, mine);
    await patch(mine, { status: 'active', harvest: null }).expect(200);
  });

  it('is told of its tasks', async () => {
    const reminder = (
      await one.guest.client
        .post('/v1/reminders')
        .send({ subject: { type: 'grow', id: one.grow }, kind: 'water', label: 'Water it', everyDays: 1, onceAt: null })
        .expect(201)
    ).body;

    expect((await one.host.client.get('/v1/reminders').expect(200)).body.items).toEqual([expect.objectContaining({ id: reminder.id })]);
  });

  it('puts it into the next phase, whose targets its owner reads only while they may see the place', async () => {
    const phase = (await one.host.client.post(`/v1/grows/${one.grow}/phases`).send({ stage: 'flowering' }).expect(201)).body;

    expect(phase.targets === null).toBe(gone);
  });

  it('corrects the day of the harvest that ended it, and does not take the harvest back', async () => {
    const run = (
      await one.guest.client
        .post('/v1/grows')
        .send({ name: 'Second run', type: 'photoperiod', startedAt: daysAgo(10), plants: [{ strain: 'Haze', count: 1 }], spaceId: null })
        .expect(201)
    ).body.id;
    await setRow('grows', { id: run }, { 'placements.0.spaceId': one.tent });
    await one.guest.client
      .post(`/v1/grows/${run}/harvests`)
      .send({ harvestedAt: daysAgo(3) })
      .expect(201);
    const lines = (await one.guest.client.get(`/v1/entries?growId=${run}`).expect(200)).body.items as { id: string; kind: string }[];
    const cut = lines.find(line => line.kind === 'harvest')!.id;

    const later = daysAgo(1);
    await one.host.client.patch(`/v1/entries/${cut}`).send({ occurredAt: later }).expect(200);
    expect((await one.guest.client.get(`/v1/grows/${run}`).expect(200)).body.endedAt).toBe(later);

    expect((await one.host.client.delete(`/v1/entries/${cut}`).expect(403)).body.code).toBe('not_yours_to_delete');
    expect((await one.guest.client.get(`/v1/grows/${run}`).expect(200)).body.endedAt).toBe(later);
    await one.guest.client.delete(`/v1/grows/${run}`).expect(204);
  });

  it('ends it and opens it again, moves it away, and can then remove the place', async () => {
    await one.host.client.patch(`/v1/grows/${one.grow}`).send({ endedAt: new Date().toISOString() }).expect(200);
    await one.host.client.patch(`/v1/grows/${one.grow}`).send({ endedAt: null }).expect(200);

    await one.host.client.delete(`/v1/devices/${one.device}/claim`).expect(204);
    const refused = (await one.host.client.delete(`/v1/spaces/${one.tent}`).expect(409)).body;
    expect(refused.errors).toEqual([expect.objectContaining({ code: 'grow_here' })]);
    await one.host.client.post(`/v1/grows/${one.grow}/placements`).send({ spaceId: one.other }).expect(201);
    await one.host.client.delete(`/v1/spaces/${one.tent}`).expect(204);

    await one.host.client.get(`/v1/grows/${one.grow}`).expect(200);
    await one.guest.client.get(`/v1/grows/${one.grow}`).expect(200);
  });
});
