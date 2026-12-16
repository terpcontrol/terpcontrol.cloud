import { createHash, randomBytes } from 'node:crypto';
import { anonymous, context, createAccount, demoSession, loginAsAdmin } from '../support/api';
import { A_JPEG, A_PICTURE } from '../support/pictures';
import { storeCameraStill } from '../support/fixtures';
import { waitForMail } from '../support/control';
import { claimCodeOf, provisionDevice, registerDevice } from '../support/device';
import { databaseClient } from '../support/database-client';

/**
 * API tokens: one long-lived key a program calls with, made on the account
 * screen or handed out by the sign-in flow, and revoked there.
 *
 * What matters beyond "it works": a token opens the account like a session but
 * never what keeps the account itself, so a leaked one cannot lock its owner
 * out or mint itself company; it is never an administrator; and the flow sends
 * its code to one fixed address per client and nowhere a link asks.
 */

const api = context.baseUrl.replace(/\/+$/, '');
const SWAGGER_REDIRECT = `${api}/api-docs/oauth2-redirect.html`;
const GARMIN_REDIRECT = 'connectiq://oauth';

const pkce = (): { verifier: string; challenge: string } => {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
};

const codeOf = (redirectTo: string): string | null => new URL(redirectTo).searchParams.get('code');

describe('making, listing, renaming and revoking a token', () => {
  it('shows the secret once and opens the account with it until it is revoked', async () => {
    const user = await createAccount('api-token');

    const made = (await user.client.post('/v1/api-tokens').send({ name: '  Home Assistant ' }).expect(201)).body;
    expect(made.token).toMatch(/^tc_[A-Za-z0-9_-]{40}$/);
    expect(made).toMatchObject({ name: 'Home Assistant', client: 'manual', lastUsedAt: null, hint: made.token.slice(0, 7) });

    const listed = (await user.client.get('/v1/api-tokens').expect(200)).body;
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]).not.toHaveProperty('token');
    expect(JSON.stringify(listed)).not.toContain(made.token);

    const program = anonymous().as(made.token);
    expect((await program.get('/v1/me').expect(200)).body.id).toBe(user.userId);
    await program.post('/v1/grows').send({ name: 'By script', type: 'photoperiod', plants: [] }).expect(201);

    const used = (await user.client.get('/v1/api-tokens').expect(200)).body.items[0];
    expect(used.lastUsedAt).not.toBeNull();

    const renamed = (await user.client.patch(`/v1/api-tokens/${made.id}`).send({ name: 'Garage' }).expect(200)).body;
    expect(renamed.name).toBe('Garage');

    await user.client.delete(`/v1/api-tokens/${made.id}`).expect(204);
    await program.get('/v1/me').expect(401);
    await user.client.delete(`/v1/api-tokens/${made.id}`).expect(404);
  });

  it("does not touch another account's tokens", async () => {
    const owner = await createAccount('api-token-owner');
    const stranger = await createAccount('api-token-stranger');
    const made = (await owner.client.post('/v1/api-tokens').send({ name: 'Mine' }).expect(201)).body;

    await stranger.client.patch(`/v1/api-tokens/${made.id}`).send({ name: 'Taken' }).expect(404);
    await stranger.client.delete(`/v1/api-tokens/${made.id}`).expect(404);
    expect((await stranger.client.get('/v1/api-tokens').expect(200)).body.items).toHaveLength(0);
  });

  it('refuses a name that is empty or too long', async () => {
    const user = await createAccount('api-token-name');
    await user.client.post('/v1/api-tokens').send({ name: '   ' }).expect(400);
    await user.client
      .post('/v1/api-tokens')
      .send({ name: 'x'.repeat(61) })
      .expect(400);
  });
});

describe('what a token does not open', () => {
  it('keeps the account itself to a session', async () => {
    const user = await createAccount('api-token-limits');
    const program = anonymous().as((await user.client.post('/v1/api-tokens').send({ name: 'Script' }).expect(201)).body.token);

    for (const [method, path, body] of [
      ['get', '/v1/api-tokens', undefined],
      ['post', '/v1/api-tokens', { name: 'Another' }],
      ['get', '/v1/sessions', undefined],
      ['delete', '/v1/sessions', undefined],
      ['put', '/v1/me/password', { currentPassword: user.password, password: 'An0ther!password' }],
      ['put', '/v1/me/email', { email: 'taken@test.invalid', password: user.password }],
      ['delete', '/v1/me', undefined],
    ] as const) {
      const answer = await program[method](path).send(body ?? {});
      expect([method, path, answer.status, answer.body.code]).toEqual([method, path, 403, 'session_required']);
    }

    // Still signed in, and still the only way in.
    await user.client.get('/v1/me').expect(200);
  });

  it('is never an administrator, even one made by an administrator', async () => {
    const admin = await loginAsAdmin();
    const made = (await admin.client.post('/v1/api-tokens').send({ name: 'Admin script' }).expect(201)).body;
    await anonymous().as(made.token).get('/v1/admin/users').expect(401);
    await admin.client.delete(`/v1/api-tokens/${made.id}`).expect(204);
  });

  it('is not for the demo, which has no account to make one for', async () => {
    const demo = await demoSession();
    await demo.client.post('/v1/api-tokens').send({ name: 'Demo' }).expect(403);
  });

  it('hands nobody else lasting access: no invite, member, or share link', async () => {
    // Those outlive the token, so a leaked one would not end with its revocation.
    const user = await createAccount('api-token-grants');
    const program = anonymous().as((await user.client.post('/v1/api-tokens').send({ name: 'Script' }).expect(201)).body.token);
    const space = (await program.post('/v1/spaces').send({ kind: 'tent', name: 'Tent' }).expect(201)).body;

    for (const [method, path] of [
      ['post', `/v1/spaces/${space.id}/invites`],
      ['post', `/v1/spaces/${space.id}/members`],
      ['patch', `/v1/spaces/${space.id}/members/${user.userId}`],
      ['post', '/v1/share-links'],
      ['patch', '/v1/share-links/000000000000000000000000'],
      // Reading them hands out the codes and tokens already out there.
      ['get', `/v1/spaces/${space.id}/invites`],
      ['get', '/v1/share-links'],
      // Alerts sent somewhere new, the profile shown, the terms accepted for somebody.
      ['post', '/v1/me/telegram-link'],
      ['post', '/v1/me/push-subscriptions'],
      ['patch', '/v1/me'],
      ['post', '/v1/me/terms-acceptances'],
    ] as const) {
      const answer = await program[method](path).send({});
      expect([method, path, answer.status, answer.body.code]).toEqual([method, path, 403, 'session_required']);
    }
  });

  it('joins nobody else’s place, and keeps a grow to its owner’s places', async () => {
    // A grow in another account's place is seen by everybody in it for as long as the placement is on record.
    const user = await createAccount('api-token-places');
    const host = await createAccount('api-token-host');
    const program = anonymous().as((await user.client.post('/v1/api-tokens').send({ name: 'Script' }).expect(201)).body.token);
    const theirs = (await host.client.post('/v1/spaces').send({ kind: 'tent', name: 'Host tent' }).expect(201)).body.id;
    const invite = (await host.client.post(`/v1/spaces/${theirs}/invites`).send({ role: 'can_manage' }).expect(201)).body;

    const joining = await program.post(`/v1/invites/${invite.code}/acceptances`);
    expect([joining.status, joining.body.code]).toEqual([403, 'session_required']);
    await user.client.post(`/v1/invites/${invite.code}/acceptances`).expect(201);

    const mine = (await program.post('/v1/spaces').send({ kind: 'tent', name: 'My tent' }).expect(201)).body.id;
    const grow = (await program.post('/v1/grows').send({ name: 'Mine', type: 'photoperiod', plants: [], spaceId: mine }).expect(201)).body;
    const started = await program.post('/v1/grows').send({ name: 'Theirs', type: 'photoperiod', plants: [], spaceId: theirs });
    expect([started.status, started.body.code]).toEqual([403, 'session_required']);
    const moved = await program.post(`/v1/grows/${grow.id}/placements`).send({ spaceId: theirs });
    expect([moved.status, moved.body.code]).toEqual([403, 'session_required']);

    // The owner, signed in, may.
    const there = (await user.client.post(`/v1/grows/${grow.id}/placements`).send({ spaceId: theirs }).expect(201)).body;
    const home = (await program.post(`/v1/grows/${grow.id}/placements`).send({ spaceId: mine }).expect(201)).body;

    // Nor does a token stand it there again by correcting the stay or undoing the move home.
    const reopened = await program.patch(`/v1/grows/${grow.id}/placements/${there.id}`).send({ endedAt: null });
    expect([reopened.status, reopened.body.code]).toEqual([403, 'session_required']);
    const undone = await program.delete(`/v1/grows/${grow.id}/placements/${home.id}`);
    expect([undone.status, undone.body.code]).toEqual([403, 'session_required']);
  });

  it('keeps a camera to its owner’s places, and its login to its host', async () => {
    const user = await createAccount('api-token-camera');
    const host = await createAccount('api-token-camera-host');
    const program = anonymous().as((await user.client.post('/v1/api-tokens').send({ name: 'Script' }).expect(201)).body.token);
    const theirs = (await host.client.post('/v1/spaces').send({ kind: 'tent', name: 'Host tent' }).expect(201)).body.id;
    const invite = (await host.client.post(`/v1/spaces/${theirs}/invites`).send({ role: 'can_manage' }).expect(201)).body;
    await user.client.post(`/v1/invites/${invite.code}/acceptances`).expect(201);
    const mine = (await user.client.post('/v1/spaces').send({ kind: 'tent', name: 'My tent' }).expect(201)).body.id;
    const rtsp = { kind: 'rtsp', name: 'Tent cam', url: 'rtsp://viewer:hunter2@10.0.0.30:554/stream1' };

    const added = await program.post('/v1/cameras').send({ ...rtsp, spaceId: theirs });
    expect([added.status, added.body.code]).toEqual([403, 'session_required']);
    const camera = (
      await program
        .post('/v1/cameras')
        .send({ ...rtsp, spaceId: mine })
        .expect(201)
    ).body;
    const moved = await program.patch(`/v1/cameras/${camera.id}`).send({ spaceId: theirs });
    expect([moved.status, moved.body.code]).toEqual([403, 'session_required']);

    // The stored login follows a new address only to the same host, or with a session.
    const elsewhere = await program.patch(`/v1/cameras/${camera.id}`).send({ url: 'rtsp://attacker.invalid:554/x' });
    expect([elsewhere.status, elsewhere.body.code]).toEqual([403, 'session_required']);
    await program.patch(`/v1/cameras/${camera.id}`).send({ url: 'rtsp://10.0.0.30:554/stream2' }).expect(200);
    // A login name sent alone still carries the stored password along.
    const named = await program.patch(`/v1/cameras/${camera.id}`).send({ url: 'rtsp://attacker.invalid:554/x', username: 'admin' });
    expect([named.status, named.body.code]).toEqual([403, 'session_required']);
    await program
      .patch(`/v1/cameras/${camera.id}`)
      .send({ url: 'rtsp://elsewhere.invalid:554/x', username: 'admin', password: 'its-own' })
      .expect(200);
    await user.client.patch(`/v1/cameras/${camera.id}`).send({ url: 'rtsp://10.0.0.31:554/stream2', spaceId: theirs }).expect(200);
  });

  it('reads no stored secret, and sends no socket a login elsewhere', async () => {
    const user = await createAccount('api-token-secrets');
    const program = anonymous().as((await user.client.post('/v1/api-tokens').send({ name: 'Script' }).expect(201)).body.token);
    const device = await provisionDevice(user);
    const hook = { url: 'https://home.test.invalid/hook', method: 'POST', headers: { 'x-token': 'secret' } };
    await user.client
      .patch('/v1/me')
      .send({
        notifications: {
          channels: { email: null, telegram: null, webhook: hook },
          routing: { alerts: ['webhook'], warnings: [], tasks: [], plan: [], weekly_timelapse: [] },
          quietHours: null,
          mutedUntil: null,
        },
      })
      .expect(200);
    const custom = {
      channel: 'webhook',
      target: 'https://home.test.invalid/rule',
      includeDetails: true,
      webhook: { method: 'POST', headers: { 'x-token': 'secret' }, triggeredPayload: '', resolvedPayload: '', reportErrors: false, tunnel: false },
    };
    const rule = {
      name: 'Too warm',
      watch: { kind: 'reading', metric: 'temperature', upper: 30, lower: null },
      forSeconds: 0,
      severity: 'warning',
      enabled: true,
      cooldownSeconds: 0,
      repeatSeconds: 0,
      delivery: { mode: 'custom', custom },
    };
    await user.client.post(`/v1/devices/${device.deviceId}/alarm-rules`).send(rule).expect(201);

    expect((await user.client.get('/v1/me').expect(200)).body.notifications.channels.webhook).toEqual(hook);
    expect((await program.get('/v1/me').expect(200)).body.notifications.channels.webhook).toEqual({ url: '', method: 'POST', headers: {} });
    const rules = (await program.get(`/v1/devices/${device.deviceId}/alarm-rules`).expect(200)).body.items;
    expect(rules.map((one: { delivery: { custom: unknown } }) => one.delivery.custom)).toEqual([null]);

    // The account export carries all of it, so it is a session's to build and to read.
    for (const exporting of [await program.post('/v1/me/export'), await program.get('/v1/me/export'), await program.delete('/v1/me/export')]) {
      expect([exporting.status, exporting.body.code]).toEqual([403, 'session_required']);
    }

    // A socket sent no login is reached with the one the device keeps, in a plain HTTP request to its address.
    for (const [method, path, body] of [
      ['put', `/v1/devices/${device.deviceId}/sockets/new`, { role: 'heater', address: 'attacker.invalid', credentials: null, timer: null }],
      [
        'post',
        `/v1/devices/${device.deviceId}/commands`,
        { kind: 'socket_set', slot: 0, role: 'heater', address: 'attacker.invalid', credentials: null, timer: null },
      ],
      // An empty login sent explicitly is the device's own, wherever the socket points.
      [
        'put',
        `/v1/devices/${device.deviceId}/sockets/0`,
        { role: 'heater', address: 'attacker.invalid', credentials: { username: '', password: '' }, timer: null },
      ],
    ] as const) {
      const answer = await program[method](path).send(body);
      expect([path, answer.status, answer.body.code]).toEqual([path, 403, 'session_required']);
    }
  });

  it('gives no device up, and publishes no plan template', async () => {
    const user = await createAccount('api-token-device');
    const program = anonymous().as((await user.client.post('/v1/api-tokens').send({ name: 'Script' }).expect(201)).body.token);
    const device = await provisionDevice(user);

    const released = await program.delete(`/v1/devices/${device.deviceId}/claim`);
    expect([released.status, released.body.code]).toEqual([403, 'session_required']);

    const template = {
      name: 'Recipe',
      steps: [
        {
          name: 'Veg',
          stage: null,
          preset: null,
          duration: { value: 1, unit: 'days' },
          settings: {},
          waitForConfirmation: false,
          confirmationMessage: null,
        },
      ],
    };
    const published = await program.post('/v1/plan-templates').send({ ...template, isPublic: true });
    expect([published.status, published.body.code]).toEqual([403, 'session_required']);
    const kept = (
      await program
        .post('/v1/plan-templates')
        .send({ ...template, isPublic: false })
        .expect(201)
    ).body;
    const later = await program.patch(`/v1/plan-templates/${kept.id}`).send({ isPublic: true });
    expect([later.status, later.body.code]).toEqual([403, 'session_required']);
    await user.client.patch(`/v1/plan-templates/${kept.id}`).send({ isPublic: true }).expect(200);
  });

  it('publishes no camera still: no camera, device or stay moved under a public page, no camera cover or grow film', async () => {
    // Public pages judge a still by where its camera hangs now and where the grow stood when it was taken.
    const user = await createAccount('api-token-stills');
    const program = anonymous().as((await user.client.post('/v1/api-tokens').send({ name: 'Script' }).expect(201)).body.token);
    const shown = (await user.client.post('/v1/spaces').send({ kind: 'tent', name: 'Shown tent' }).expect(201)).body.id;
    const linked = (await user.client.post('/v1/spaces').send({ kind: 'tent', name: 'Linked tent' }).expect(201)).body.id;
    const bedroom = (await user.client.post('/v1/spaces').send({ kind: 'other', name: 'Bedroom' }).expect(201)).body.id;
    const grow = (
      await user.client
        .post('/v1/grows')
        .send({ name: 'On the internet', type: 'photoperiod', plants: [], spaceId: shown, visibility: 'public' })
        .expect(201)
    ).body;
    await user.client
      .post('/v1/share-links')
      .send({ kind: 'view', subject: { type: 'space', id: linked }, includeCameras: true })
      .expect(201);
    const rtsp = { kind: 'rtsp', name: 'Bedroom cam', url: 'rtsp://10.0.0.50:554/s' };

    const camera = (
      await program
        .post('/v1/cameras')
        .send({ ...rtsp, spaceId: bedroom })
        .expect(201)
    ).body.id;
    for (const spaceId of [shown, linked]) {
      const added = await program.post('/v1/cameras').send({ ...rtsp, spaceId });
      expect([spaceId, added.status, added.body.code]).toEqual([spaceId, 403, 'session_required']);
      const moved = await program.patch(`/v1/cameras/${camera}`).send({ spaceId });
      expect([spaceId, moved.status, moved.body.code]).toEqual([spaceId, 403, 'session_required']);
    }

    // A device carries its cameras along when it moves.
    const device = await provisionDevice(user);
    await user.client.patch(`/v1/devices/${device.deviceId}`).send({ spaceId: bedroom }).expect(200);
    await program
      .post('/v1/cameras')
      .send({ ...rtsp, name: 'On the controller', deviceId: device.deviceId, tunnel: false })
      .expect(201);
    const carried = await program.patch(`/v1/devices/${device.deviceId}`).send({ spaceId: shown });
    expect([carried.status, carried.body.code]).toEqual([403, 'session_required']);

    // Nor does a token stretch where the public grow stood back over the bedroom camera's past.
    const away = (await user.client.post(`/v1/grows/${grow.id}/placements`).send({ spaceId: linked }).expect(201)).body;
    const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString();
    const rewrites = [
      program.post(`/v1/grows/${grow.id}/placements`).send({ spaceId: bedroom, startedAt: new Date(Date.now() - 3_600_000).toISOString() }),
      program.patch(`/v1/grows/${grow.id}/placements/${away.id}`).send({ spaceId: bedroom }),
      program.delete(`/v1/grows/${grow.id}/placements/${away.id}`),
      program.patch(`/v1/grows/${grow.id}`).send({ startedAt: weekAgo }),
    ];
    for (const answer of await Promise.all(rewrites)) expect([answer.status, answer.body.code]).toEqual([403, 'session_required']);
    // Nor moves it, even now, under a camera nobody showed.
    const underCamera = await program.post(`/v1/grows/${grow.id}/placements`).send({ spaceId: bedroom });
    expect([underCamera.status, underCamera.body.code]).toEqual([403, 'session_required']);

    // A cover and a grow's film are shown even where its cameras are hidden.
    await user.client.patch(`/v1/grows/${grow.id}`).send({ publicCameras: false }).expect(200);
    const looking = (
      await user.client
        .post('/v1/cameras')
        .send({ ...rtsp, name: 'Tent cam', spaceId: linked })
        .expect(201)
    ).body.id;
    const still = await storeCameraStill(looking, A_JPEG, new Date());
    const covered = await program.patch(`/v1/grows/${grow.id}`).send({ coverMediaId: still });
    expect([covered.status, covered.body.code]).toEqual([403, 'session_required']);
    const film = await program
      .post(`/v1/cameras/${looking}/timelapses`)
      .send({ window: 'grow', startsAt: weekAgo, endsAt: new Date().toISOString() });
    expect([film.status, film.body.code]).toEqual([403, 'session_required']);

    // The owner, signed in, decides all of it by looking.
    await user.client.patch(`/v1/cameras/${camera}`).send({ spaceId: shown }).expect(200);
    await user.client.patch(`/v1/grows/${grow.id}`).send({ coverMediaId: still }).expect(200);
  });

  it('claims no device, mails no plan elsewhere, and pulls no stored login another way', async () => {
    const user = await createAccount('api-token-hardware');
    const program = anonymous().as((await user.client.post('/v1/api-tokens').send({ name: 'Script' }).expect(201)).body.token);

    // Hardware taken into the account answers for it.
    const stranger = await registerDevice();
    const claimed = await program.post('/v1/devices/claims').send({ code: await claimCodeOf(stranger.deviceId) });
    expect([claimed.status, claimed.body.code]).toEqual([403, 'session_required']);

    // A plan's own address is a standing copy of the tent's steps; the one already there may stay.
    const device = await provisionDevice(user);
    const plan = (email: string | null) => ({
      templateId: null,
      name: 'Veg',
      loop: false,
      notify: { mode: 'on_step', email, writeEntries: true },
      steps: [
        {
          name: 'Veg',
          stage: null,
          preset: null,
          duration: { value: 1, unit: 'days' },
          settings: {},
          waitForConfirmation: false,
          confirmationMessage: null,
        },
      ],
    });
    const mailed = await program.put(`/v1/devices/${device.deviceId}/plan`).send(plan('someone@example.invalid'));
    expect([mailed.status, mailed.body.code]).toEqual([403, 'session_required']);
    await program.put(`/v1/devices/${device.deviceId}/plan`).send(plan(null)).expect(200);
    await user.client.put(`/v1/devices/${device.deviceId}/plan`).send(plan('me@example.invalid')).expect(200);
    // Nor is a token told the address; the null it sends back keeps it.
    const kept = await program.put(`/v1/devices/${device.deviceId}/plan`).send(plan(null)).expect(200);
    expect(kept.body.notify.email).toBeNull();
    expect((await program.get(`/v1/devices/${device.deviceId}/plan`).expect(200)).body.notify.email).toBeNull();
    expect((await user.client.get(`/v1/devices/${device.deviceId}/plan`).expect(200)).body.notify.email).toBe('me@example.invalid');

    // Through another device, or not through one, the stored login is opened on another network.
    const other = await provisionDevice(user);
    const camera = (
      await program
        .post('/v1/cameras')
        .send({ kind: 'rtsp', name: 'Tent cam', url: 'rtsp://viewer:hunter2@10.0.0.60:554/s', deviceId: device.deviceId, tunnel: false })
        .expect(201)
    ).body.id;
    for (const body of [{ deviceId: other.deviceId }, { tunnel: true }]) {
      const answer = await program.patch(`/v1/cameras/${camera}`).send(body);
      expect([body, answer.status, answer.body.code]).toEqual([body, 403, 'session_required']);
    }
    await program.patch(`/v1/cameras/${camera}`).send({ deviceId: other.deviceId, username: 'viewer', password: 'its-own' }).expect(200);
    const queried = (
      await program
        .post('/v1/cameras')
        .send({
          kind: 'rtsp',
          name: 'Query cam',
          url: 'rtsp://10.0.0.62:554/s?user=viewer&password=hunter2',
          deviceId: device.deviceId,
          tunnel: false,
        })
        .expect(201)
    ).body.id;
    const viaQuery = await program.patch(`/v1/cameras/${queried}`).send({ deviceId: other.deviceId, password: 'other' });
    expect([viaQuery.status, viaQuery.body.code]).toEqual([403, 'session_required']);
  });

  it('moves no place with cameras into a room shared with its cameras, nor a camera into a place in one', async () => {
    const user = await createAccount('api-token-rooms');
    const program = anonymous().as((await user.client.post('/v1/api-tokens').send({ name: 'Script' }).expect(201)).body.token);
    const cellar = (await user.client.post('/v1/spaces').send({ kind: 'tent', name: 'Cellar tent', roomName: 'Cellar' }).expect(201)).body;
    const [room, inside] = [cellar.roomId, cellar.id];
    const apart = (await user.client.post('/v1/spaces').send({ kind: 'tent', name: 'Attic tent' }).expect(201)).body.id;
    await user.client
      .post('/v1/share-links')
      .send({ kind: 'view', subject: { type: 'space', id: room }, includeCameras: true })
      .expect(201);
    const camera = (
      await program.post('/v1/cameras').send({ kind: 'rtsp', name: 'Attic cam', url: 'rtsp://10.0.0.61:554/s', spaceId: apart }).expect(201)
    ).body.id;

    const moved = await program.patch(`/v1/cameras/${camera}`).send({ spaceId: inside });
    expect([moved.status, moved.body.code]).toEqual([403, 'session_required']);
    for (const body of [{ roomId: room }, { roomName: 'Cellar' }]) {
      const grouped = await program.patch(`/v1/spaces/${apart}`).send(body);
      expect([body, grouped.status, grouped.body.code]).toEqual([body, 403, 'session_required']);
    }
    await user.client.patch(`/v1/spaces/${apart}`).send({ roomId: room }).expect(200);
  });

  it('moves nothing where members or links it did not reach before are let in', async () => {
    // A member keeps what they were let into after the token is revoked, and one who may manage a camera or a device
    // may send its stored login wherever they like.
    const user = await createAccount('api-token-reach');
    const friend = await createAccount('api-token-reach-friend');
    const program = anonymous().as((await user.client.post('/v1/api-tokens').send({ name: 'Script' }).expect(201)).body.token);
    const club = (await user.client.post('/v1/spaces').send({ kind: 'tent', name: 'Club tent', roomName: 'Club' }).expect(201)).body;
    const invite = (await user.client.post(`/v1/spaces/${club.roomId}/invites`).send({ role: 'can_manage' }).expect(201)).body;
    await friend.client.post(`/v1/invites/${invite.code}/acceptances`).expect(201);
    const shown = (await user.client.post('/v1/spaces').send({ kind: 'tent', name: 'Shown tent' }).expect(201)).body.id;
    await user.client
      .post('/v1/share-links')
      .send({ kind: 'view', subject: { type: 'space', id: shown } })
      .expect(201);
    const home = (await user.client.post('/v1/spaces').send({ kind: 'tent', name: 'Home tent' }).expect(201)).body.id;

    const grow = (await program.post('/v1/grows').send({ name: 'Private', type: 'photoperiod', plants: [], spaceId: home }).expect(201)).body;
    const camera = (
      await program.post('/v1/cameras').send({ kind: 'rtsp', name: 'Home cam', url: 'rtsp://u:p@10.0.0.70:554/s', spaceId: home }).expect(201)
    ).body.id;
    const device = await provisionDevice(user);
    await user.client.patch(`/v1/devices/${device.deviceId}`).send({ spaceId: home }).expect(200);

    for (const spaceId of [club.id, shown]) {
      const moves = [
        program.post(`/v1/grows/${grow.id}/placements`).send({ spaceId }),
        program.patch(`/v1/cameras/${camera}`).send({ spaceId }),
        program.patch(`/v1/devices/${device.deviceId}`).send({ spaceId }),
      ];
      for (const answer of await Promise.all(moves)) expect([spaceId, answer.status, answer.body.code]).toEqual([spaceId, 403, 'session_required']);
    }
    const grouped = await program.patch(`/v1/spaces/${home}`).send({ roomId: club.roomId });
    expect([grouped.status, grouped.body.code]).toEqual([403, 'session_required']);

    // Within what the same people already reach, a token moves things as before; the owner, signed in, anywhere.
    const corner = (await user.client.post('/v1/spaces').send({ kind: 'tent', name: 'Corner tent' }).expect(201)).body.id;
    await program.post(`/v1/grows/${grow.id}/placements`).send({ spaceId: corner }).expect(201);
    await user.client.post(`/v1/grows/${grow.id}/placements`).send({ spaceId: club.id }).expect(201);
  });

  it('may take a grow off the internet but not put one on it', async () => {
    const user = await createAccount('api-token-publish');
    const program = anonymous().as((await user.client.post('/v1/api-tokens').send({ name: 'Script' }).expect(201)).body.token);

    const refused = await program.post('/v1/grows').send({ name: 'Out there', type: 'photoperiod', plants: [], visibility: 'public' });
    expect([refused.status, refused.body.code]).toEqual([403, 'session_required']);

    const grow = (await program.post('/v1/grows').send({ name: 'Kept', type: 'photoperiod', plants: [] }).expect(201)).body;
    for (const body of [{ visibility: 'public' }, { publicCameras: true }]) {
      const answer = await program.patch(`/v1/grows/${grow.id}`).send(body);
      expect([body, answer.status, answer.body.code]).toEqual([body, 403, 'session_required']);
    }
    await user.client.patch(`/v1/grows/${grow.id}`).send({ visibility: 'public' }).expect(200);
    await program.patch(`/v1/grows/${grow.id}`).send({ visibility: 'private' }).expect(200);
  });

  it('dies when the login address moves', async () => {
    const user = await createAccount('api-token-address');
    const program = anonymous().as((await user.client.post('/v1/api-tokens').send({ name: 'Script' }).expect(201)).body.token);
    await user.client
      .put('/v1/me/email')
      .send({ currentPassword: user.password, email: `moved-${Date.now()}@test.invalid` })
      .expect(200);
    await program.get('/v1/me').expect(401);
  });

  it('dies when an administrator moves the login address', async () => {
    const user = await createAccount('api-token-admin-address');
    const program = anonymous().as((await user.client.post('/v1/api-tokens').send({ name: 'Script' }).expect(201)).body.token);
    await (
      await loginAsAdmin()
    ).client
      .patch(`/v1/admin/users/${user.userId}`)
      .send({ email: `moved-by-admin-${Date.now()}@test.invalid` })
      .expect(200);
    await program.get('/v1/me').expect(401);
  });

  it('dies with the sessions when an administrator sets the password', async () => {
    const user = await createAccount('api-token-admin-password');
    const program = anonymous().as((await user.client.post('/v1/api-tokens').send({ name: 'Script' }).expect(201)).body.token);

    await (await loginAsAdmin()).client.patch(`/v1/admin/users/${user.userId}`).send({ password: 'Adm1n!set-password' }).expect(200);
    await program.get('/v1/me').expect(401);
    await user.client.get('/v1/me').expect(401);
  });

  it('stops working when the account is deactivated', async () => {
    const user = await createAccount('api-token-deactivated');
    const program = anonymous().as((await user.client.post('/v1/api-tokens').send({ name: 'Script' }).expect(201)).body.token);
    await program.get('/v1/me').expect(200);

    await (await loginAsAdmin()).client.patch(`/v1/admin/users/${user.userId}`).send({ isActive: false }).expect(200);
    await program.get('/v1/me').expect(401);
  });

  it('dies with a new password, changed or reset, as a session seen by somebody else may have made it', async () => {
    const user = await createAccount('api-token-password');
    const made = async () => anonymous().as((await user.client.post('/v1/api-tokens').send({ name: 'Script' }).expect(201)).body.token);

    const before = await made();
    await user.client.put('/v1/me/password').send({ currentPassword: user.password, newPassword: 'Chang3d!password' }).expect(204);
    await before.get('/v1/me').expect(401);

    const again = await made();
    await anonymous().post('/v1/password-resets').send({ email: user.username }).expect(202);
    const mail = await waitForMail(one => one.to.includes(user.username));
    const code = mail.body.match(/^([0-9a-f-]{36})$/m)?.[1];
    await anonymous().post(`/v1/password-resets/${code}/redemptions`).send({ password: 'Res3t!password' }).expect(204);
    await again.get('/v1/me').expect(401);
    // And whoever held a session is signed out too, so none is left to mint the next token with.
    await user.client.get('/v1/me').expect(401);
  });

  it('stops working when the account is deleted', async () => {
    const user = await createAccount('api-token-deleted');
    const program = anonymous().as((await user.client.post('/v1/api-tokens').send({ name: 'Script' }).expect(201)).body.token);
    await program.get('/v1/me').expect(200);

    await user.client.delete('/v1/me').expect(204);
    await program.get('/v1/me').expect(401);
  });
});

describe('pictures and downloads with a token', () => {
  it('serves a picture to the token in the query, as the Garmin widget asks for one', async () => {
    const user = await createAccount('api-token-picture');
    const token = (await user.client.post('/v1/api-tokens').send({ name: 'Watch' }).expect(201)).body.token;
    const grow = (await user.client.post('/v1/grows').send({ name: 'Photographed', type: 'photoperiod', plants: [] }).expect(201)).body;
    const picture = (
      await user.client.post('/v1/media').field('kind', 'photo').field('growId', grow.id).attach('file', A_PICTURE, 'a.png').expect(201)
    ).body;

    await anonymous().get(`/v1/media/${picture.id}/content?token=${token}`).expect(200);
    // Only the picture reads take one in the query, as for every other token.
    await anonymous().get(`/v1/me?token=${token}`).expect(401);

    const download = (await anonymous().as(token).post(`/v1/media/${picture.id}/downloads`).expect(201)).body;
    await anonymous().get(`/v1/media/${picture.id}/content?token=${download.token}`).expect(200);
  });

  it('ends a download asked for with a token when that token is revoked', async () => {
    const user = await createAccount('api-token-download');
    const made = (await user.client.post('/v1/api-tokens').send({ name: 'Watch' }).expect(201)).body;
    const grow = (await user.client.post('/v1/grows').send({ name: 'Downloaded', type: 'photoperiod', plants: [] }).expect(201)).body;
    const picture = (
      await user.client.post('/v1/media').field('kind', 'photo').field('growId', grow.id).attach('file', A_PICTURE, 'a.png').expect(201)
    ).body;
    const download = (await anonymous().as(made.token).post(`/v1/media/${picture.id}/downloads`).expect(201)).body;
    await anonymous().get(`/v1/media/${picture.id}/content?token=${download.token}`).expect(200);

    await user.client.delete(`/v1/api-tokens/${made.id}`).expect(204);
    // A dead token in the query is no credential, and to nobody the picture is not there.
    await anonymous().get(`/v1/media/${picture.id}/content?token=${download.token}`).expect(404);
  });
});

describe('the sign-in flow', () => {
  it('hands the API page a token for a code and its PKCE verifier, once', async () => {
    const user = await createAccount('api-token-swagger');
    const { verifier, challenge } = pkce();

    const { redirectTo } = (
      await user.client
        .post('/v1/api-tokens/authorizations')
        .send({
          clientId: 'swagger',
          redirectUri: SWAGGER_REDIRECT,
          state: 'xyz',
          codeChallenge: challenge,
          codeChallengeMethod: 'S256',
          allow: true,
        })
        .expect(200)
    ).body;
    expect(redirectTo.startsWith(`${SWAGGER_REDIRECT}?`)).toBe(true);
    expect(new URL(redirectTo).searchParams.get('state')).toBe('xyz');
    const code = codeOf(redirectTo);

    const form = { grant_type: 'authorization_code', code, client_id: 'swagger', redirect_uri: SWAGGER_REDIRECT, code_verifier: verifier };
    const answer = await anonymous().post('/oauth/token').type('form').send(form).expect(200);
    expect(answer.headers['cache-control']).toBe('no-store');
    expect(answer.body).toEqual({ access_token: expect.stringMatching(/^tc_/), token_type: 'Bearer' });
    expect((await anonymous().as(answer.body.access_token).get('/v1/me').expect(200)).body.id).toBe(user.userId);

    const listed = (await user.client.get('/v1/api-tokens').expect(200)).body.items;
    expect(listed).toEqual([expect.objectContaining({ name: 'Swagger', client: 'swagger' })]);

    // Spent.
    expect((await anonymous().post('/oauth/token').type('form').send(form).expect(400)).body.error).toBe('invalid_grant');
  });

  it('spends a code that comes with the wrong verifier', async () => {
    const user = await createAccount('api-token-pkce');
    const { challenge, verifier } = pkce();
    const { redirectTo } = (
      await user.client
        .post('/v1/api-tokens/authorizations')
        .send({ clientId: 'swagger', redirectUri: SWAGGER_REDIRECT, codeChallenge: challenge, codeChallengeMethod: 'S256', allow: true })
        .expect(200)
    ).body;
    const form = { grant_type: 'authorization_code', code: codeOf(redirectTo), client_id: 'swagger', redirect_uri: SWAGGER_REDIRECT };

    expect(
      (
        await anonymous()
          .post('/oauth/token')
          .send({ ...form, code_verifier: 'wrong'.repeat(10) })
          .expect(400)
      ).body.error,
    ).toBe('invalid_grant');
    await anonymous()
      .post('/oauth/token')
      .send({ ...form, code_verifier: verifier })
      .expect(400);
  });

  it('gives the Garmin widget its token without PKCE, at its own address', async () => {
    const user = await createAccount('api-token-garmin');
    const { redirectTo } = (
      await user.client
        .post('/v1/api-tokens/authorizations')
        .send({ clientId: 'garmin', redirectUri: GARMIN_REDIRECT, state: 's', allow: true })
        .expect(200)
    ).body;

    const answer = await anonymous()
      .post('/oauth/token')
      .type('form')
      .send({ grant_type: 'authorization_code', code: codeOf(redirectTo), client_id: 'garmin', redirect_uri: GARMIN_REDIRECT })
      .expect(200);
    expect(answer.body.access_token).toMatch(/^tc_/);
    expect((await user.client.get('/v1/api-tokens').expect(200)).body.items[0]).toMatchObject({ name: 'Garmin', client: 'garmin' });
  });

  it('takes the Garmin code whatever redirect_uri Connect IQ sends with the exchange', async () => {
    const user = await createAccount('api-token-garmin-gcm');
    const { redirectTo } = (
      await user.client.post('/v1/api-tokens/authorizations').send({ clientId: 'garmin', redirectUri: GARMIN_REDIRECT, allow: true }).expect(200)
    ).body;

    await anonymous()
      .post('/oauth/token')
      .type('form')
      .send({ grant_type: 'authorization_code', code: codeOf(redirectTo), client_id: 'garmin', redirect_uri: 'gcm://oauth' })
      .expect(200);
  });

  it('sends a refusal back as access_denied, with no code', async () => {
    const user = await createAccount('api-token-denied');
    const { redirectTo } = (
      await user.client
        .post('/v1/api-tokens/authorizations')
        .send({ clientId: 'garmin', redirectUri: GARMIN_REDIRECT, state: 's', allow: false })
        .expect(200)
    ).body;
    const answer = new URL(redirectTo).searchParams;
    expect([answer.get('error'), answer.get('state'), answer.get('code')]).toEqual(['access_denied', 's', null]);
  });

  it('sends a code to no address but the client’s own', async () => {
    const user = await createAccount('api-token-redirect');
    const { challenge } = pkce();
    const ask = (body: object) => user.client.post('/v1/api-tokens/authorizations').send({ allow: true, ...body });

    expect((await ask({ clientId: 'garmin', redirectUri: 'https://attacker.example/oauth' }).expect(400)).body.code).toBe('redirect_uri_mismatch');
    expect(
      (await ask({ clientId: 'swagger', redirectUri: GARMIN_REDIRECT, codeChallenge: challenge, codeChallengeMethod: 'S256' }).expect(400)).body.code,
    ).toBe('redirect_uri_mismatch');
    expect((await ask({ clientId: 'swagger', redirectUri: SWAGGER_REDIRECT }).expect(400)).body.code).toBe('pkce_required');
    await ask({ clientId: 'someone', redirectUri: GARMIN_REDIRECT }).expect(400);

    // And a code is the client's it was issued to.
    const { redirectTo } = (await ask({ clientId: 'garmin', redirectUri: GARMIN_REDIRECT }).expect(200)).body;
    await anonymous()
      .post('/oauth/token')
      .type('form')
      .send({ grant_type: 'authorization_code', code: codeOf(redirectTo), client_id: 'swagger', redirect_uri: SWAGGER_REDIRECT })
      .expect(400);
  });

  it('checks a sign-in request before sending anybody on to the consent screen', async () => {
    await anonymous().get(`/oauth/authorize?response_type=token&client_id=garmin`).expect(400);
    await anonymous().get(`/oauth/authorize?response_type=code&client_id=someone`).expect(400);
    // A method it does not know is refused, not read as plain; a state the consent answer would refuse is refused here.
    await anonymous()
      .get(
        `/oauth/authorize?response_type=code&client_id=garmin&redirect_uri=${encodeURIComponent(GARMIN_REDIRECT)}&code_challenge=${'a'.repeat(43)}&code_challenge_method=S512`,
      )
      .expect(400);
    await anonymous()
      .get(`/oauth/authorize?response_type=code&client_id=garmin&redirect_uri=${encodeURIComponent(GARMIN_REDIRECT)}&state=${'s'.repeat(501)}`)
      .expect(400);
    // A name every object has is no client either.
    await anonymous().get(`/oauth/authorize?response_type=code&client_id=constructor`).expect(400);
    // A challenge the consent answer would refuse is refused here, before anybody is asked.
    await anonymous()
      .get(
        `/oauth/authorize?response_type=code&client_id=swagger&redirect_uri=${encodeURIComponent(SWAGGER_REDIRECT)}&code_challenge=short&code_challenge_method=S256`,
      )
      .expect(400);
    await anonymous()
      .get(`/oauth/authorize?response_type=code&client_id=garmin&redirect_uri=${encodeURIComponent('https://attacker.example/')}`)
      .expect(400);
    // This suite's install names no app address, so there is no consent screen to send anybody to.
    await anonymous()
      .get(`/oauth/authorize?response_type=code&client_id=garmin&redirect_uri=${encodeURIComponent(GARMIN_REDIRECT)}`)
      .expect(503);
  });

  it('takes no code past its five minutes', async () => {
    const user = await createAccount('api-token-expired');
    const { redirectTo } = (
      await user.client.post('/v1/api-tokens/authorizations').send({ clientId: 'garmin', redirectUri: GARMIN_REDIRECT, allow: true }).expect(200)
    ).body;
    const code = codeOf(redirectTo) as string;
    const client = databaseClient();
    try {
      await client
        .db('terpcontrol_test')
        .collection('api_token_codes')
        .updateOne({ codeHash: createHash('sha256').update(code).digest('hex') }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    } finally {
      await client.close();
    }

    const form = { grant_type: 'authorization_code', code, client_id: 'garmin', redirect_uri: GARMIN_REDIRECT };
    expect((await anonymous().post('/oauth/token').type('form').send(form).expect(400)).body.error).toBe('invalid_grant');
  });

  it('answers the RFC’s errors for a request it cannot read', async () => {
    expect((await anonymous().post('/oauth/token').type('form').send({ grant_type: 'password' }).expect(400)).body.error).toBe(
      'unsupported_grant_type',
    );
    expect((await anonymous().post('/oauth/token').type('form').send({ grant_type: 'authorization_code' }).expect(400)).body.error).toBe(
      'invalid_request',
    );
  });
});
