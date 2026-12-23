import { anonymous, createAccount, demoSession, Session } from '../support/api';
import { seedMeasurements } from '../support/control';
import { provisionDevice } from '../support/device';

/**
 * A grow's measurements and the export, over HTTP.
 *
 * The unit suite has the arithmetic and the access matrix against a database;
 * what is checked here is the rest of the way - that the repeated query
 * parameters arrive as lists, that the export really answers a
 * job and really finishes, that its file comes back through the route that
 * serves any other file, and that nobody but the person who asked for it can
 * see any of it.
 */

let owner: Session;
let stranger: Session;
let tent: string;
let grow: { id: string; slug: string };

/** How long a spec waits for the builder, which wakes a couple of seconds after an export is asked for. */
const READY_TIMEOUT_MS = 60_000;

const startAGrow = async () =>
  (
    await owner.client
      .post('/v1/grows')
      .send({
        name: 'Charts run',
        type: 'photoperiod',
        // Ten days old, so a link can be given a week somewhere inside it.
        startedAt: new Date(Date.now() - 10 * 24 * 3600_000).toISOString(),
        plants: [{ strain: 'Amnesia', count: 2 }],
        spaceId: tent,
        measurements: [{ key: 'height', name: 'Height', unit: 'cm', perPlant: true, targetMin: null, targetMax: null, chart: true }],
      })
      .expect(201)
  ).body;

/** Polls the job the way a client does: through the media row, until it is ready. */
const waitForTheFile = async (mediaId: string): Promise<Record<string, any>> => {
  const until = Date.now() + READY_TIMEOUT_MS;

  for (;;) {
    const row = (await owner.client.get(`/v1/media/${mediaId}`).expect(200)).body;
    if (row.exportJob.status === 'ready' || row.exportJob.status === 'failed') return row;
    if (Date.now() > until) throw new Error(`The export was still ${row.exportJob.status} after ${READY_TIMEOUT_MS} ms`);

    await new Promise(resolve => setTimeout(resolve, 500));
  }
};

beforeAll(async () => {
  owner = await createAccount('charts-owner');
  stranger = await createAccount('charts-stranger');

  const device = await provisionDevice(owner, 'controller');
  tent = (await owner.client.get(`/v1/devices/${device.deviceId}`).expect(200)).body.spaceId;
  grow = await startAGrow();

  const plants = (await owner.client.get(`/v1/grows/${grow.id}/plants`).expect(200)).body;
  await owner.client
    .post('/v1/entries')
    .send({
      kind: 'measurement',
      growId: grow.id,
      values: { kind: 'measurement', readings: [{ key: 'height', value: 21, plantId: plants.items[0].id }] },
    })
    .expect(201);
});

describe('GET /v1/grows/{id}/series', () => {
  it('answers the grow´s own measurements, as they were taken', async () => {
    const answer = (await owner.client.get(`/v1/grows/${grow.id}/series?range=24h&measurements=height`).expect(200)).body;

    expect(answer).toMatchObject({ growId: grow.id, range: '24h' });
    expect(answer.originAt).toEqual(expect.any(String));
    expect(answer.measurements).toHaveLength(1);
    expect(answer.measurements[0].points).toEqual([
      { measuredAt: expect.any(String), value: 21, plantId: expect.any(String), entryId: expect.any(String) },
    ]);
    // The climate of the window is the Timeline's read.
    expect(answer).not.toHaveProperty('climate');
  });

  it('refuses a measurement the grow does not define', async () => {
    const refusal = await owner.client.get(`/v1/grows/${grow.id}/series?range=24h&measurements=girth`).expect(400);

    expect(refusal.body).toMatchObject({ code: 'measurement_not_defined' });
  });

  it('refuses a range that is not one of the chips', async () => {
    await owner.client.get(`/v1/grows/${grow.id}/series?range=fortnight`).expect(400);
  });

  it('is not there at all for a stranger or a demo session', async () => {
    await stranger.client.get(`/v1/grows/${grow.id}/series?range=24h`).expect(404);
    await (await demoSession()).client.get(`/v1/grows/${grow.id}/series?range=24h`).expect(404);
  });

  it('answers a link holder the window the link was given, and no more', async () => {
    const week = { startsAt: new Date(Date.now() - 7 * 24 * 3600_000).toISOString(), endsAt: new Date(Date.now() - 6 * 24 * 3600_000).toISOString() };
    const link = (
      await owner.client
        .post('/v1/share-links')
        .send({ kind: 'view', subject: { type: 'grow', id: grow.id }, range: week })
        .expect(201)
    ).body;

    const answer = (await anonymous().get(`/v1/grows/${grow.id}/series?range=grow&measurements=height&share=${link.token}`).expect(200)).body;

    expect(answer.startsAt).toBe(week.startsAt);
    expect(answer.endsAt).toBe(week.endsAt);
    // The reading was written today, which is outside the week the link opens.
    expect(answer.measurements[0].points).toEqual([]);
  });
});

describe('GET /v1/spaces/{id}/timeline of a place that fell silent', () => {
  it('says when it last measured though that is months ago, and nothing where a device was only seen', async () => {
    const silent = await provisionDevice(owner, 'controller');
    const { spaceId } = (await owner.client.get(`/v1/devices/${silent.deviceId}`).expect(200)).body;
    const read = async () => (await owner.client.get(`/v1/spaces/${spaceId}/timeline?range=24h`).expect(200)).body;
    const at = Date.now() - 95 * 24 * 3600_000;

    // An output it reported since is no reading of the climate.
    await seedMeasurements([{ device_id: silent.deviceId, time: at + 24 * 3600_000, fields: { out_heater: 1 } }]);
    expect(await read()).toMatchObject({ panels: [], lastReadingAt: null });

    await seedMeasurements([{ device_id: silent.deviceId, time: at, fields: { temperature: 24, humidity: 55 } }]);
    expect(await read()).toMatchObject({ panels: [], lastReadingAt: new Date(at).toISOString() });
  });

  it('says so too where only the means of its days are kept', async () => {
    const silent = await provisionDevice(owner, 'controller');
    const { spaceId } = (await owner.client.get(`/v1/devices/${silent.deviceId}`).expect(200)).body;
    // A day's mean is stamped where its UTC day begins.
    const day = new Date(Math.floor(Date.now() / 86_400_000 - 391) * 86_400_000);
    await seedMeasurements([
      { device_id: silent.deviceId, measurement: 'status_daily', time: day.getTime(), fields: { temperature: 24, humidity: 55 } },
    ]);

    const page = (await owner.client.get(`/v1/spaces/${spaceId}/timeline?range=24h`).expect(200)).body;
    expect(page).toMatchObject({ panels: [], lastReadingAt: day.toISOString() });
  });
});

describe('/v1/grows/{id}/export', () => {
  const path = () => `/v1/grows/${grow.id}/export`;

  it('answers a job, builds the zip, and serves it as any other file', async () => {
    expect((await owner.client.get(path()).expect(200)).body).toEqual({ media: null });

    const { media: job } = (await owner.client.post(path()).expect(202)).body;
    expect(job).toMatchObject({ kind: 'export', mime: 'application/zip', bytes: 0 });
    expect(job.exportJob).toMatchObject({ status: 'queued', scope: 'grow', growId: grow.id });
    // It hangs off no grow and no space, which is what keeps a link off it.
    expect(job.growId).toBeNull();

    const ready = await waitForTheFile(job.id);
    expect(ready.exportJob).toMatchObject({ status: 'ready', error: null });
    expect(ready.bytes).toBeGreaterThan(0);

    const answer = await owner.client.get(`/v1/media/${job.id}/content`).expect(200);
    expect(answer.headers['content-type']).toContain('application/zip');
    expect(Number(answer.headers['content-length'])).toBe(ready.bytes);
  });

  it('deletes the file for a new one, which can be cancelled', async () => {
    const before = (await owner.client.get(path()).expect(200)).body.media;
    expect(before.exportJob.status).toBe('ready');

    const asked = (await owner.client.post(path()).expect(202)).body.media;
    await owner.client.get(`/v1/media/${before.id}/content`).expect(404);
    expect((await owner.client.post(path()).expect(202)).body.media.id).toBe(asked.id);

    expect((await owner.client.delete(path()).expect(200)).body).toEqual({ media: null });
    await owner.client.get(`/v1/media/${asked.id}`).expect(404);
    // Nothing to cancel is nothing to refuse.
    await owner.client.delete(path()).expect(200);
  });

  it('is exported by nobody but its owner', async () => {
    for (const method of ['get', 'post', 'delete'] as const) {
      await stranger.client[method](path()).expect(404);
      await (await demoSession()).client[method](path()).expect(method === 'get' ? 404 : 403);
      // A link is an identity for reading, and this route takes a session.
      await anonymous()[method](path()).expect(401);
    }
  });

  it('tells a stranger nothing about somebody else´s job, not even that it exists', async () => {
    const { media: file } = (await owner.client.post(path()).expect(202)).body;

    await stranger.client.get(`/v1/media/${file.id}`).expect(404);
    await stranger.client.get(`/v1/media/${file.id}/content`).expect(404);
  });
});

describe('/v1/me/export', () => {
  it('takes a copy of the whole account', async () => {
    const { media: job } = (await owner.client.post('/v1/me/export').expect(202)).body;

    expect(job.exportJob).toMatchObject({ status: 'queued', scope: 'account', growId: null });

    const ready = await waitForTheFile(job.id);
    expect(ready.exportJob.status).toBe('ready');
    expect(ready.bytes).toBeGreaterThan(0);

    expect((await owner.client.get('/v1/me/export').expect(200)).body).toMatchObject({ media: { id: job.id, exportJob: { status: 'ready' } } });
    expect((await owner.client.delete('/v1/me/export').expect(200)).body).toMatchObject({ media: { id: job.id } });
  });

  it('is refused to a demo session, which has nothing of its own', async () => {
    const refusal = await (await demoSession()).client.get('/v1/me/export').expect(403);

    expect(refusal.body).toMatchObject({ code: 'demo_session' });
  });
});
