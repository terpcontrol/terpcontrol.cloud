import { anonymous, createAccount, Session } from '../support/api';
import { seedMeasurements } from '../support/control';
import { provisionDevice } from '../support/device';
import { seedRow, setRow, storeCameraStill } from '../support/fixtures';
import { A_JPEG } from '../support/pictures';

/**
 * What a guest's grow tells of its host's place, before and after the guest is gone.
 *
 * The grow stays in the place and its host goes on seeing the place; the guest keeps their own diary, and of the
 * place's climate and camera only what was there up to the moment their access ended - themselves, and everybody who
 * reads the grow through a link of theirs (Chris, 2026-12-22). And a link on a grow never opens the place around it.
 */

const DAY_MS = 24 * 3600 * 1000;
const now = Date.now();
const daysAgo = (days: number): Date => new Date(now - days * DAY_MS);

interface World {
  host: Session;
  guest: Session;
  tent: string;
  device: string;
  camera: string;
  grow: { id: string; slug: string };
  before: string;
  after: string;
}

const invite = async (host: Session, guest: Session, tent: string): Promise<void> => {
  const { code } = (await host.client.post(`/v1/spaces/${tent}/invites`).send({ role: 'can_manage' }).expect(201)).body;
  await guest.client.post(`/v1/invites/${code}/acceptances`).expect(201);
};

/** A guest's grow of ten days in a host's tent, with a camera and a reading every half hour, and a still on either side of the third day back. */
const world = async (name: string): Promise<World> => {
  const [host, guest] = [await createAccount(`${name}-host`), await createAccount(`${name}-guest`)];
  const device = await provisionDevice(host, 'controller');
  await host.client
    .put(`/v1/devices/${device.deviceId}/configuration`)
    .send({ configuration: { day: { temperature: 24, humidity: 55 }, night: { temperature: 20, humidity: 55 } } })
    .expect(200);
  const tent = (await host.client.get(`/v1/devices/${device.deviceId}`).expect(200)).body.spaceId as string;
  const camera = (
    await host.client.post('/v1/cameras').send({ kind: 'rtsp', spaceId: tent, name: 'Canopy', url: 'rtsp://10.0.0.61:554/s' }).expect(201)
  ).body.id as string;
  await invite(host, guest, tent);

  const grow = (
    await guest.client
      .post('/v1/grows')
      .send({
        name: 'Guest run',
        type: 'photoperiod',
        startedAt: daysAgo(10).toISOString(),
        plants: [{ strain: 'Amnesia', count: 1 }],
        spaceId: tent,
      })
      .expect(201)
  ).body;
  await guest.client
    .post(`/v1/grows/${grow.id}/phases`)
    .send({ stage: 'vegetative', startedAt: daysAgo(10).toISOString() })
    .expect(201);
  await guest.client
    .post('/v1/entries')
    .send({ kind: 'note', growId: grow.id, text: 'My own line', values: { kind: 'note' } })
    .expect(201);

  await seedMeasurements(
    Array.from({ length: 9 * 48 }, (_, index) => ({
      time: now - (index + 1) * 30 * 60_000,
      device_id: device.deviceId,
      fields: { temperature: 24, humidity: 55, out_light: 1 },
    })),
  );

  return {
    host,
    guest,
    tent,
    device: device.deviceId,
    camera,
    grow,
    before: await storeCameraStill(camera, A_JPEG, daysAgo(5)),
    after: await storeCameraStill(camera, A_JPEG, daysAgo(1)),
  };
};

/** The guest's access, ended three days ago rather than just now: what the removal wrote is moved back. */
const endedThreeDaysAgo = (growId: string): Promise<void> => setRow('grows', { id: growId }, { 'placements.0.seenUntil': daysAgo(3) });

interface Day {
  startsAt: string;
  climate: { temperature: number | null } | null;
}

/** The days of the diary with a climate on them, as the instants they begin at. */
const climateDays = async (session: Pick<Session, 'client'>, growId: string, share = ''): Promise<number[]> => {
  const page = (await session.client.get(`/v1/grows/${growId}/diary?limit=50${share}`).expect(200)).body;
  return page.items.flatMap((week: { days: Day[] }) =>
    week.days.flatMap(day => ((day.climate?.temperature ?? null) === null ? [] : [Date.parse(day.startsAt)])),
  );
};

const latest = (instants: number[]): number => Math.max(0, ...instants);

const viewLink = async (
  session: Session,
  subject: { type: string; id: string },
  over: Record<string, unknown> = {},
): Promise<{ id: string; token: string }> =>
  (
    await session.client
      .post('/v1/share-links')
      .send({ kind: 'view', subject, includeCameras: true, ...over })
      .expect(201)
  ).body;

describe('a guest whose access was taken back', () => {
  let one: World;
  let link: { token: string };

  beforeAll(async () => {
    one = await world('sight-removed');
    link = await viewLink(one.guest, { type: 'grow', id: one.grow.id });

    // While they are a guest, the camera and the climate are theirs to read and to hand on.
    await one.guest.client.get(`/v1/media/${one.after}`).expect(200);
    await anonymous().get(`/v1/media/${one.after}?share=${link.token}`).expect(200);
    expect(latest(await climateDays(one.guest, one.grow.id))).toBeGreaterThan(daysAgo(2.5).getTime());

    await one.host.client.delete(`/v1/spaces/${one.tent}/members/${one.guest.userId}`).expect(204);
  });

  it('reads nothing of the camera from after the removal, and nobody does through their link', async () => {
    const taken = await storeCameraStill(one.camera, A_JPEG, new Date());

    await one.guest.client.get(`/v1/media/${taken}`).expect(404);
    await anonymous().get(`/v1/media/${taken}/content?share=${link.token}`).expect(404);
    await one.host.client.get(`/v1/media/${taken}`).expect(200);
  });

  it('keeps the climate from before it, and none since', async () => {
    await endedThreeDaysAgo(one.grow.id);

    const days = await climateDays(one.guest, one.grow.id);
    expect(days.length).toBeGreaterThan(3);
    expect(latest(days)).toBeLessThanOrEqual(daysAgo(3).getTime());
  });

  it('keeps the pictures from before it, and their own diary whole', async () => {
    await one.guest.client.get(`/v1/media/${one.before}`).expect(200);
    await one.guest.client.get(`/v1/media/${one.after}`).expect(404);
    await anonymous().get(`/v1/media/${one.before}?share=${link.token}`).expect(200);
    await anonymous().get(`/v1/media/${one.after}?share=${link.token}`).expect(404);

    const pictures = JSON.stringify((await one.guest.client.get(`/v1/grows/${one.grow.id}/pictures`).expect(200)).body);
    expect(pictures).not.toContain(one.after);
    const shared = JSON.stringify((await anonymous().get(`/v1/shared/${link.token}`).expect(200)).body);
    expect(shared).not.toContain(one.after);
    expect(shared).toContain('My own line');

    const lines = (await one.guest.client.get(`/v1/entries?growId=${one.grow.id}`).expect(200)).body.items as { text: string | null }[];
    expect(lines.map(line => line.text)).toContain('My own line');
  });

  it('reads no line the place´s hardware wrote about the grow since', async () => {
    const line = (id: string, occurredAt: Date) =>
      seedRow('entries', {
        id: `${one.grow.id}-${id}`,
        createdAt: occurredAt,
        kind: 'plan',
        occurredAt,
        source: 'plan',
        authorId: null,
        growId: one.grow.id,
        spaceId: one.tent,
        deviceId: one.device,
        plantIds: [],
        mediaIds: [],
        message: { key: 'message-plan-step', params: [id] },
        values: { kind: 'plan' },
      });
    await line('then', daysAgo(5));
    await line('since', daysAgo(1));
    const read = async (session: Session) =>
      ((await session.client.get(`/v1/entries?growId=${one.grow.id}&kinds=plan`).expect(200)).body.items as { id: string }[]).map(row => row.id);

    expect(await read(one.guest)).toEqual([`${one.grow.id}-then`]);
    await one.guest.client.get(`/v1/entries/${one.grow.id}-then`).expect(200);
    await one.guest.client.get(`/v1/entries/${one.grow.id}-since`).expect(404);
  });

  it('leaves the grow where it is for the host, who sees the place as before', async () => {
    const page = (await one.host.client.get(`/v1/spaces/${one.tent}/timeline?range=7d`).expect(200)).body;

    expect(page.growId).toBe(one.grow.id);
    await one.host.client.get(`/v1/media/${one.after}`).expect(200);
    await one.guest.client.get(`/v1/spaces/${one.tent}/timeline?range=7d`).expect(404);
  });

  it('still writes down their grow´s phase, and sets no climate in the place with it', async () => {
    const phase = (over: Record<string, unknown>) => one.guest.client.post(`/v1/grows/${one.grow.id}/phases`).send({ stage: 'flowering', ...over });

    expect((await phase({ climate: true }).expect(404)).body.code).toBe('space_not_found');
    expect((await phase({}).expect(201)).body).toMatchObject({ stage: 'flowering', targets: null });
  });

  it('shows nothing newer through a link they make or change afterwards, whatever window and pictures it asks for', async () => {
    const wide = { range: { startsAt: null, endsAt: null }, includeCameras: true };
    const quiet = await viewLink(
      one.guest,
      { type: 'grow', id: one.grow.id },
      { range: { startsAt: daysAgo(9).toISOString(), endsAt: daysAgo(8).toISOString() }, includeCameras: false },
    );
    await anonymous().get(`/v1/media/${one.before}?share=${quiet.token}`).expect(404);
    expect((await one.guest.client.patch(`/v1/share-links/${quiet.id}`).send(wide).expect(200)).body).toMatchObject(wide);
    await one.host.client.patch(`/v1/share-links/${quiet.id}`).send(wide).expect(403);

    for (const { token } of [quiet, await viewLink(one.guest, { type: 'grow', id: one.grow.id }, wide)]) {
      await anonymous().get(`/v1/media/${one.before}?share=${token}`).expect(200);
      await anonymous().get(`/v1/media/${one.after}?share=${token}`).expect(404);

      const days = await climateDays({ client: anonymous() }, one.grow.id, `&share=${token}`);
      expect(days.length).toBeGreaterThan(3);
      expect(latest(days)).toBeLessThanOrEqual(daysAgo(3).getTime());
      await anonymous().get(`/v1/spaces/${one.tent}/timeline?range=7d&share=${token}`).expect(404);
    }

    // A window with an end is what reaches the curves of the place, and one that runs past today tells nothing of today.
    const range = { startsAt: daysAgo(9).toISOString(), endsAt: daysAgo(-5).toISOString() };
    await one.guest.client.patch(`/v1/share-links/${quiet.id}`).send({ range }).expect(200);
    const curves = (await anonymous().get(`/v1/spaces/${one.tent}/timeline?range=7d&share=${quiet.token}`).expect(200)).body;
    expect(curves.reading).toBeNull();
    expect(Date.parse(curves.endsAt)).toBeLessThanOrEqual(daysAgo(3).getTime());
    await one.guest.client
      .post('/v1/share-links')
      .send({ kind: 'view', subject: { type: 'space', id: one.tent } })
      .expect(404);
  });

  it('sees all of it again once they are invited again', async () => {
    await invite(one.host, one.guest, one.tent);

    await one.guest.client.get(`/v1/media/${one.after}`).expect(200);
    await anonymous().get(`/v1/media/${one.after}?share=${link.token}`).expect(200);
    expect(latest(await climateDays(one.guest, one.grow.id))).toBeGreaterThan(daysAgo(2.5).getTime());
  });
});

describe('a public grow of a guest who left', () => {
  it('shows nothing of the place from after they left', async () => {
    const one = await world('sight-left');
    await one.guest.client.patch(`/v1/grows/${one.grow.id}`).send({ visibility: 'public' }).expect(200);
    await anonymous().get(`/v1/public/grows/${one.grow.slug}/media/${one.after}`).expect(200);

    await one.guest.client.delete(`/v1/spaces/${one.tent}/members/${one.guest.userId}`).expect(204);
    await endedThreeDaysAgo(one.grow.id);

    await anonymous().get(`/v1/public/grows/${one.grow.slug}/media/${one.before}`).expect(200);
    await anonymous().get(`/v1/public/grows/${one.grow.slug}/media/${one.after}`).expect(404);
    expect(JSON.stringify((await anonymous().get(`/v1/public/grows/${one.grow.slug}`).expect(200)).body)).not.toContain(one.after);
    await one.guest.client.patch(`/v1/grows/${one.grow.id}`).send({ coverMediaId: one.after }).expect(422);
  });
});

describe('a link on a grow', () => {
  it('never opens the place, whatever its window, and draws the place´s curves of its own grow alone', async () => {
    const one = await world('sight-link');
    const other = (
      await one.host.client
        .post('/v1/grows')
        .send({
          name: 'The host´s own',
          type: 'photoperiod',
          startedAt: daysAgo(10).toISOString(),
          plants: [{ strain: 'Hidden Haze', count: 1 }],
          spaceId: one.tent,
        })
        .expect(201)
    ).body;
    await one.host.client
      .post('/v1/entries')
      .send({ kind: 'water', spaceId: one.tent, values: { kind: 'water', litres: 3 } })
      .expect(201);

    // The window ends in the future, so it reaches the present.
    const link = await viewLink(
      one.guest,
      { type: 'grow', id: one.grow.id },
      { range: { startsAt: daysAgo(9).toISOString(), endsAt: daysAgo(-5).toISOString() } },
    );
    const read = (path: string) => anonymous().get(`${path}${path.includes('?') ? '&' : '?'}share=${link.token}`);

    await read(`/v1/spaces/${one.tent}/overview`).expect(404);
    // The rest of a place is for whoever is signed in, and a link is not a way in there either.
    for (const path of ['', '/live']) await one.guest.client.get(`/v1/spaces/${one.tent}${path}`).expect(200);

    const timeline = (await read(`/v1/spaces/${one.tent}/timeline?range=7d`).expect(200)).body;
    expect(timeline.growId).toBe(one.grow.id);
    const told = JSON.stringify(timeline);
    expect(told).not.toContain(other.id);
    expect(told).not.toContain('The host´s own');
    expect(told).not.toContain('Hidden Haze');
    expect(timeline.reading).not.toBeNull();
    await read(`/v1/spaces/${one.tent}/timeline?range=grow&growId=${other.id}`).expect(404);
    await read(`/v1/grows/${other.id}/report`).expect(404);

    // A window that has closed tells nothing of the place as it is now.
    const past = await viewLink(
      one.guest,
      { type: 'grow', id: one.grow.id },
      { range: { startsAt: daysAgo(9).toISOString(), endsAt: daysAgo(4).toISOString() } },
    );
    const then = (await anonymous().get(`/v1/spaces/${one.tent}/timeline?range=7d&share=${past.token}`).expect(200)).body;
    expect(then.reading).toBeNull();
  });

  it('shows no picture its camera took after the grow had ended', async () => {
    const one = await world('sight-ended');
    await setRow('grows', { id: one.grow.id }, { endedAt: daysAgo(3), status: 'aborted' });
    const link = await viewLink(one.guest, { type: 'grow', id: one.grow.id });

    await anonymous().get(`/v1/media/${one.before}?share=${link.token}`).expect(200);
    await anonymous().get(`/v1/media/${one.after}?share=${link.token}`).expect(404);

    // And a link on the place for the days since does not list the grow that had ended before them.
    const since = await viewLink(one.host, { type: 'space', id: one.tent }, { range: { startsAt: daysAgo(2).toISOString(), endsAt: null } });
    expect((await anonymous().get(`/v1/spaces/${one.tent}/timeline?range=7d&share=${since.token}`).expect(200)).body.growId).toBeNull();
    await anonymous().get(`/v1/grows/${one.grow.id}/report?share=${since.token}`).expect(404);
  });
});
