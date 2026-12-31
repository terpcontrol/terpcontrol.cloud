import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { ApiClient, Session, anonymous, context, createAccount } from '../support/api';
import { provisionDevice } from '../support/device';
import { LEFT_OUT, USED_BY, WITHOUT_ROUTE } from '../support/mcp-coverage';

/**
 * The MCP endpoint, driven by the protocol's own client the way an assistant
 * does it: found from its address alone, registered, signed in, and used.
 *
 * What matters beyond "it works": the token an assistant holds is worth its
 * tools and nothing more, one that may only look can change nothing, and a
 * change goes through the routes' own checks.
 */

const api = context.baseUrl.replace(/\/+$/, '');
const REDIRECT = 'https://assistant.example/callback';

const register = async (body: Record<string, unknown> = {}) =>
  (
    await anonymous()
      .post('/oauth/register')
      .send({ client_name: 'Test Assistant', redirect_uris: [REDIRECT], ...body })
      .expect(201)
  ).body;

const signIn = async (session: Session, access: 'read' | 'write' = 'write') => {
  const { client_id: clientId } = await register();
  const verifier = randomBytes(32).toString('base64url');
  const { redirectTo } = (
    await session.client
      .post('/v1/api-tokens/authorizations')
      .send({
        clientId,
        redirectUri: REDIRECT,
        state: 'xyz',
        codeChallenge: createHash('sha256').update(verifier).digest('base64url'),
        codeChallengeMethod: 'S256',
        access,
        allow: true,
      })
      .expect(200)
  ).body;
  const answer = new URL(redirectTo).searchParams;
  expect(answer.get('state')).toBe('xyz');
  expect(answer.get('iss')).toBe(api);

  return (
    await anonymous()
      .post('/oauth/token')
      .type('form')
      .send({
        grant_type: 'authorization_code',
        code: answer.get('code'),
        client_id: clientId,
        redirect_uri: REDIRECT,
        code_verifier: verifier,
        resource: `${api}/mcp`,
      })
      .expect(200)
  ).body as { access_token: string; scope: string };
};

const open: Client[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map(client => client.close()));
});

const connect = async (token: string): Promise<Client> => {
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${api}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  open.push(client);
  return client;
};

const textOf = (result: { content: unknown }): string => (result.content as { text: string }[])[0].text;

const use = async (client: Client, name: string, args: Record<string, unknown> = {}) => {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError) throw new Error(textOf(result));
  return JSON.parse(textOf(result));
};

const refusalOf = async (client: Client, name: string, args: Record<string, unknown>): Promise<string> => {
  const result = await client.callTool({ name, arguments: args });
  expect(result.isError).toBe(true);
  return textOf(result);
};

const aController = async (session: Session): Promise<string> => {
  const { deviceId } = await provisionDevice(session, 'controller');
  await session.client
    .put(`/v1/devices/${deviceId}/configuration`)
    .send({ configuration: { workmode: 'small', day: { temperature: 25, humidity: 60 }, night: { temperature: 21, humidity: 55 }, kept: 1 } })
    .expect(200);
  return deviceId;
};

const documentOf = async (session: Session, deviceId: string) =>
  (await session.client.get(`/v1/devices/${deviceId}/configuration`).expect(200)).body.configuration;

describe('finding and signing in', () => {
  it('leads from a refused call to where to register and sign in', async () => {
    const refused = await anonymous().post('/mcp').send({}).expect(401);
    const pointer = /resource_metadata="([^"]+)"/.exec(refused.headers['www-authenticate'])?.[1] as string;
    expect(pointer).toBe(`${api}/.well-known/oauth-protected-resource/mcp`);

    const resource = (await anonymous().get(new URL(pointer).pathname).expect(200)).body;
    expect(resource).toMatchObject({ resource: `${api}/mcp`, authorization_servers: [api] });

    const server = (await anonymous().get('/.well-known/oauth-authorization-server').expect(200)).body;
    expect(server).toMatchObject({
      issuer: api,
      authorization_endpoint: `${api}/oauth/authorize`,
      token_endpoint: `${api}/oauth/token`,
      registration_endpoint: `${api}/oauth/register`,
      code_challenge_methods_supported: ['S256'],
    });
    await anonymous().get('/.well-known/openid-configuration').expect(404);
  });

  it('registers an assistant, and refuses an address a browser must not be sent to', async () => {
    expect(await register()).toMatchObject({ client_name: 'Test Assistant', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none' });
    for (const redirect_uris of [undefined, [], ['http://assistant.example/'], ['javascript:alert(1)'], [REDIRECT, 'data:text/html,x']]) {
      const { body } = await anonymous().post('/oauth/register').send({ client_name: 'X', redirect_uris }).expect(400);
      expect(body.error).toBe('invalid_redirect_uri');
    }
  });

  it('shows the consent screen who is asking, and holds the answer to the registered address and to PKCE', async () => {
    const user = await createAccount('mcp-consent');
    const { client_id: clientId } = await register();
    const who = (id: string) => user.client.get(`/v1/api-tokens/clients?clientId=${encodeURIComponent(id)}`);
    expect((await who(clientId).expect(200)).body).toEqual({ client: 'mcp', name: 'Test Assistant' });
    expect((await who('garmin').expect(200)).body).toEqual({ client: 'garmin', name: 'Garmin' });
    await who(`${clientId}x`).expect(404);

    const ask = (body: object) => user.client.post('/v1/api-tokens/authorizations').send({ clientId, redirectUri: REDIRECT, allow: true, ...body });
    const proof = { codeChallenge: 'a'.repeat(43), codeChallengeMethod: 'S256' };
    expect((await ask({}).expect(400)).body.code).toBe('pkce_required');
    expect((await ask({ ...proof, codeChallengeMethod: 'plain' }).expect(400)).body.code).toBe('pkce_required');
    expect((await ask({ ...proof, redirectUri: 'https://attacker.example/' }).expect(400)).body.code).toBe('redirect_uri_mismatch');
    expect(new URL((await ask({ allow: false, ...proof }).expect(200)).body.redirectTo).searchParams.get('error')).toBe('access_denied');

    // Nobody who said nothing about changes has allowed any.
    const verifier = randomBytes(32).toString('base64url');
    const codeChallenge = createHash('sha256').update(verifier).digest('base64url');
    const { redirectTo } = (await ask({ codeChallenge, codeChallengeMethod: 'S256' }).expect(200)).body;
    const code = new URL(redirectTo).searchParams.get('code');
    const exchange = { grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: REDIRECT, code_verifier: verifier };
    expect((await anonymous().post('/oauth/token').type('form').send(exchange).expect(200)).body.scope).toBe('read');

    // A token for another server is not asked for here.
    await anonymous()
      .get(
        `/oauth/authorize?response_type=code&client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(REDIRECT)}&code_challenge=${'a'.repeat(43)}&code_challenge_method=S256&resource=${encodeURIComponent('https://other.example/mcp')}`,
      )
      .expect(400);
  });

  it('is listed apart from the other tokens, with what it may do, and stops with its revocation', async () => {
    const user = await createAccount('mcp-list');
    await user.client.post('/v1/api-tokens').send({ name: 'Script' }).expect(201);
    const token = await signIn(user, 'read');
    expect(token.scope).toBe('read');

    const names = async (query: string) =>
      (await user.client.get(`/v1/api-tokens${query}`).expect(200)).body.items.map((row: { name: string; access: string }) => [row.name, row.access]);
    expect(await names('?assistants=only')).toEqual([['Test Assistant', 'read']]);
    expect(await names('?assistants=none')).toEqual([['Script', 'write']]);
    expect(await names('')).toHaveLength(2);

    const [row] = (await user.client.get('/v1/api-tokens?assistants=only').expect(200)).body.items;
    await connect(token.access_token);
    await user.client.delete(`/v1/api-tokens/${row.id}`).expect(204);
    await anonymous().as(token.access_token).post('/mcp').send({}).expect(401);
  });
});

describe("what an assistant's token opens", () => {
  it('opens the endpoint and none of the routes, whatever a caller claims to be', async () => {
    const user = await createAccount('mcp-bound');
    const { access_token: token } = await signIn(user);
    const caller: ApiClient = anonymous().as(token);
    await caller.get('/v1/me').expect(401);
    await caller.post('/v1/grows').send({ name: 'X', type: 'photoperiod', plants: [] }).expect(401);
    await caller.get('/v1/me').set('x-terpcontrol-internal-call', randomUUID()).expect(401);
  });

  it('takes no session, neither as a cookie nor as a bearer', async () => {
    const user = await createAccount('mcp-session');
    await anonymous().post('/mcp').set('Cookie', `Authorization=${user.userToken}`).send({}).expect(401);
    await anonymous().as(user.userToken).post('/mcp').send({}).expect(401);
  });

  it('takes a token made by hand, for a client that cannot sign in', async () => {
    const user = await createAccount('mcp-manual');
    const { token } = (await user.client.post('/v1/api-tokens').send({ name: 'By hand' }).expect(201)).body;
    const client = await connect(token);
    expect((await use(client, 'get_overview')).spaces).toEqual([]);
  });

  it('offers one that may only look the reading tools alone', async () => {
    const user = await createAccount('mcp-read');
    const deviceId = await aController(user);
    const client = await connect((await signIn(user, 'read')).access_token);

    const { tools } = await client.listTools();
    expect(tools.length).toBeGreaterThan(5);
    expect(tools.every(tool => tool.annotations?.readOnlyHint === true)).toBe(true);
    expect(client.getInstructions()).toContain('may only look');

    expect((await use(client, 'get_device', { deviceId })).targets.dayTemperature).toBe(25);
    const tried = await client.callTool({ name: 'set_targets', arguments: { deviceId, dayTemperature: 27 } }).then(
      result => result.isError,
      () => true,
    );
    expect(tried).toBe(true);
    expect((await documentOf(user, deviceId)).day.temperature).toBe(25);
  });
});

describe('the tools', () => {
  let user: Session;
  let stranger: Session;
  let token: string;
  let client: Client;

  beforeAll(async () => {
    user = await createAccount('mcp-tools');
    stranger = await createAccount('mcp-stranger');
    // Once: an account answers no more than 20 sign-ins a minute, and there are about as many tests.
    token = (await signIn(user)).access_token;
  });
  beforeEach(async () => {
    client = await connect(token);
  });

  it('say of themselves what they are, and which of them change something', async () => {
    const { tools } = await client.listTools();
    expect(tools.filter(tool => !tool.title || !tool.description || tool.annotations?.readOnlyHint === undefined)).toEqual([]);
    expect(tools.find(tool => tool.name === 'set_targets')?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    const guide = await client.callTool({ name: 'get_guide', arguments: { topic: 'targets' } });
    expect(textOf(guide)).toContain('| flowering | late_flowering |');
    expect((await client.listResources()).resources.map(resource => resource.uri)).toContain('terpcontrol://guide/basics');
  });

  it('show the account and change a target through the route, keeping the rest of the document', async () => {
    const deviceId = await aController(user);
    const overview = await use(client, 'get_overview');
    expect(overview.devices.map((device: { id: string }) => device.id)).toContain(deviceId);
    expect(JSON.stringify(overview)).not.toContain(user.username);

    const answer = await use(client, 'set_targets', { deviceId, dayTemperature: 26.5, lightsOnAt: '06:00', lightHours: 12 });
    expect(answer.changed).toMatchObject({ dayTemperature: { from: 25, to: 26.5 }, lightHours: { from: 16, to: 12 } });
    expect(answer.plan).toBe('none');
    expect(await documentOf(user, deviceId)).toMatchObject({
      workmode: 'small',
      day: { temperature: 26.5, humidity: 60 },
      night: { temperature: 21, humidity: 55 },
      daynight: { day: 21600, night: 64800 },
      kept: 1,
    });

    expect((await use(client, 'change_settings', { deviceId, settings: { sunrise: 30 } })).changed).toEqual({ sunrise: { from: null, to: 30 } });
    expect(await refusalOf(client, 'change_settings', { deviceId, settings: { nonsense: 1 } })).toContain('has no setting nonsense');
    expect(await refusalOf(client, 'change_settings', { deviceId, settings: { sunrise: 500 } })).toContain('Refused');
  });

  it('start no device that is switched off, and say which targets a mode did not take', async () => {
    const deviceId = await aController(user);
    await use(client, 'change_settings', { deviceId, settings: { control: false } });
    expect(await refusalOf(client, 'set_targets', { deviceId, dayTemperature: 27 })).toContain('switched off');
    expect(await documentOf(user, deviceId)).toMatchObject({ workmode: 'off', day: { temperature: 25 } });
    expect((await use(client, 'set_targets', { deviceId, dayTemperature: 27, switchOn: true })).regulating).toContain('regulates again');
    expect(await documentOf(user, deviceId)).toMatchObject({ workmode: 'small', day: { temperature: 27 } });

    await use(client, 'change_settings', { deviceId, settings: { drying: true } });
    const answer = await use(client, 'set_targets', { deviceId, dayTemperature: 30, nightTemperature: 18 });
    expect(answer.changed).toEqual({ nightTemperature: { from: 21, to: 18 } });
    expect(answer.notTaken).toEqual(['dayTemperature']);
    expect(answer.why).toContain('drying');
  });

  it('do nothing in passing that stands for more: a visit, a phase taken back, a plan step confirmed', async () => {
    const grow = (await user.client.post('/v1/grows').send({ name: 'Tent 2', type: 'photoperiod', plants: [] }).expect(201)).body;
    await use(client, 'record_phase', { growId: grow.id, stage: 'vegetative' });
    const { entries } = await use(client, 'get_events', { growId: grow.id, kinds: ['phase'] });
    expect(entries.length).toBeGreaterThan(0);
    expect((await use(client, 'record_phase', { growId: grow.id, stage: 'vegetative', startedAt: '2026-01-01T08:00' })).note).toContain(
      'Nothing was changed',
    );
    expect(await refusalOf(client, 'delete_diary_entry', { entryId: entries[0].id })).toContain('taken back in the app');
    expect((await use(client, 'get_events', { growId: grow.id, kinds: ['phase'] })).entries).toEqual(entries);

    const visit = await client.callTool({ name: 'write_diary_entry', arguments: { growId: grow.id, values: { kind: 'visit' } } }).then(
      result => result.isError,
      () => true,
    );
    expect(visit).toBe(true);
    expect(await refusalOf(client, 'complete_task', { taskId: 'plan:device:0:1' })).toContain('control_plan');
  });

  it('put a space on a stage once, asking first where no grow stands, and take no preset nobody has', async () => {
    const deviceId = await aController(user);
    const space = (await user.client.post('/v1/spaces').send({ kind: 'tent', name: 'Preset tent' }).expect(201)).body;
    await user.client.patch(`/v1/devices/${deviceId}`).send({ spaceId: space.id }).expect(200);

    expect(await refusalOf(client, 'apply_climate_preset', { spaceId: space.id, stage: 'flowering', preset: 'late_flower' })).toContain(
      'late_flowering',
    );
    expect(await refusalOf(client, 'apply_climate_preset', { spaceId: space.id, stage: 'flowering' })).toContain('No grow stands');
    expect((await documentOf(user, deviceId)).day.temperature).toBe(25);

    const ended = (await user.client.post('/v1/grows').send({ name: 'Old', type: 'photoperiod', plants: [] }).expect(201)).body;
    await user.client.patch(`/v1/grows/${ended.id}`).send({ endedAt: new Date().toISOString() });
    for (const growId of ['nobody', undefined, ended.id]) {
      const asked = { spaceId: space.id, stage: 'flowering', withoutGrow: 'move_grow', growId };
      expect(await refusalOf(client, 'apply_climate_preset', asked)).toContain('Nothing was changed');
    }
    expect(await refusalOf(client, 'apply_climate_preset', { spaceId: space.id, stage: 'curing' })).toContain('no climate');
    expect((await documentOf(user, deviceId)).day.temperature).toBe(25);

    const lamp = (await provisionDevice(user, 'light')).deviceId;
    await user.client.patch(`/v1/devices/${lamp}`).send({ spaceId: space.id }).expect(200);
    await user.client
      .put(`/v1/devices/${lamp}/configuration`)
      .send({ configuration: { day: 18000, night: 0, limit: 100 } })
      .expect(200);

    const applied = await use(client, 'apply_climate_preset', {
      spaceId: space.id,
      stage: 'flowering',
      preset: 'late_flowering',
      withoutGrow: 'climate_only',
    });
    expect(applied).toMatchObject({ phaseRecorded: false, planEffect: 'none', devices: [{ id: deviceId, set: true }], plansRunning: [] });
    expect(applied.lampModules).toMatchObject([{ id: lamp, brightness: 100 }]);
    expect((await documentOf(user, deviceId)).day.temperature).toBe(24);
  });

  it('write no plan whose steps the device would not read, and show what each step sets', async () => {
    const deviceId = await aController(user);
    const step = { name: 'S', duration: { value: 7, unit: 'days' }, waitForConfirmation: false, confirmationMessage: null };
    const plan = (settings: object, more: object = {}) => ({ deviceId, name: 'P', steps: [{ ...step, settings, ...more }] });
    expect(await refusalOf(client, 'set_plan', plan({ dayTemperature: 25 }))).toContain('dayTemperature');
    expect(await refusalOf(client, 'set_plan', plan({ 'day.temperature': 250 }))).toContain('Refused');
    expect(await refusalOf(client, 'set_plan', plan({}, { stage: 'flowering', preset: 'late' }))).toContain('no preset "late"');
    expect(await refusalOf(client, 'set_plan', plan({}, { dayTemperature: 26 }))).toContain('dayTemperature');
    expect(await refusalOf(client, 'set_plan', plan({ daynight: { day: '04:00' } }))).toContain('lightHours');
    expect((await use(client, 'set_plan', plan({ daynight: { day: '04:00' } }, { lightHours: 12 }))).steps).toMatchObject([
      { lightHours: 12, sets: { daynight: { day: '04:00' } } },
    ]);
    expect((await use(client, 'set_plan', plan({ 'day.temperature': 24 }))).steps).toMatchObject([{ sets: { day: { temperature: 24 } } }]);
  });

  it('leave no lamp dark for good by two equal times, and refuse a name they do not know', async () => {
    const lamp = (await provisionDevice(user, 'light')).deviceId;
    await user.client
      .put(`/v1/devices/${lamp}/configuration`)
      .send({ configuration: { day: 18000, night: 64800, limit: 100 } })
      .expect(200);
    const set = (settings: object) => ({ deviceId: lamp, settings });
    await use(client, 'change_settings', set({ lightsOn: '06:00', lightsOff: '18:00' }));
    expect(await refusalOf(client, 'change_settings', set({ lightsOff: '06:00' }))).toContain('dark for good');
    expect((await use(client, 'change_settings', set({ lightsOff: '05:59' }))).changed).toMatchObject({ lightsOff: { to: '05:59' } });

    const deviceId = await aController(user);
    expect(await refusalOf(client, 'set_targets', { deviceId, nightTemperature: 22, lightsOffAt: '22:00' })).toContain('lightsOffAt');
    expect(
      await refusalOf(client, 'save_alarm_rule', {
        deviceId,
        name: 'x',
        watch: { kind: 'reading', metric: 'temperature', upper: null, lower: null },
      }),
    ).toContain('never goes off');
  });

  it('say when a step ends, more time included, and keep a plan looping that did', async () => {
    const deviceId = await aController(user);
    const step = { name: 'S', duration: { value: 2, unit: 'days' }, settings: {}, waitForConfirmation: false, confirmationMessage: null };
    const written = await use(client, 'set_plan', { deviceId, name: 'P', loop: true, steps: [step] });
    expect(written.loop).toBe(true);
    const hoursTo = (text: string) => Math.round((Date.parse(text) - Date.now()) / 3600_000);
    expect(hoursTo((await use(client, 'control_plan', { deviceId, move: 'resume' })).stepEnds)).toBe(48);
    const more = await use(client, 'control_plan', { deviceId, move: 'extend', extendBy: { value: 1, unit: 'days' } });
    expect(hoursTo(more.stepEnds)).toBe(72);
    expect((await use(client, 'control_plan', { deviceId, move: 'pause' })).stepHoursLeft).toBe(72);
    expect((await use(client, 'get_plan', { deviceId })).plan.stepHoursLeft).toBe(72);

    await use(client, 'control_plan', { deviceId, move: 'resume' });
    const same = await use(client, 'set_plan', { deviceId, name: 'P', steps: [{ ...step, id: written.steps[0].id }] });
    expect(same.loop).toBe(true);
    expect(same.note).not.toContain('counts from now');
    expect((await use(client, 'set_plan', { deviceId, name: 'P', steps: [step] })).note).toContain('counts from now');
  });

  it('cover every route a person’s token opens, or say why not', async () => {
    type Operation = { security?: Record<string, unknown>[]; 'x-internal'?: boolean };
    const { paths } = (await anonymous().get('/swagger.json').expect(200)).body as { paths: Record<string, Record<string, Operation>> };
    // What `keepPublicRoutes` leaves on the API page; the suite's server lists every route.
    const open = Object.entries(paths).flatMap(([path, item]) =>
      Object.entries(item)
        .filter(([, { security, 'x-internal': internal }]) => !internal && (!security || security.some(way => 'signIn' in way)))
        .map(([method]) => `${method.toUpperCase()} ${path.replace(/^\/v1/, '')}`),
    );
    const used = Object.values(USED_BY).flat();
    const leftOut = Object.values(LEFT_OUT).flat();

    // New here? Give a tool the route and tell the guide, or put it under LEFT_OUT with the reason: test/support/mcp-coverage.ts.
    expect(open.filter(route => !used.includes(route) && !leftOut.includes(route))).toEqual([]);
    expect([...used, ...leftOut].filter(route => !open.includes(route))).toEqual([]);
    expect(leftOut.filter((route, index) => used.includes(route) || leftOut.indexOf(route) !== index)).toEqual([]);
    expect((await client.listTools()).tools.map(tool => tool.name).sort()).toEqual([...Object.keys(USED_BY), ...WITHOUT_ROUTE].sort());
  });

  it('report a problem only in the words the person has seen, and nothing private', async () => {
    const deviceId = await aController(user);
    const report = { kind: 'bug', title: 'CO2 reads 0', text: 'The CO2 value is 0 since noon, @octocat.', deviceId };
    const shown = await use(client, 'report_problem', report);
    expect(shown).toMatchObject({ sent: false, willBePublic: { title: 'CO2 reads 0', publishedAt: 'https://github.com/owner/repo/issues' } });
    expect(shown.willBePublic.text).toContain(`- device: ${deviceId} · controller`);
    expect(shown.willBePublic.text).toContain('an AI assistant (MCP)');
    expect(shown.willBePublic.text).not.toContain('@octocat');
    expect(shown.willBePublic.text).not.toContain(user.username);

    const agreed = /agreed: "(\w+)"/.exec(shown.next)?.[1];
    expect(await use(client, 'report_problem', { ...report, title: 'Something else', agreed })).toMatchObject({ sent: false });
    // The harness's feedback service is an address nobody answers at.
    expect(await refusalOf(client, 'report_problem', { ...report, agreed })).toContain('did not answer');

    expect(await refusalOf(client, 'report_problem', { ...report, text: 'Write to me at grower@example.test please.' })).toContain('e-mail address');
    const foreign = await aController(stranger);
    expect(await refusalOf(client, 'report_problem', { ...report, deviceId: foreign })).toContain('Refused');
  });

  it('describe what they take in words every client knows', async () => {
    const { tools } = await client.listTools();
    expect(JSON.stringify(tools)).not.toMatch(/tsType|GERMINATION_TOO_HUMID/);
  });

  it('leave a running plan alone until somebody says which of the two gives way', async () => {
    const deviceId = await aController(user);
    const step = {
      name: 'Veg',
      duration: { value: 7, unit: 'days' },
      settings: { day: { temperature: 24 } },
      waitForConfirmation: false,
      confirmationMessage: null,
    };
    expect((await use(client, 'set_plan', { deviceId, name: 'Veg', steps: [step] })).status).toBe('stopped');
    expect((await use(client, 'control_plan', { deviceId, move: 'resume' })).status).toBe('running');

    expect(await refusalOf(client, 'set_targets', { deviceId, dayTemperature: 28 })).toContain('is running on this device');
    // The step's own figure comes with the engine's next round, so it is one of the two and not the one refused.
    expect([24, 25]).toContain((await documentOf(user, deviceId)).day.temperature);

    expect(await refusalOf(client, 'change_settings', { deviceId, settings: { control: false } })).toContain('would undo this');
    expect(await use(client, 'set_targets', { deviceId, nightHumidity: 50 })).toMatchObject({ plan: 'running_but_not_setting_this' });
    expect((await use(client, 'set_plan', { deviceId, name: 'Veg', steps: [step] })).note).toContain('within a minute');

    expect((await use(client, 'set_targets', { deviceId, dayTemperature: 28, ifPlanRuns: 'pause' })).plan).toBe('paused');
    expect((await documentOf(user, deviceId)).day.temperature).toBe(28);
    expect((await use(client, 'get_plan', { deviceId })).plan).toMatchObject({ status: 'paused' });
  });

  it('write and take back a diary entry', async () => {
    const grow = (await user.client.post('/v1/grows').send({ name: 'Tent 1', type: 'photoperiod', plants: [] }).expect(201)).body;
    const written = await use(client, 'write_diary_entry', { growId: grow.id, values: { kind: 'water', litres: 2 }, text: 'By voice' });
    const listed = await use(client, 'get_events', { growId: grow.id, kinds: ['water'] });
    expect(listed.entries).toMatchObject([{ id: written.id, kind: 'water', text: 'By voice', values: { litres: 2 } }]);
    await use(client, 'delete_diary_entry', { entryId: written.id });
    expect((await use(client, 'get_events', { growId: grow.id, kinds: ['water'] })).entries).toEqual([]);
  });

  it('make, change, silence and delete an alarm rule', async () => {
    const deviceId = await aController(user);
    const rule = await use(client, 'save_alarm_rule', {
      deviceId,
      name: 'Warm',
      watch: { kind: 'reading', metric: 'temperature', upper: 30, lower: null },
    });
    expect(rule).toMatchObject({ severity: 'warning', forSeconds: 600, enabled: true });
    expect(await use(client, 'save_alarm_rule', { ruleId: rule.id, forMinutes: 5 })).toMatchObject({ name: 'Warm', forSeconds: 300 });
    expect((await use(client, 'silence_alarm', { ruleId: rule.id, minutes: 60 })).silencedUntil).not.toBeNull();
    expect((await use(client, 'get_alarms', { deviceId })).rules.map((row: { id: string }) => row.id)).toContain(rule.id);
    await use(client, 'delete_alarm_rule', { ruleId: rule.id });
    expect((await use(client, 'get_alarms', { deviceId })).rules.map((row: { id: string }) => row.id)).not.toContain(rule.id);
  });

  it('say which rules rest while regulation is off, and not that a rule switched off will watch again', async () => {
    const deviceId = await aController(user);
    const save = (name: string, watch: object) => use(client, 'save_alarm_rule', { deviceId, name, watch: { kind: 'reading', ...watch } });
    await save('Warm', { metric: 'temperature', upper: 30, lower: null });
    await save('Gas', { metric: 'co2', upper: 5000, lower: 300 });
    const mine = await save('Mine', { metric: 'humidity', upper: 80, lower: null });
    await user.client.patch(`/v1/alarm-rules/${mine.id}`).send({ enabled: false }).expect(200);
    await use(client, 'change_settings', { deviceId, settings: { control: false } });

    const { rules } = await use(client, 'get_alarms', { deviceId });
    const restingOf = (name: string) => rules.find((row: { name: string }) => row.name === name).resting;
    expect(restingOf('Warm')).toContain('watches again once it is on');
    expect(restingOf('Gas')).toContain('only the upper limit');
    expect(restingOf('Mine')).toBeUndefined();
  });

  it("read no history without a series, and nothing of somebody else's", async () => {
    const mine = await aController(user);
    const history = await use(client, 'get_history', { deviceId: mine, hours: 6, outputs: ['heater'] });
    expect(history).toMatchObject({ columns: ['windowEnds', 'temperature', 'humidity', 'output:heater'], rows: [] });
    expect(await refusalOf(client, 'get_history', { deviceId: mine, from: '2026-02-02', to: '2026-01-01' })).toContain('ends before it starts');

    const theirs = await aController(stranger);
    for (const [name, args] of [
      ['get_device', { deviceId: theirs }],
      ['get_history', { deviceId: theirs }],
      ['set_targets', { deviceId: theirs, dayTemperature: 30 }],
      ['get_device', { deviceId: `../spaces` }],
      ['get_device', { deviceId: '..' }],
    ] as const) {
      expect(await refusalOf(client, name, args)).toContain('Refused');
    }
    expect((await documentOf(stranger, theirs)).day.temperature).toBe(25);
  });

  it('answer the clients of the protocol from before sessions went, too', async () => {
    const { access_token: token } = await signIn(user);
    const answer = await anonymous()
      .as(token)
      .post('/mcp')
      .set('Accept', 'application/json, text/event-stream')
      .send({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'old', version: '1' } },
      })
      .expect(200);
    expect(answer.text).toContain('terp-control');
    await anonymous().as(token).get('/mcp').expect(405);
  });

  it('takes one message at a time, so that none waits for the answer to a call the same body cancels', async () => {
    const { access_token: token } = await signIn(user);
    const { body } = await anonymous()
      .as(token)
      .post('/mcp')
      .set('Accept', 'application/json, text/event-stream')
      .send([
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_overview', arguments: {} } },
        { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } },
      ])
      .expect(400);
    expect(body.error.code).toBe(-32600);
  });

  it('holds no stream open for a client that wants to hear of changes', async () => {
    const { access_token: token } = await signIn(user);
    const answer = await anonymous()
      .as(token)
      .post('/mcp')
      .set('Accept', 'application/json, text/event-stream')
      .set('Mcp-Method', 'subscriptions/listen')
      .set('MCP-Protocol-Version', '2026-07-28')
      .send({
        jsonrpc: '2.0',
        id: 1,
        method: 'subscriptions/listen',
        params: {
          notifications: { toolsListChanged: true },
          _meta: {
            'io.modelcontextprotocol/protocolVersion': '2026-07-28',
            'io.modelcontextprotocol/clientInfo': { name: 'new', version: '1' },
            'io.modelcontextprotocol/clientCapabilities': {},
          },
        },
      });
    expect(answer.text).toContain('limit reached');
  });
});
