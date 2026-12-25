import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { DateTime } from 'luxon';
import type { ReactNode } from 'react';
import { Route, Routes } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { AdminStats, Camera, Device, DeviceClass, Firmware, Fleet as FleetAnswer, User } from '@fg2/shared-types/v1';
import { Rail } from '@/app/shell/Rail';
import { LogProvider } from '@/log/LogProvider';
import { Me } from '@/screens/Me';
import { AdminOnly } from '@/screens/admin/AdminOnly';
import { Demo } from '@/screens/admin/Demo';
import { DeviceDiagnosis } from '@/screens/admin/DeviceDiagnosis';
import { FirmwareScreen } from '@/screens/admin/Firmware';
import { Fleet } from '@/screens/admin/Fleet';
import { filteredRows, flatten, fleetRows, NO_FILTER } from '@/screens/admin/fleet-rows';
import { staged } from '@/screens/admin/rollout';
import { Users } from '@/screens/admin/Users';
import { ThemeProvider } from '@/theme/ThemeProvider';
import { releaseHeld } from '@/ui/release-hold';
import { deviceWith } from './fixtures';
import { drawAt, json, NOT_FOUND } from './harness';
import { translate } from './translations';

/**
 * The fleet screens, which are the one part of the app that is not for growers.
 *
 * Three things matter more than the rest and are checked hardest. The first is
 * that an account which is not an administrator is shown no way in and, if it
 * follows a link anyway, is told so rather than shown a page that fails to
 * load. The second is the table's arithmetic: the chips are what an operator
 * narrows a fleet with, and a filter that quietly kept the wrong rows would be
 * read as the fleet itself. The third is the rollout, where the body that goes
 * on the wire is asserted field by field - it reaches hardware standing in
 * somebody's tent, and the contract is the only thing that says what it may
 * contain.
 *
 * The health card is the fourth: it is where whoever runs the install learns
 * that something has quietly stopped, so what it draws when the install's own
 * figures arrive, when the retention pass is null, and when that read fails
 * while the fleet answered are each checked - a figure nobody computed must
 * not appear, and a pass that has not happened must not read as a zero.
 *
 * The fetch is stubbed by route rather than the hooks being mocked, so what is
 * asserted about a write is the body that went on the wire.
 */

const session = vi.hoisted(() => ({ who: 'admin' as 'admin' | 'grower' }));

vi.mock('@/api/session', async importOriginal => {
  const { SIGNED_IN } = await import('./session');
  const original = await importOriginal<object>();
  const ADMIN = { ...SIGNED_IN, user: { ...SIGNED_IN.user!, id: 'user-1', handle: 'chris', isAdmin: true } };
  const seats = { admin: ADMIN, grower: SIGNED_IN };

  return { ...original, useSession: () => seats[session.who] };
});

const NOW = DateTime.now();

const CLASS: DeviceClass = {
  id: 'class-controller',
  createdAt: NOW.minus({ years: 1 }).toISO()!,
  name: 'controller',
  description: 'FG Controller 2.0',
  concurrentUpdates: 5,
  maxFailures: 10,
  firmwareIds: { stable: 'build-1', beta: null, alpha: null },
  rollout: { paused: false, percent: 100 },
};

const BUILD: Firmware = {
  id: 'build-1',
  createdAt: NOW.minus({ months: 1 }).toISO()!,
  classId: 'class-controller',
  // As the build container registers one: named after its class, called by the release's name.
  name: 'controller',
  version: 'Spring build',
  wasStable: true,
  changes: [],
};

const device = (over: Partial<Device> & { id: string }): Device =>
  deviceWith({
    createdAt: NOW.minus({ months: 6 }).toISO()!,
    classId: 'class-controller',
    serialNumber: 7,
    ownerId: 'user-2',
    state: {
      lastSeenAt: NOW.minus({ seconds: 20 }).toISO()!,
      claimedAt: NOW.minus({ months: 6 }).toISO()!,
      firmwareId: 'build-1',
      hardware: { sockets_n: '6' },
    },
    ...over,
  });

/** A fan and a lamp module, each in support's view: the cloud keeps leaf offsets and a lux factor beside every device. */
const SUPPORTED: Device[] = [
  device({ id: 'af-31', type: 'fan', classId: 'class-fan', name: 'Exhaust', configuration: { day: { temperature: 26 } } }),
  device({
    id: 'lm-12',
    type: 'light',
    classId: 'class-light',
    name: 'Lamp',
    configuration: { lights: { limit: 80 } },
    state: { ...deviceWith({}).state, limitBeforeDark: 100 },
  }),
];

/** A fan alone in its place, and one in none: either is the climate whose VPD Start draws, off its leaf offsets. */
const ALONE: Device[] = [
  device({ id: 'af-32', type: 'fan', classId: 'class-fan', name: 'Corner fan', spaceId: 'space-2', configuration: { day: { temperature: 25 } } }),
  device({ id: 'af-33', type: 'fan', classId: 'class-fan', name: 'Spare fan', spaceId: null, configuration: { day: { temperature: 24 } } }),
];

const DEVICES: Device[] = [
  device({ id: 'tc-7f3a', name: 'Tent 1' }),
  device({
    id: 'fg-1102',
    type: 'fridge',
    name: 'Fridge 1',
    ownerId: 'user-3',
    state: { ...device({ id: 'x' }).state, lastSeenAt: NOW.minus({ days: 3 }).toISO()!, firmwareId: 'build-old', hardware: {} },
  }),
  device({
    id: 'tc-00d4',
    name: 'controller',
    ownerId: null,
    spaceId: null,
    state: { ...device({ id: 'x' }).state, lastSeenAt: null, firmwareId: null },
  }),
];

const PEOPLE: User[] = [
  {
    id: 'user-2',
    createdAt: NOW.minus({ years: 1 }).toISO()!,
    email: 'mo@example.invalid',
    isAdmin: false,
    isActive: true,
    isDemo: false,
    activationCode: null,
    handle: 'mo',
    bio: null,
    avatarMediaId: null,
    publicProfile: false,
    privacy: { hideWeights: false, hideCounts: false },
    preferences: { units: { temperature: 'celsius', weight: 'grams', volume: 'liters' }, locale: 'en', timezone: 'UTC' },
    retention: { climateDays: null },
    notifications: {
      channels: { email: null, telegram: null, webhook: null },
      routing: { alerts: [], warnings: [], tasks: [], plan: [], weekly_timelapse: [] },
      quietHours: null,
      mutedUntil: null,
    },
    deletionStartedAt: null,
  },
];

const FLEET: FleetAnswer = {
  classes: [
    {
      classId: 'class-controller',
      name: 'controller',
      total: 3,
      online: 1,
      rollout: { paused: false, percent: 100 },
      firmwares: [
        {
          firmwareId: 'build-1',
          version: BUILD.version,
          name: BUILD.name,
          total: 2,
          online: 1,
          updating: 0,
          failed: 0,
          averageUpdateMs: null,
          maxUpdateMs: null,
        },
      ],
    },
  ],
  unclassifiedDevices: 1,
};

const camera = (over: Partial<Camera> & { id: string }): Camera => ({
  createdAt: NOW.minus({ months: 2 }).toISO()!,
  ownerId: 'user-2',
  kind: 'terpcam_controller',
  deviceId: 'tc-7f3a',
  spaceId: 'space-1',
  name: 'Cam',
  looksAt: null,
  plantIds: [],
  did: null,
  uid: null,
  ip: null,
  url: null,
  transport: null,
  tunnel: false,
  model: null,
  stillIntervalSeconds: 30,
  orientation: { rotation: 0, flipHorizontal: false, flipVertical: false },
  nightOff: false,
  maintenanceOff: false,
  phaseFilmNights: false,
  logErrors: false,
  staleWarning: true,
  entitlement: { validUntil: null, grant: null, tier: 'premium', renewalVisible: false },
  removedAt: null,
  state: { firstStillAt: '2026-01-01T12:00:00.000Z', lastStillAt: NOW.minus({ seconds: 40 }).toISO()!, lastError: null, firmwareVersion: '1.2.0' },
  ...over,
});

/** A pass from last night, so that its hour is what the card draws and its age is at least a day short of two. */
const LAST_NIGHT = NOW.minus({ days: 1 }).startOf('day').set({ hour: 3 });

const STATS: AdminStats = {
  collectedAt: NOW.minus({ seconds: 20 }).toISO()!,
  users: { total: 2, active: 2, admins: 1 },
  devices: { total: 4, claimed: 3, online: 1, updating: 0 },
  cameras: { total: 11, entitled: 11, stale: 4 },
  content: { spaces: 3, grows: 5, publicGrows: 1, plants: 12, entries: 400, media: 9000, mediaBytes: 2_254_857_830 },
  renders: { queued: 3, rendering: 1, failed: 0 },
  retention: { ranAt: LAST_NIGHT.toISO()!, reached: 143, devices: 96, days: 12, errors: 0 },
  alarmWatch: { ranAt: NOW.minus({ seconds: 30 }).toISO()!, devices: 223, unjudged: 0, failures: 0, failedAt: null },
};

/** The reader's own controller: the one row whose cams the account-scoped camera list can count. */
const MINE: Device = device({ id: 'tc-mine', name: 'My tent', ownerId: 'user-1' });

const server = {
  wrote: [] as { method: string; path: string; body: unknown }[],
  asked: [] as string[],
  devices: DEVICES,
  // What the accounts, fleet, stats and camera routes answer; a test that
  // needs a different install swaps these before drawing. The cameras are
  // pages, because the screen is expected to follow them.
  people: PEOPLE,
  fleet: FLEET,
  stats: (() => json(STATS)) as () => Response,
  cameras: [[]] as Camera[][],
  // What the device said lately.
  lines: [] as unknown[],
  builds: [BUILD] as Firmware[],
};

const BROKEN = { status: 500, code: 'internal', title: 'Something went wrong', detail: '', errors: [] };

const fetchStub = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const path = String(input).replace(/^.*\/v1/, '');
  const method = init?.method ?? 'GET';
  const body = init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined;

  if (method !== 'GET') {
    server.wrote.push({ method, path, body });
    return json({});
  }

  server.asked.push(path);
  if (path.startsWith('/admin/fleet')) return json(server.fleet);
  if (path.startsWith('/admin/stats')) return server.stats();
  if (path.startsWith('/admin/devices')) return json({ items: server.devices, nextCursor: null });
  if (path.startsWith('/admin/users')) return json({ items: server.people, nextCursor: null });
  if (path.startsWith('/admin/device-classes')) return json({ items: [CLASS], nextCursor: null });
  if (path.startsWith('/admin/firmwares')) return json({ items: server.builds, nextCursor: null });
  if (path.startsWith('/cameras')) {
    const cursor = new URL(String(input), 'http://stub.invalid').searchParams.get('cursor');
    const at = cursor ? Number(cursor.replace('page-', '')) : 0;
    return json({ items: server.cameras[at] ?? [], nextCursor: at + 1 < server.cameras.length ? `page-${at + 1}` : null });
  }
  if (path.startsWith('/alerts')) return json({ items: [], nextCursor: null });
  const other = [...SUPPORTED, ...ALONE].find(one => path === `/devices/${one.id}`);
  if (other) return json(other);
  if (path === '/devices/tc-7f3a') {
    return json({
      ...DEVICES[0],
      // Its light sensor reports lux, so the lux factor is one of its figures.
      state: { ...DEVICES[0].state, hardware: { ...DEVICES[0].state.hardware, ppfd: 'on' } },
      configuration: { day: { temperature: 26 }, daynight: { day: 21600, night: 64800, linearChange: 1 }, co2: { sunsetOff: 1 }, workmode: 'small' },
      control: {
        running: true,
        drying: false,
        mode: 'standard',
        energySaving: false,
        germinationChoices: { warnTooHumid: false, humidifierHolds: true },
        preset: null,
      },
    });
  }
  // Nobody's: its owner deleted their account with it two days ago.
  if (path === '/devices/tc-00d4') {
    return json({ ...DEVICES[2], state: { ...DEVICES[2].state, released: { at: NOW.minus({ days: 2 }).toISO()!, by: 'account_deleted' } } });
  }
  if (path.startsWith('/entries')) return json({ items: server.lines, nextCursor: null });
  // Support owns no place, so it reads each one it visits by the devices the place names.
  if (path === '/spaces') return json({ items: [], nextCursor: null });
  if (path === '/spaces/space-1/overview') {
    return json({ spaceId: 'space-1', name: 'Blue Dream tent', deviceIds: ['tc-7f3a', 'af-31', 'lm-12'], climates: [] });
  }
  if (path === '/spaces/space-2/overview') return json({ spaceId: 'space-2', name: 'Corner', deviceIds: ['af-32'], climates: [] });

  return json(NOT_FOUND, 404);
}) as unknown as typeof fetch;

const wrapped = (node: ReactNode) => drawAt(<ThemeProvider>{node}</ThemeProvider>);

beforeAll(() => translate());

beforeEach(() => {
  vi.stubGlobal('fetch', fetchStub);
  session.who = 'admin';
  server.wrote = [];
  server.asked = [];
  server.people = PEOPLE;
  server.fleet = FLEET;
  server.stats = () => json(STATS);
  server.devices = DEVICES;
  server.cameras = [[]];
  server.lines = [];
  server.builds = [BUILD];
});

afterEach(() => vi.unstubAllGlobals());

describe('the way in', () => {
  it('gives an administrator one row under Ich that leads to the fleet, and the rail none', () => {
    wrapped(
      <LogProvider>
        <Rail />
        <main>
          <Me />
        </main>
      </LogProvider>,
    );

    const page = within(screen.getByRole('main'));
    expect(page.getByRole('link', { name: /^Admin/ })).toHaveTextContent('admin only');
    expect(
      page
        .getAllByRole('link')
        .map(link => link.getAttribute('href'))
        .filter(to => to?.startsWith('/admin')),
    ).toEqual(['/admin/fleet']);
    const rail = within(screen.getByRole('navigation', { name: 'Main navigation' }));
    expect(rail.getAllByRole('link').map(link => link.getAttribute('href'))).not.toContain('/admin/fleet');
  });

  it('shows an ordinary account no admin row at all', () => {
    session.who = 'grower';
    wrapped(<Me />);

    expect(screen.getAllByRole('link').map(link => link.getAttribute('href'))).not.toContain('/admin/fleet');
    expect(screen.queryByRole('link', { name: /^Admin/ })).not.toBeInTheDocument();
  });

  it('answers an account that follows the link anyway with the reason, and asks the server for nothing', () => {
    session.who = 'grower';
    wrapped(
      <AdminOnly>
        <Fleet />
      </AdminOnly>,
    );

    expect(screen.getByText('Not for this account')).toBeInTheDocument();
    expect(server.asked).toHaveLength(0);
  });
});

describe('a window too narrow for a table a dozen columns wide', () => {
  it('says so to an administrator on a phone rather than folding the screen into a column', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));

    wrapped(
      <AdminOnly>
        <Fleet />
      </AdminOnly>,
    );

    // Under the heading the row on Ich carries, with the way back there: the arrow and the button.
    expect(screen.getByRole('heading', { name: 'Admin' })).toBeInTheDocument();
    expect(screen.getByText(/there is no phone layout of them\. Open this on a desktop, 900 px or wider\./)).toBeInTheDocument();
    const back = screen.getAllByRole('link', { name: 'Back to Me' });
    expect(back).toHaveLength(2);
    for (const way of back) expect(way).toHaveAttribute('href', '/me');
    expect(screen.queryByRole('navigation', { name: 'Admin' })).not.toBeInTheDocument();
    expect(server.asked).toHaveLength(0);
  });
});

/**
 * Ich has one row for the four screens, so the way from one to the next is
 * the strip under the head, and the way out is the arrow back to Ich.
 */
describe('the head of an admin screen', () => {
  const drawScreens = (at: string) =>
    drawAt(
      <ThemeProvider>
        <Routes>
          <Route path="/me" element={<h1>Me</h1>} />
          <Route path="/admin/fleet" element={<Fleet />} />
          <Route path="/admin/firmware" element={<FirmwareScreen />} />
          <Route path="/admin/users" element={<Users />} />
          <Route path="/admin/demo" element={<h1>Demo account</h1>} />
        </Routes>
      </ThemeProvider>,
      { at },
    );

  const strip = () => within(screen.getByRole('navigation', { name: 'Admin' }));
  const tabs = () => strip().getAllByRole('link');

  it('names the four screens as tabs, the one on screen marked, and each of the others one tap away', async () => {
    drawScreens('/admin/users');
    await screen.findByText('@mo');

    expect(tabs().map(tab => [tab.textContent, tab.getAttribute('href'), tab.getAttribute('aria-current')])).toEqual([
      ['Fleet', '/admin/fleet', null],
      ['Firmware', '/admin/firmware', null],
      ['Users', '/admin/users', 'page'],
      ['Demo account', '/admin/demo', null],
    ]);

    fireEvent.click(strip().getByRole('link', { name: 'Firmware' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Firmware' })).toBeInTheDocument();
    expect(tabs().map(tab => tab.getAttribute('aria-current'))).toEqual([null, 'page', null, null]);

    fireEvent.click(strip().getByRole('link', { name: 'Fleet' }));
    expect(await screen.findByText('tc-7f3a')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Fleet' })).toBeInTheDocument();

    fireEvent.click(strip().getByRole('link', { name: 'Demo account' }));
    expect(await screen.findByRole('heading', { name: 'Demo account' })).toBeInTheDocument();
  });

  it('explains a screen behind the help button beside its heading, with no paragraph over its controls', async () => {
    drawScreens('/admin/users');
    await screen.findByText('@mo');
    expect(
      within(screen.getByRole('columnheader', { name: /^Address/ })).getByRole('button', { name: 'About Addresses' }),
    ).toHaveAccessibleDescription(/^An address is on this screen and on no other in the app\./);

    fireEvent.click(strip().getByRole('link', { name: 'Firmware' }));
    expect(await screen.findByRole('button', { name: 'About Device classes' })).toHaveAccessibleDescription(/^A channel points at a build/);
    // Builds are registered by the build container only; the screen has no form for it.
    expect(screen.queryByText('Register a build')).not.toBeInTheDocument();

    fireEvent.click(strip().getByRole('link', { name: 'Fleet' }));
    expect(await screen.findByRole('button', { name: 'About Firmware rollout' })).toHaveAccessibleDescription(/^A class hands its build out/);
    expect(screen.queryByText(/A class hands its build out/, { selector: 'p' })).not.toBeInTheDocument();
  });

  it('leads back to Ich by its arrow', async () => {
    drawScreens('/admin/firmware');

    const back = await screen.findByRole('link', { name: 'Back to Me' });
    expect(back).toHaveAttribute('href', '/me');
    fireEvent.click(back);

    expect(await screen.findByRole('heading', { name: 'Me' })).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Admin' })).not.toBeInTheDocument();
  });
});

describe('the fleet table', () => {
  const drawFleet = async () => {
    wrapped(
      <AdminOnly>
        <Fleet />
      </AdminOnly>,
    );
    await screen.findByText('tc-7f3a');
  };

  it('counts the whole install in the heading, and the loaded rows under the table', async () => {
    await drawFleet();

    // Three devices in the one class plus the one in no class, and what the
    // server said is online - never a count of the rows that happen to be here.
    expect(screen.getByText('4 devices · 1 online')).toBeInTheDocument();
    expect(screen.getByText(/showing 3 of 3 loaded · 4 devices on this install/)).toBeInTheDocument();
    // Nothing else on the screen dates it: the pill beside the title says how old the read is - a read of a moment
    // ago in words, never "as of 0 s ago".
    expect(screen.getByText('as of just now')).toBeInTheDocument();
    expect(screen.queryByText(/as of 0 s ago/)).not.toBeInTheDocument();
  });

  it("follows the camera list past its first page, so a standalone cam on the second page is a row and the reader's own cams are counted whole", async () => {
    server.devices = [...DEVICES, MINE];
    server.cameras = [
      [camera({ id: 'cam-1', deviceId: 'tc-mine', ownerId: 'user-1' })],
      [camera({ id: 'cam-a41c', kind: 'terpcam_standalone', deviceId: null, name: 'standalone' })],
    ];
    await drawFleet();

    expect(await screen.findByText('cam-a41c')).toBeInTheDocument();
    const rows = screen.getAllByRole('row');
    expect(within(rows.find(row => within(row).queryByText('tc-mine'))!).getByText('6 · 1')).toBeInTheDocument();
    // Somebody else's controller: the account's camera list cannot count its cams, so the cell says nothing rather than zero.
    expect(within(rows.find(row => within(row).queryByText('tc-7f3a'))!).getByText('6 · —')).toBeInTheDocument();
    expect(screen.getByText(/cameras and the camera rows are the ones this account can see/)).toBeInTheDocument();
    // Every camera read asks for the biggest page there is, and the second hands the cursor back.
    const cameraReads = server.asked.filter(path => path.startsWith('/cameras'));
    expect(cameraReads.length).toBeGreaterThanOrEqual(2);
    expect(cameraReads.every(path => path.includes('limit=200'))).toBe(true);
    expect(cameraReads.some(path => path.includes('cursor=page-1'))).toBe(true);
    expect(screen.queryByText(/on no row/)).not.toBeInTheDocument();
  });

  it('names the owner by handle, says unclaimed where there is none, and never ranks a build', async () => {
    await drawFleet();

    const rows = screen.getAllByRole('row');
    expect(within(rows[1]).getByText('@mo')).toBeInTheDocument();
    expect(screen.getByText('not added by anyone yet')).toBeInTheDocument();
    // The build is drawn under the name it was registered with, and the row for
    // a build this install has no record of keeps the opaque id.
    expect(screen.getAllByText('Spring build').length).toBeGreaterThan(0);
    expect(screen.getByText('build-old')).toBeInTheDocument();
    // A claim stores the type where nobody named the device: the row says the type in words, never the key as a name.
    const unnamed = rows.find(row => row.textContent.includes('tc-00d4'))!;
    expect(unnamed).not.toHaveTextContent(/· controller/);
    expect(within(unnamed).getByText('Controller')).toBeInTheDocument();
  });

  it('narrows to one type, to what has been quiet for a day, and to what is not on stable', async () => {
    await drawFleet();

    fireEvent.click(screen.getByRole('button', { name: 'Quiet over a day' }));
    expect(screen.queryByText('tc-7f3a')).not.toBeInTheDocument();
    expect(screen.getByText('fg-1102')).toBeInTheDocument();
    expect(screen.getByText('tc-00d4')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Quiet over a day' }));
    fireEvent.change(screen.getByLabelText('Device type'), { target: { value: 'fridge' } });
    expect(screen.getByText('fg-1102')).toBeInTheDocument();
    expect(screen.queryByText('tc-7f3a')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Device type'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Not on Stable' }));
    expect(screen.queryByText('tc-7f3a')).not.toBeInTheDocument();
    expect(screen.getByText('fg-1102')).toBeInTheDocument();
  });

  it('searches what is on the row - the id, the name and the owner - and nothing that is not', async () => {
    await drawFleet();

    fireEvent.change(screen.getByLabelText('Search'), { target: { value: '@mo' } });
    expect(screen.getByText('tc-7f3a')).toBeInTheDocument();
    expect(screen.queryByText('fg-1102')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'Fridge 1' } });
    expect(screen.getByText('fg-1102')).toBeInTheDocument();
    expect(screen.queryByText('tc-7f3a')).not.toBeInTheDocument();
  });

  it('says what a search that matches nothing was looking for, and what the search reads, where the rows were', async () => {
    await drawFleet();

    // The tent a device stands in is exactly what the search does not read,
    // and what an operator with twenty tents types first.
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'Blue Dream' } });
    expect(screen.queryByText('tc-7f3a')).not.toBeInTheDocument();
    const rows = screen.getAllByRole('row');
    expect(rows).toHaveLength(2);
    expect(within(rows[1]).getByText(/No device matches “Blue Dream”/)).toBeInTheDocument();
    expect(within(rows[1]).getByText(/not the place it is in/)).toBeInTheDocument();

    // One press shows everything again, the search included.
    fireEvent.click(within(rows[1]).getByRole('button', { name: 'Show everything' }));
    expect(screen.getByText('tc-7f3a')).toBeInTheDocument();
    expect(screen.getByLabelText('Search')).toHaveValue('');
  });

  it('pauses a class with exactly the body the contract names, and nothing else', async () => {
    await drawFleet();

    fireEvent.click(await screen.findByRole('button', { name: 'Pause' }));

    await waitFor(() => expect(server.wrote).toHaveLength(1));
    expect(server.wrote[0].method).toBe('PATCH');
    expect(server.wrote[0].path).toBe('/admin/device-classes/class-controller');
    // `DeviceClassUpdate` carries the rollout whole - there is one rollout per
    // class and it is never anything but this pair - and no other field is sent.
    expect(server.wrote[0].body).toEqual({ rollout: { paused: true, percent: 100 } });
  });

  it('says what pausing would do before it is pressed', async () => {
    await drawFleet();

    expect(screen.getByText(/No further device of this class is told to update/)).toBeInTheDocument();
    expect(screen.getByText(/Staged at 100 %, which is about 3 of 3 devices/)).toBeInTheDocument();
  });

  /**
   * The table is paged and the class is not: a stage counted off the devices
   * this browser happens to hold would have told an administrator it reached
   * sixteen while the heading beside it said twenty-four, which is the sort of
   * arithmetic somebody acts on and then finds they had not.
   */
  it('counts the stage against the whole class, not the page of devices loaded', async () => {
    server.fleet = { ...FLEET, classes: [{ ...FLEET.classes[0], total: 24, online: 11 }] };
    await drawFleet();

    expect(screen.getByText(/24 devices · 11 online/)).toBeInTheDocument();
    expect(screen.getByText(/Staged at 100 %, which is about 24 of 24 devices/)).toBeInTheDocument();
  });
});

describe('support for a customer', () => {
  it('finds a device by the serial number on its type plate, whole, and opens its support view', async () => {
    wrapped(
      <AdminOnly>
        <Fleet />
      </AdminOnly>,
    );
    await screen.findByText('tc-7f3a');

    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'SN 7' } });
    const rows = screen.getAllByRole('row');
    // Every device of the fixture carries serial 7, and the one with no serial is left out.
    expect(rows.map(row => row.textContent)).toEqual(expect.arrayContaining([expect.stringContaining('tc-7f3a · SN 7')]));
    expect(screen.getByRole('link', { name: 'Open tc-7f3a' })).toHaveAttribute('href', '/admin/devices/tc-7f3a');

    fireEvent.change(screen.getByLabelText('Search'), { target: { value: '77' } });
    expect(screen.queryByText('tc-7f3a')).not.toBeInTheDocument();
  });

  it('shows a customer’s device: who has it, where its curves are, every setting it was sent, and what it said', async () => {
    drawAt(
      <ThemeProvider>
        <Routes>
          <Route
            path="/admin/devices/:deviceId"
            element={
              <AdminOnly>
                <DeviceDiagnosis />
              </AdminOnly>
            }
          />
        </Routes>
      </ThemeProvider>,
      { at: '/admin/devices/tc-7f3a' },
    );

    // Each setting in the words the app gives it, with where the firmware keeps it.
    const row = (stored: string) => screen.getByText(stored).closest('tr')!;
    expect(await screen.findByText('day.temperature = 26')).toBeInTheDocument();
    expect(row('day.temperature = 26')).toHaveTextContent(/^Day temperature.*26 °C$/);
    expect(row('workmode = small')).toHaveTextContent(/^Operation.*standard$/);
    // One device of the fleet's: it leads back there, and is none of the four tabs.
    expect(screen.getByRole('link', { name: 'Back to the fleet' })).toHaveAttribute('href', '/admin/fleet');
    // What the window is titled from: the view and whose it is, as two parts.
    expect(screen.getByRole('heading', { level: 1, name: 'Support view' })).toHaveAttribute('data-title', 'Support view · tc-7f3a');
    expect(screen.queryByRole('navigation', { name: 'Admin' })).not.toBeInTheDocument();
    expect(await screen.findByText('@mo · mo@example.invalid')).toBeInTheDocument();
    // A time of day is kept as seconds past midnight UTC, and read as the clock times it is, the customer's included.
    expect(await screen.findByText('06:00 UTC · 06:00 for the customer')).toBeInTheDocument();
    expect(row('daynight.day = 21600')).toHaveTextContent(/^Light on at/);
    expect(row('daynight.night = 64800')).toHaveTextContent(/^Light off at.*18:00 UTC · 18:00 for the customer$/);
    expect(await screen.findByText('Blue Dream tent')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Timeline' })).toHaveAttribute('href', '/timeline?space=space-1');
    expect(screen.getByText('The device has reported nothing yet.')).toBeInTheDocument();
    // What the server writes into a fridge's document, and what the cloud keeps beside it, in words as well.
    expect(row('co2.sunsetOff = 1')).toHaveTextContent(/^No CO₂ during sunset.*on$/);
    expect(row('daynight.linearChange = 1')).toHaveTextContent(/^Targets glide through sunrise and sunset.*on$/);
    expect(row('vpdLeafOffsetDay = -2')).toHaveTextContent(/^Leaf against air · day.*-2 °C$/);
    expect(row('ppfdLuxFactor = 0.015')).toHaveTextContent(/^Lux to PPFD factor.*0\.015$/);
    expect(row('control.running = true')).toHaveTextContent(/^Control.*on$/);
    expect(row('control.mode = standard')).toHaveTextContent(/^Operating mode.*Standard$/);
    expect(row('control.germinationChoices.humidifierHolds = true')).toHaveTextContent(/^Germination · hold the humidity/);
    expect(row('control.preset = null')).toHaveTextContent(/^Climate preset.*–$/);
    // It reads and writes nothing.
    expect(server.wrote).toEqual([]);
  });

  /** A fan's and a lamp module's support view listed leaf offsets and a lux-to-PPFD factor they have no use for. */
  it('lists of a fan beside a controller and of a lamp module only the figures they have a use for', async () => {
    for (const { id } of SUPPORTED) {
      drawAt(
        <ThemeProvider>
          <Routes>
            <Route
              path="/admin/devices/:deviceId"
              element={
                <AdminOnly>
                  <DeviceDiagnosis />
                </AdminOnly>
              }
            />
          </Routes>
        </ThemeProvider>,
        { at: `/admin/devices/${id}` },
      );

      // Its own document is listed, so its figures are on the page.
      expect(await screen.findByText(id === 'af-31' ? 'day.temperature = 26' : 'lights.limit = 80')).toBeInTheDocument();
      expect(screen.queryByText(/^vpdLeafOffset/)).not.toBeInTheDocument();
      expect(screen.queryByText(/^ppfdLuxFactor/)).not.toBeInTheDocument();
      // A lamp its place keeps dark carries the brightness it gets back beside its limit.
      if (id === 'lm-12') expect(screen.getByText('limitBeforeDark = 100')).toBeInTheDocument();
      cleanup();
    }
  });

  /** Alone, or in no place at all, a fan is the climate Start draws the VPD of: its leaf offsets are support's to read. */
  it("lists the leaf offsets of a fan whose figures are its place's, as its device page offers them", async () => {
    for (const { id } of ALONE) {
      drawAt(
        <ThemeProvider>
          <Routes>
            <Route
              path="/admin/devices/:deviceId"
              element={
                <AdminOnly>
                  <DeviceDiagnosis />
                </AdminOnly>
              }
            />
          </Routes>
        </ThemeProvider>,
        { at: `/admin/devices/${id}` },
      );

      expect(await screen.findByText('vpdLeafOffsetDay = -2')).toBeInTheDocument();
      expect(screen.getByText('vpdLeafOffsetNight = 0')).toBeInTheDocument();
      expect(screen.queryByText(/^ppfdLuxFactor/)).not.toBeInTheDocument();
      cleanup();
    }
  });

  it('says of a device nobody owns that its owner deleted their account with it, not that nobody ever added it', async () => {
    drawAt(
      <ThemeProvider>
        <Routes>
          <Route
            path="/admin/devices/:deviceId"
            element={
              <AdminOnly>
                <DeviceDiagnosis />
              </AdminOnly>
            }
          />
        </Routes>
      </ThemeProvider>,
      { at: '/admin/devices/tc-00d4' },
    );

    expect(await screen.findByText(/^nobody – its owner deleted their account on \d+ \w+ \d{4}$/)).toBeInTheDocument();
    expect(screen.queryByText('not added by anyone yet')).not.toBeInTheDocument();
  });

  /**
   * What the device said is read as the diary's own line - the words every list says - stamped with its hour
   * on another day too, since support reads when a restart fell, and without the mark of a line among a
   * grower's: every line here is the device's.
   */
  it('lists what the device said as lines of the diary, each with the hour it fell on', async () => {
    const at = NOW.minus({ days: 2 }).set({ hour: 3, minute: 12 });
    server.lines = [
      {
        id: 'line-1',
        kind: 'system',
        source: 'device',
        occurredAt: at.toISO(),
        authorId: null,
        severity: null,
        text: null,
        message: { key: 'message-co2-low', params: [] },
        values: { kind: 'system' },
        mediaIds: [],
      },
    ];
    drawAt(
      <Routes>
        <Route
          path="/admin/devices/:deviceId"
          element={
            <AdminOnly>
              <DeviceDiagnosis />
            </AdminOnly>
          }
        />
      </Routes>,
      { at: '/admin/devices/tc-7f3a' },
    );

    const line = (await screen.findByText(/Low CO₂/)).closest('li')!;
    expect(line).toHaveTextContent(new RegExp(`^${at.toFormat('d LLL HH:mm')}System: Low CO₂`));
    expect(line).not.toHaveTextContent('automatic');
  });

  it('flattens a document into the paths a support reader can search with the eye', () => {
    expect(flatten({ day: { temperature: 26, humidity: 60 }, sockets: [1, 2], workmode: 'small' })).toEqual([
      ['day.temperature', '26'],
      ['day.humidity', '60'],
      ['sockets', '[1,2]'],
      ['workmode', 'small'],
    ]);
  });
});

describe('the health card', () => {
  const drawFleet = async () => {
    wrapped(
      <AdminOnly>
        <Fleet />
      </AdminOnly>,
    );
    await screen.findByText('tc-7f3a');
  };

  it("draws the board's figures from the install's own answer, in its order, and calls the liveness what it is", async () => {
    await drawFleet();

    // Devices heard from, the picture bucket, the composer's queue - and never
    // a broker connection count, which is not this server's to give.
    expect(await screen.findByText(/^1 online · pictures 2\.1 GB · 3 renders queued ·$/)).toBeInTheDocument();
    expect(screen.getByText('0 failed')).toBeInTheDocument();
    expect(screen.queryByText(/MQTT \d|\d connected/)).not.toBeInTheDocument();

    // The pass from last night: its hour, its age, how far it got, and its errors as their own figure.
    expect(screen.getByText(/^Retention ran 03:00 · \d+ (h|d) ago · 143 devices reached ·$/)).toBeInTheDocument();
    expect(screen.getByText('0 errors')).toBeInTheDocument();

    // And the watchdog's own pass beside it, which is the line that says whether an offline alarm would be raised at all.
    expect(screen.getByText(/^Offline watch ran \d\d:\d\d · \d+ s ago · 223 devices watched ·$/)).toBeInTheDocument();
    expect(screen.getByText('0 not judged · 0 failed passes')).toBeInTheDocument();

    // The camera count is the install's total, not the length of the loaded list, which is empty here.
    expect(screen.getByText('11 cameras · 4 delivering nothing')).toBeInTheDocument();
    expect(screen.getByText(/figures as of \d+ s ago/)).toBeInTheDocument();

    // What is still not answered is named, and what now is has left the sentence.
    const closing = screen.getByText(/Not here because this install answers no figure for them yet/);
    expect(closing).toHaveTextContent(/time-series database/);
    expect(closing).toHaveTextContent(/MQTT connections/);
    expect(closing).not.toHaveTextContent(/retention/);
    expect(closing).not.toHaveTextContent(/picture bucket/);
  });

  it('says nobody has swept since this server started when the pass is null, and never draws that as a zero', async () => {
    server.stats = () => json({ ...STATS, retention: null });
    await drawFleet();

    expect(await screen.findByText('No retention pass since this server started')).toBeInTheDocument();
    expect(screen.queryByText(/0 errors/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Retention ran/)).not.toBeInTheDocument();
  });

  /**
   * The state pass 7 found the restored install in: the watchdog had failed
   * every one of a hundred and seventy-five passes and nothing on any screen
   * said so, while the alerts inbox reported that nothing had gone wrong. The
   * card is what has to say it, so it draws the failures with no pass to date
   * rather than falling silent along with the loop.
   */
  it('says the offline watch has completed no pass, and counts the ones that failed', async () => {
    server.stats = () => json({ ...STATS, alarmWatch: { ranAt: null, devices: 0, unjudged: 0, failures: 175, failedAt: NOW.toISO()! } });
    await drawFleet();

    expect(await screen.findByText('No offline-alarm pass has completed since this server started ·')).toBeInTheDocument();
    expect(screen.getByText('0 not judged · 175 failed passes')).toBeInTheDocument();
    expect(screen.queryByText(/Offline watch ran/)).not.toBeInTheDocument();
  });

  /** A pass that completed over a store that would not answer for part of the fleet: those devices are named, not counted as calm. */
  it('counts the devices a completed pass could not vouch for', async () => {
    server.stats = () => json({ ...STATS, alarmWatch: { ...STATS.alarmWatch, devices: 223, unjudged: 218 } });
    await drawFleet();

    expect(await screen.findByText('218 not judged · 0 failed passes')).toBeInTheDocument();
  });

  it("keeps the table and the lines counted from the fleet when the install's figures cannot be read, and names what is missing with them", async () => {
    server.stats = () => json(BROKEN, 500);
    await drawFleet();

    expect(await screen.findByText('Could not read the install’s own figures.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    // Nothing that only the stats route answers is drawn from anything else.
    expect(screen.queryByText(/pictures \d/)).not.toBeInTheDocument();
    expect(screen.queryByText(/renders queued/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Retention ran|No retention pass/)).not.toBeInTheDocument();
    // The fleet answer's own lines stay, and the closing line says what went with the failed read.
    expect(screen.getByText('0 installing · 0 gave up')).toBeInTheDocument();
    expect(screen.getByText('1 device in no class, which no rollout reaches')).toBeInTheDocument();
    expect(screen.getByText(/Nor, until they are read: devices online/)).toBeInTheDocument();
    expect(screen.getByText('4 devices · 1 online')).toBeInTheDocument();
  });

  it('tells an administrator of an older server that the route is not there, rather than that the read failed', async () => {
    server.stats = () => json(NOT_FOUND, 404);
    await drawFleet();

    expect(await screen.findByText(/This server does not answer its own figures yet/)).toBeInTheDocument();
    // The account's own camera list never stands in for the install's count.
    expect(screen.queryByText(/delivering nothing/)).not.toBeInTheDocument();
    expect(screen.getByText(/Nor, until they are read:.*the camera count/)).toBeInTheDocument();
  });
});

describe('the staged rollout, on the screen that has the builds in front of it', () => {
  it('writes nothing until it is applied, and then only the field that changed', async () => {
    wrapped(
      <AdminOnly>
        <FirmwareScreen />
      </AdminOnly>,
    );
    await screen.findByText('Device classes');

    // stable, beta, alpha, and the class the register form is pointed at.
    const [, beta] = screen.getAllByRole('combobox');
    fireEvent.change(beta, { target: { value: 'build-1' } });
    expect(server.wrote).toHaveLength(0);

    // What it would reach, before it is pressed and again in the sheet.
    expect(screen.getAllByText(/Beta will point at Spring build/).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Apply the change' }));

    await waitFor(() => expect(server.wrote).toHaveLength(1));
    expect(server.wrote[0].method).toBe('PATCH');
    expect(server.wrote[0].path).toBe('/admin/device-classes/class-controller');
    // `DeviceClassUpdate` is partial, and a class is one document: the rollout,
    // the pace and the failure limit were not touched, so they are not sent.
    expect(server.wrote[0].body).toEqual({ firmwareIds: { stable: 'build-1', beta: 'build-1', alpha: null } });
  });

  it('is no draft any more once it is applied, so a new release need not wait for the page to be left', async () => {
    wrapped(
      <AdminOnly>
        <FirmwareScreen />
      </AdminOnly>,
    );
    await screen.findByText('Device classes');
    const failures = screen.getAllByRole('spinbutton')[1];
    failures.focus();
    fireEvent.change(failures, { target: { value: '7' } });
    expect(releaseHeld()).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Apply the change' }));
    await waitFor(() => expect(server.wrote).toHaveLength(1));
    await waitFor(() => expect(releaseHeld()).toBe(false));
  });

  /** The classes were headed by their keys ("controller", "plug"), the channels in two cases, the switch a chip's height. */
  it('names a class by its type in words, every channel in one case, and its rollout switch a step high', async () => {
    wrapped(
      <AdminOnly>
        <FirmwareScreen />
      </AdminOnly>,
    );
    await screen.findByText('Device classes');

    expect(screen.getAllByText('Controller').length).toBeGreaterThan(0);
    expect(screen.queryByText('controller')).not.toBeInTheDocument();
    expect(screen.getByText(/^Stable · /)).toBeInTheDocument();
    expect(screen.getByText(/^Beta · /)).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Running' }).className).toMatch(/runs/);
  });

  /**
   * A class the server seeded is described in English words for its kind ("Light Controller" under "Licht"); a model's
   * own name stays. A build's counts are facts that break between them: one line was cut by the pinned actions
   * ("21 auf…").
   */
  it('says a seeded class´s words in the reader´s language, and a build´s counts as facts that break between them', async () => {
    await translate(['en', 'de'], 'de');
    // Awaited: the next test renders in English only once the language is back.
    onTestFinished(() => translate());
    server.fleet = {
      ...FLEET,
      classes: [{ ...FLEET.classes[0], firmwares: [{ ...FLEET.classes[0].firmwares[0], total: 7, online: 4, failed: 21 }] }],
    };
    const light = {
      ...CLASS,
      id: 'class-light',
      name: 'light',
      description: 'Light Controller',
      firmwareIds: { stable: null, beta: null, alpha: null },
    };
    const classes = vi.fn(() => json({ items: [CLASS, light], nextCursor: null }));
    const before = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).includes('/admin/device-classes') ? classes() : before(input, init),
    );
    onTestFinished(() => void (globalThis.fetch = before));
    wrapped(
      <AdminOnly>
        <FirmwareScreen />
      </AdminOnly>,
    );
    await screen.findByText('Spring build');

    expect(screen.getByText(/· Lichtsteuerung$/)).toBeInTheDocument();
    expect(screen.queryByText(/Light Controller/)).not.toBeInTheDocument();
    expect(screen.getByText(/· FG Controller 2\.0$/)).toBeInTheDocument();
    const counts = screen.getByText('21 aufgegeben').closest('td')!;
    expect(counts.className).not.toMatch(/mono/);
    expect([...counts.querySelectorAll('span')].some(one => one.textContent === '4 online')).toBe(true);
  });

  it('refuses to delete a build a channel still points at, with the reason the server would give', async () => {
    wrapped(
      <AdminOnly>
        <FirmwareScreen />
      </AdminOnly>,
    );
    await screen.findByText('Spring build');

    expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled();
    expect(screen.getByText('A channel still points at this build. Point it elsewhere first.')).toBeInTheDocument();
  });

  /** The old page renamed a build's version - what the release is called - on every build of the release at once. */
  it('renames the build by its version, and every build of the same release with it unless told not to', async () => {
    const fridge: Firmware = { ...BUILD, id: 'build-2', classId: 'class-fridge', name: 'fridge' };
    const other: Firmware = { ...BUILD, id: 'build-3', version: 'Summer build', createdAt: NOW.minus({ days: 1 }).toISO()!, wasStable: false };
    server.builds = [BUILD, fridge, other];
    wrapped(
      <AdminOnly>
        <FirmwareScreen />
      </AdminOnly>,
    );
    await screen.findByText('Summer build');

    const row = screen.getAllByText('Spring build')[0].closest('tr')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Rename' }));
    const sheet = screen.getByRole('dialog', { name: 'Rename the build' });
    expect(within(sheet).getByLabelText('Also the other build named Spring build')).toBeChecked();
    fireEvent.change(within(sheet).getByRole('textbox', { name: 'Build name' }), { target: { value: 'v1.4 ' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(server.wrote).toEqual([
        { method: 'PATCH', path: '/admin/firmwares/build-1', body: { version: 'v1.4' } },
        { method: 'PATCH', path: '/admin/firmwares/build-2', body: { version: 'v1.4' } },
      ]),
    );
  });

  it('renames only the one build where the box is cleared', async () => {
    server.builds = [BUILD, { ...BUILD, id: 'build-2', classId: 'class-fridge', name: 'fridge' }];
    wrapped(
      <AdminOnly>
        <FirmwareScreen />
      </AdminOnly>,
    );
    await screen.findAllByText('Spring build');

    fireEvent.click(within(screen.getByRole('table', { name: 'Builds of Controller' })).getByRole('button', { name: 'Rename' }));
    const sheet = screen.getByRole('dialog', { name: 'Rename the build' });
    fireEvent.click(within(sheet).getByLabelText('Also the other build named Spring build'));
    fireEvent.change(within(sheet).getByRole('textbox', { name: 'Build name' }), { target: { value: 'v1.4' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(server.wrote).toEqual([{ method: 'PATCH', path: '/admin/firmwares/build-1', body: { version: 'v1.4' } }]));
  });

  it('lists a class´s builds oldest first, and sorts them by a heading pressed', async () => {
    const newer: Firmware = { ...BUILD, id: 'build-2', version: 'Alpha one', createdAt: NOW.minus({ days: 1 }).toISO()!, wasStable: false };
    server.builds = [newer, BUILD];
    const unknown = { ...FLEET.classes[0].firmwares[0], firmwareId: null, version: 'unknown', name: null, total: 1 };
    server.fleet = { ...FLEET, classes: [{ ...FLEET.classes[0], firmwares: [...FLEET.classes[0].firmwares, unknown] }] };
    wrapped(
      <AdminOnly>
        <FirmwareScreen />
      </AdminOnly>,
    );
    await screen.findByText('Alpha one');

    const order = () =>
      within(screen.getByRole('table', { name: 'Builds of Controller' }))
        .getAllByRole('row')
        .slice(1)
        .map(row => row.querySelector('td')!.textContent);
    // The devices on a build nobody registered stay last, as on the old page.
    expect(order()).toEqual([expect.stringMatching(/^Spring build/), expect.stringMatching(/^Alpha one/), 'Firmware not registered here']);

    fireEvent.click(screen.getByRole('button', { name: /^Registered/ }));
    expect(order()).toEqual([expect.stringMatching(/^Alpha one/), expect.stringMatching(/^Spring build/), 'Firmware not registered here']);

    fireEvent.click(screen.getByRole('button', { name: /^Build/ }));
    expect(order()[0]).toMatch(/^Alpha one/);
    fireEvent.click(screen.getByRole('button', { name: /^Build/ }));
    expect(order()[0]).toMatch(/^Spring build/);
  });

  it('narrows the builds to what a grower can pick by default: stable once, newer than that, or pointed at', async () => {
    const dead: Firmware = { ...BUILD, id: 'build-0', version: 'Dead end', createdAt: NOW.minus({ months: 2 }).toISO()!, wasStable: false };
    const fresh: Firmware = { ...BUILD, id: 'build-2', version: 'Fresh', createdAt: NOW.minus({ days: 1 }).toISO()!, wasStable: false };
    server.builds = [fresh, BUILD, dead];
    wrapped(
      <AdminOnly>
        <FirmwareScreen />
      </AdminOnly>,
    );
    await screen.findByText('Fresh');

    // On until it is switched off.
    expect(screen.getByLabelText('Only what growers can pick')).toBeChecked();
    expect(screen.queryByText('Dead end')).not.toBeInTheDocument();
    expect(screen.getAllByText('Spring build').length).toBeGreaterThan(0);

    fireEvent.click(screen.getByLabelText('Only what growers can pick'));
    expect(screen.getByText('Dead end')).toBeInTheDocument();
  });

  it('points a channel at a row´s build in one step, asked first, as the old beta, alpha and rollout buttons did', async () => {
    wrapped(
      <AdminOnly>
        <FirmwareScreen />
      </AdminOnly>,
    );
    await screen.findByText('Device classes');

    const row = within(screen.getByRole('table', { name: 'Builds of Controller' })).getAllByRole('row')[1];
    expect(within(row).getByRole('button', { name: 'Stable' })).toBeDisabled();
    fireEvent.click(within(row).getByRole('button', { name: 'Alpha' }));
    expect(server.wrote).toHaveLength(0);
    fireEvent.click(await screen.findByRole('button', { name: 'Apply the change' }));

    await waitFor(() =>
      expect(server.wrote).toEqual([
        {
          method: 'PATCH',
          path: '/admin/device-classes/class-controller',
          body: { firmwareIds: { stable: 'build-1', beta: null, alpha: 'build-1' } },
        },
      ]),
    );
  });

  it('keeps a build devices still run, and shows how long an update to it took', async () => {
    const spare: Firmware = { ...BUILD, id: 'build-2', version: 'Spare', createdAt: NOW.minus({ days: 1 }).toISO()!, wasStable: false };
    server.builds = [BUILD, spare];
    server.fleet = {
      ...FLEET,
      classes: [
        {
          ...FLEET.classes[0],
          firmwares: [
            FLEET.classes[0].firmwares[0],
            { ...FLEET.classes[0].firmwares[0], firmwareId: 'build-2', version: 'Spare', total: 1, averageUpdateMs: 42_000, maxUpdateMs: 61_400 },
          ],
        },
      ],
    };
    wrapped(
      <AdminOnly>
        <FirmwareScreen />
      </AdminOnly>,
    );
    const row = (await screen.findByText('Spare')).closest('tr')!;

    expect(within(row).getByRole('button', { name: 'Delete' })).toBeDisabled();
    expect(within(row).getByText('Devices still run or install this build.')).toBeInTheDocument();
    expect(within(row).getByText('avg 42 s · max 61 s')).toBeInTheDocument();
  });

  it('renames and describes a class, said before it is applied', async () => {
    wrapped(
      <AdminOnly>
        <FirmwareScreen />
      </AdminOnly>,
    );
    await screen.findByText('Device classes');

    fireEvent.change(screen.getByRole('textbox', { name: 'Description' }), { target: { value: 'FG Controller 2.1' } });
    expect(screen.getAllByText('The description becomes: FG Controller 2.1').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Apply the change' }));

    await waitFor(() =>
      expect(server.wrote).toEqual([{ method: 'PATCH', path: '/admin/device-classes/class-controller', body: { description: 'FG Controller 2.1' } }]),
    );
  });
});

describe('the accounts', () => {
  it('resets a password without sending anything else, and says whose account it is', async () => {
    wrapped(
      <AdminOnly>
        <Users />
      </AdminOnly>,
    );
    await screen.findByText('@mo');

    fireEvent.click(screen.getByRole('button', { name: 'Change' }));
    expect(await screen.findByText(/This is somebody else’s account: @mo/)).toBeInTheDocument();
    // Drawn outside the table: inside the row's pinned cell the cells of the rows after it stood over its scrim.
    const sheet = screen.getByRole('dialog');
    expect(sheet.closest('table')).toBeNull();
    expect(within(sheet).getByLabelText('May run this install').closest('label')?.className).toMatch(/check/);

    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'a new one' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(server.wrote).toHaveLength(1));
    expect(server.wrote[0].method).toBe('PATCH');
    expect(server.wrote[0].path).toBe('/admin/users/user-2');
    expect(server.wrote[0].body).toEqual({ password: 'a new one' });
  });

  it('keeps an address out of every request it makes, the search included', async () => {
    wrapped(
      <AdminOnly>
        <Users />
      </AdminOnly>,
    );
    await screen.findByText('@mo');

    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'mo@example.invalid' } });

    expect(screen.getByText('mo@example.invalid')).toBeInTheDocument();
    expect(server.asked.some(path => path.includes('@') || path.includes('example'))).toBe(false);
  });
});

describe('the counts', () => {
  it('puts one device and one admin in the singular, and the rest in the plural', async () => {
    server.fleet = { classes: [{ ...FLEET.classes[0], total: 1, online: 1 }], unclassifiedDevices: 0 };
    server.people = [{ ...PEOPLE[0], id: 'user-1', handle: 'chris', email: 'chris@example.invalid', isAdmin: true }, PEOPLE[0]];

    wrapped(
      <AdminOnly>
        <Fleet />
      </AdminOnly>,
    );
    await screen.findByText('tc-7f3a');
    // Once in the heading, once in the rollout card's block for the class.
    expect(screen.getAllByText('1 device · 1 online')).toHaveLength(2);

    wrapped(
      <AdminOnly>
        <Users />
      </AdminOnly>,
    );
    await screen.findByText('@chris');
    expect(screen.getByText('2 accounts · 1 admin · 0 not activated')).toBeInTheDocument();
  });
});

describe("the administrator's own row", () => {
  const ME: User = { ...PEOPLE[0], id: 'user-1', handle: 'chris', email: 'chris@example.invalid', isAdmin: true };
  const OTHER_ADMIN: User = { ...PEOPLE[0], id: 'user-9', handle: 'mandy', email: 'mandy@example.invalid', isAdmin: true };

  const drawUsers = async () => {
    wrapped(
      <AdminOnly>
        <Users />
      </AdminOnly>,
    );
    await screen.findByText('@chris');
    return screen.getAllByRole('row');
  };

  it('never offers the flip that would leave the install with no administrator at all', async () => {
    server.people = [ME, PEOPLE[0]];
    const rows = await drawUsers();

    fireEvent.click(within(rows[1]).getByRole('button', { name: 'Change' }));
    expect(await screen.findByText('This is your own account.')).toBeInTheDocument();
    expect(screen.getByLabelText('May run this install')).toBeDisabled();
    expect(screen.getByLabelText('Active')).toBeDisabled();
    expect(screen.getByText(/the only administrator this install has/)).toBeInTheDocument();
  });

  it('asks before taking its own rights away, names what is lost, and writes nothing until the question is answered', async () => {
    server.people = [ME, OTHER_ADMIN];
    const rows = await drawUsers();

    fireEvent.click(within(rows[1]).getByRole('button', { name: 'Change' }));
    const box = await screen.findByLabelText('May run this install');
    expect(box).toBeEnabled();
    fireEvent.click(box);
    expect(screen.getByText(/the Admin section is gone for you the moment this is saved/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(server.wrote).toHaveLength(0);
    expect(await screen.findByText('Change your own account?')).toBeInTheDocument();

    // Cancelling the question keeps the draft; the second press is the one that writes.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByLabelText('May run this install')).not.toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Save anyway' }));

    await waitFor(() => expect(server.wrote).toHaveLength(1));
    expect(server.wrote[0].method).toBe('PATCH');
    expect(server.wrote[0].path).toBe('/admin/users/user-1');
    expect(server.wrote[0].body).toEqual({ isAdmin: false });
  });

  it("changes somebody else's rights without a question, as before", async () => {
    server.people = [ME, OTHER_ADMIN];
    const rows = await drawUsers();

    fireEvent.click(within(rows[2]).getByRole('button', { name: 'Change' }));
    fireEvent.click(await screen.findByLabelText('May run this install'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(server.wrote).toHaveLength(1));
    expect(server.wrote[0].body).toEqual({ isAdmin: false });
  });

  it('tells the truth about what deletion leaves behind, and that the configured account is kept', async () => {
    server.people = [ME, PEOPLE[0]];
    const rows = await drawUsers();

    fireEvent.click(within(rows[2]).getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText(/What they wrote in other people’s places stays there and loses their name/)).toBeInTheDocument();
    expect(screen.queryByText(/the server keeps it/)).not.toBeInTheDocument();
    // The prompt is set in small caps and a phone capitalises the first
    // letter, so the handle counts however it is cased.
    fireEvent.change(screen.getByLabelText('Type mo to confirm'), { target: { value: 'Mo' } });
    expect(screen.getByRole('button', { name: 'Delete the account' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Delete the account' }).className).toMatch(/dangerFilled/);
    // The one danger confirm: the yes, and "Cancel" beside it, which writes nothing.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('button', { name: 'Delete the account' })).not.toBeInTheDocument();

    fireEvent.click(within(rows[1]).getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText(/the server keeps it/)).toBeInTheDocument();
  });
});

describe('the demo account', () => {
  const ME: User = { ...PEOPLE[0], id: 'user-1', handle: 'chris', isAdmin: true };
  const THEIRS: User = { ...PEOPLE[0], isDemo: true };

  const drawDemo = () =>
    wrapped(
      <AdminOnly>
        <Demo />
      </AdminOnly>,
    );

  it('becomes the account signed in with, asked first and said what that opens and whose place it takes', async () => {
    server.people = [ME, THEIRS];
    drawDemo();

    expect(await screen.findByText('@mo is the demo account.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Make this account the demo account' }));
    expect(server.wrote).toHaveLength(0);
    expect(screen.getByText(/Anybody may then look at everything @chris owns.*@mo is no longer the demo account then\./)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Make this account the demo account' }));
    await waitFor(() => expect(server.wrote).toEqual([{ method: 'PATCH', path: '/admin/users/user-1', body: { isDemo: true } }]));
  });

  it('ends on whichever account it is, and is not offered to the one that has it', async () => {
    server.people = [{ ...ME, isDemo: true }];
    drawDemo();

    expect(await screen.findByText('@chris is the demo account.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Make this account the demo account' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'End the demo' }));
    fireEvent.click(screen.getByRole('button', { name: 'End the demo' }));
    await waitFor(() => expect(server.wrote).toEqual([{ method: 'PATCH', path: '/admin/users/user-1', body: { isDemo: false } }]));
  });

  it('says there is none, and offers nothing to end', async () => {
    server.people = [ME];
    drawDemo();

    expect(await screen.findByText(/No account is the demo account/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'End the demo' })).not.toBeInTheDocument();
  });

  it('can be any account, from its row under Users, which says what that opens and asks', async () => {
    server.people = [ME, PEOPLE[0]];
    wrapped(
      <AdminOnly>
        <Users />
      </AdminOnly>,
    );

    fireEvent.click(within((await screen.findByText('@mo')).closest('tr')!).getByRole('button', { name: 'Change' }));
    fireEvent.click(await screen.findByLabelText('Demo account'));
    expect(screen.getByText(/everything @mo owns.*The demo account so far, if there is one, stops being it\./)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(server.wrote).toHaveLength(0);
    expect(await screen.findByText('Make @mo the demo account?')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Make it the demo account' }));
    await waitFor(() => expect(server.wrote).toEqual([{ method: 'PATCH', path: '/admin/users/user-2', body: { isDemo: true } }]));
  });

  it.each([
    ['nobody', PEOPLE, 'No account is the demo account'],
    ['an account with devices', [THEIRS], /^Demo @mo · 1 of 1 device alive · last word .+ ago$/],
    ['an account without any', [{ ...ME, isDemo: true }], 'Demo @chris · no device'],
  ])('is on the health card: %s', async (_whose, people, line) => {
    server.people = people;
    wrapped(
      <AdminOnly>
        <Fleet />
      </AdminOnly>,
    );

    expect(await screen.findByText(line)).toBeInTheDocument();
  });
});

describe('the arithmetic behind the table', () => {
  const rows = () =>
    fleetRows({
      devices: DEVICES,
      cameras: [],
      classes: [CLASS],
      firmwares: [BUILD],
      people: new Map(PEOPLE.map(one => [one.id, one])),
      readerId: 'user-1',
    });

  it('puts the hardware heard from most recently first, and the one that never spoke last', () => {
    expect(rows().map(row => row.id)).toEqual(['tc-7f3a', 'fg-1102', 'tc-00d4']);
  });

  it('reads the socket count off what the device itself reported, and leaves it out where no build reported one', () => {
    expect(rows().map(row => row.sockets)).toEqual([6, null, 6]);
  });

  it('counts a device with no class as neither behind nor on stable, so a filter never claims it is either', () => {
    const noClass = filteredRows(
      fleetRows({
        devices: [device({ id: 'sim-1', classId: null })],
        cameras: [],
        classes: [CLASS],
        firmwares: [BUILD],
        people: new Map(),
        readerId: null,
      }),
      { ...NO_FILTER, behind: true },
      NOW,
    );

    expect(noClass).toHaveLength(0);
  });

  it('works a stage out as the share of a count, which is what an operator is weighing', () => {
    expect(staged(10, 118)).toBe(12);
    expect(staged(0, 118)).toBe(0);
    expect(staged(100, 118)).toBe(118);
  });
});
