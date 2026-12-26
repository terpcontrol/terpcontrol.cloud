import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { DateTime } from 'luxon';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Device, DeviceCapabilities, Socket, SocketPage } from '@fg2/shared-types/v1';
import { api } from '@/api/client';
import { ApiError } from '@/api/problem';
import type { Told } from '@/log/log-context';
import { draftFor, problemOf, rolesFor, secondsOfSpan, spanOf, updateOf } from '@/screens/devices/socket-form';
import { rowsOf } from '@/screens/devices/sockets';
import { drawDevicePages } from './device-pages';
import { NOT_FOUND } from './harness';
import { SIGNED_IN, spaceWhere } from './session';
import { translate } from './translations';

/**
 * What a device's own page lets its owner do beyond the everyday: which build
 * it is put on by hand, giving it up, and pairing, timing, changing and
 * removing the smart sockets it drives.
 */

vi.mock('@/api/client', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

vi.mock('@/api/session', async importOriginal => {
  const { SIGNED_IN: signedIn } = await import('./session');
  return { ...(await importOriginal<object>()), mediaUrl: (id: string) => `/media/${id}`, useSession: () => signedIn };
});

/** What the page said in a toast, each with the way it is taken back. */
const told: Told[] = [];
vi.mock('@/log/log-context', async importOriginal => ({
  ...(await importOriginal<object>()),
  useLog: () => ({ tell: (one: Told) => told.push(one) }),
}));
/** Whether the device leads its place, as the page reads it: null while the place is not read yet. */
const place = vi.hoisted(() => ({ leads: true as boolean | null }));
vi.mock('@/screens/control/lead', () => ({ useLeads: () => place.leads }));
vi.mock('@/screens/control/OwnSettings', () => ({ OwnSettings: () => null }));

const CAPABILITIES: DeviceCapabilities = {
  socketOverride: true,
  socketTimer: true,
  lightOverride: false,
  lightHold: false,
  roles: ['heater', 'dehumidifier', 'co2', 'light', 'secondary_light', 'pump', 'custom_timer', 'humidifier'],
  pulseSeconds: {},
};

const controller = (over: Partial<Device> = {}): Device =>
  ({
    id: 'sim-controller-1',
    name: 'controller',
    type: 'controller',
    classId: 'class-controller',
    ownerId: SIGNED_IN.user!.id,
    spaceId: 'space-1',
    firmware: { channel: 'manual', targetId: null },
    configuration: null,
    control: null,
    settings: { vpdLeafOffsetDay: 0, vpdLeafOffsetNight: 0, ppfdLuxFactor: 0 },
    state: { lastSeenAt: DateTime.now().minus({ seconds: 20 }).toISO()!, firmwareId: 'fw-old', hardware: {}, maintenanceUntil: null },
    ...over,
  }) as unknown as Device;

const BUILDS = [
  {
    id: 'fw-old',
    createdAt: '2026-08-01T10:00:00.000Z',
    classId: 'class-controller',
    name: 'controller',
    version: 'a1b2c3d',
    wasStable: true,
    channels: [],
  },
  {
    id: 'fw-new',
    createdAt: '2026-09-15T10:00:00.000Z',
    classId: 'class-controller',
    name: 'controller',
    version: 'e4f5a6b',
    wasStable: false,
    channels: ['beta'],
  },
];

const socket = (over: Partial<Socket> = {}): Socket => ({
  slot: 0,
  role: 'heater',
  hardwareId: '5BAD22AB0B99',
  address: '10.0.0.63',
  state: 'off',
  override: null,
  timer: null,
  stateChangedAt: null,
  ...over,
});

/** What the newer build changes against the one running: a plain note, then one that matters with its action. */
const CHANGES = {
  direction: 'newer',
  since: 'running',
  from: { id: 'fw-old', version: 'a1b2c3d', createdAt: '2026-11-01T08:00:00.000Z' },
  to: { id: 'fw-new', version: 'e4f5a6b', createdAt: '2026-11-20T08:00:00.000Z' },
  notes: [
    { id: 'knob-menu', type: 'changed', important: false, action: null, text: 'The knob menu wraps around at its ends.' },
    {
      id: 'rh-sensor',
      type: 'fixed',
      important: true,
      action: 'Check the humidity target after updating.',
      text: 'Humidity no longer reads 0 % after a restart.',
    },
  ],
};

/** What the API answers: the one device, the place it stands in, its sockets and the builds it is offered. */
const answer = (device: Device, sockets: Socket[] = [], capabilities = CAPABILITIES, youMay: 'own' | 'manage' = 'own') =>
  vi.mocked(api.get).mockImplementation((path: string, query?: unknown) => {
    if (path === '/devices') return Promise.resolve({ items: [device], nextCursor: null }) as never;
    if (path === '/spaces') return Promise.resolve({ items: [spaceWhere(youMay)], nextCursor: null }) as never;
    if (path.endsWith('/sockets'))
      return Promise.resolve({ items: sockets, nextCursor: null, capabilities, lightHold: null } satisfies SocketPage) as never;
    if (path.endsWith('/firmwares')) return Promise.resolve({ items: BUILDS, nextCursor: null, current: [BUILDS[1]] }) as never;
    if (path.endsWith('/changes'))
      return Promise.resolve(
        query ? { direction: 'unknown', since: 'own', from: null, to: CHANGES.from, notes: [CHANGES.notes[0]] } : CHANGES,
      ) as never;
    if (path.endsWith('/live')) return Promise.resolve({ deviceId: device.id, metrics: {}, outputs: {}, setpoints: null, pending: null }) as never;
    return Promise.resolve({ items: [], nextCursor: null }) as never;
  });

/** The device's own page, read through to the place it stands in. */
const drawWith = async (device: Device) => {
  answer(device);
  drawDevicePages(`/devices/${device.id}`);
  await screen.findByRole('heading', { name: 'Controller' });
  await screen.findAllByRole('link', { name: /Tent 1$/ });
};

/** The sheet that pairs a socket, opened from its row on the device's page once the device's table is read. */
const openPairing = async () => {
  await drawWith(controller());
  await waitFor(() => expect(screen.getByRole('button', { name: /^Pair a socket/ })).toHaveTextContent('none paired'));
  fireEvent.click(screen.getByRole('button', { name: /^Pair a socket/ }));

  return screen.findByRole('dialog', { name: 'Pair a socket by IP' });
};

/** The page of one socket, once it offers what its manager may do. */
const drawSocket = async (one: Socket, capabilities = CAPABILITIES) => {
  answer(controller(), [one], capabilities);
  drawDevicePages(`/devices/sim-controller-1/sockets/${rowsOf([one])[0].key}`);
  await screen.findByRole('button', { name: /address, role/i });
};

beforeAll(() => translate());

beforeEach(() => {
  told.length = 0;
  place.leads = true;
  for (const call of [api.patch, api.put, api.delete]) vi.mocked(call).mockReset();
  vi.mocked(api.patch).mockImplementation((_path, body) => Promise.resolve(controller(body as Partial<Device>)) as never);
  vi.mocked(api.put).mockResolvedValue({ publishedAt: DateTime.now().toISO(), deviceOnline: true } as never);
  vi.mocked(api.delete).mockResolvedValue({ publishedAt: DateTime.now().toISO(), deviceOnline: true } as never);
});

describe('the build a device is put on by hand', () => {
  it('switches automatic updates off without moving the device, and only then offers the versions', async () => {
    let now = controller({ firmware: { channel: 'stable', targetId: 'fw-old' } });
    await drawWith(now);
    // The list answers with what was saved, as the server does.
    const drawn = vi.mocked(api.get).getMockImplementation()!;
    vi.mocked(api.get).mockImplementation((path: string, ...rest) =>
      path === '/devices' ? (Promise.resolve({ items: [now], nextCursor: null }) as never) : drawn(path, ...rest),
    );
    vi.mocked(api.patch).mockImplementation((_path, body) => {
      now = { ...now, ...(body as Partial<Device>) } as Device;
      return Promise.resolve(now) as never;
    });
    expect(screen.queryByRole('combobox', { name: 'Firmware version' })).not.toBeInTheDocument();
    // Its (i) breaks with the label's last word: at 320 px the label took two lines and the mark stood apart from both.
    const row = screen.getByRole('switch', { name: 'Update automatically' }).parentElement!;
    expect(within(row).getByText('automatically')).toContainElement(within(row).getByRole('button', { name: /^About/ }));
    fireEvent.click(screen.getByRole('switch', { name: 'Update automatically' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    // The channel alone: the build it is to run is the server's, which the rollout may have moved since this page read it.
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/devices/sim-controller-1', { firmware: { channel: 'manual' } }));
    // The build it runs stands chosen, so the list says where the device stays and nothing is there to install yet.
    const builds = await screen.findByRole('combobox', { name: 'Firmware version' });
    await waitFor(() => expect(builds).toHaveValue(now.state.firmwareId));
    expect(screen.getByRole('button', { name: 'Install …' })).toBeDisabled();
  });

  it('names the build a device runs among the versions even where its list does not carry it', async () => {
    const device = controller();
    await drawWith({ ...device, state: { ...device.state, firmwareId: 'fw-elsewhere1' } });

    const builds = await screen.findByRole('combobox', { name: 'Firmware version' });
    await waitFor(() => expect(builds).toHaveValue('fw-elsewhere1'));
    expect(within(builds).getByRole('option', { selected: true })).toHaveTextContent('fw-elsew · running');
  });

  it('lets a grower pick a version, newest first, says which one runs and where each stands, and asks first', async () => {
    await drawWith(controller());

    const builds = await screen.findByRole('combobox', { name: 'Firmware version' });
    await waitFor(() => expect(within(builds).getAllByRole('option')).toHaveLength(3));
    expect(
      within(builds)
        .getAllByRole('option')
        .map(option => option.textContent),
    ).toEqual([
      'Pick a build …',
      expect.stringMatching(/^e4f5a6b · .* · current Beta$/),
      expect.stringMatching(/^a1b2c3d · .* · running · was stable$/),
    ]);
    // Nothing to install until a build is picked, and none of it is explained beside the list: that is behind its (i).
    expect(screen.getByRole('button', { name: 'Install …' })).toBeDisabled();
    expect(screen.queryByText(/Every version that was ever stable/)).not.toBeInTheDocument();
    fireEvent.change(builds, { target: { value: 'fw-new' } });
    // What the picked build changes: the direction said first, the builds, the note that matters before the rest.
    const changes = await screen.findByRole('region', { name: 'What you get' });
    expect(within(changes).getByRole('heading')).toHaveTextContent(/^Firmware a1b2c3d.* → e4f5a6b/);
    expect(
      within(changes)
        .getAllByRole('listitem')
        .map(item => item.textContent),
    ).toEqual([
      'ImportantHumidity no longer reads 0 % after a restart.To do once: Check the humidity target after updating.',
      'ChangedThe knob menu wraps around at its ends.',
    ]);
    expect(api.get).toHaveBeenCalledWith('/devices/sim-controller-1/firmwares/fw-new/changes', undefined, expect.anything());
    // A build named there opens its own notes over the page.
    fireEvent.click(within(changes).getByRole('button', { name: /^a1b2c3d/ }));
    const own = await screen.findByRole('dialog', { name: 'Firmware changes' });
    expect(await within(own).findByText("This version's own changes")).toBeInTheDocument();
    expect(api.get).toHaveBeenCalledWith('/devices/sim-controller-1/firmwares/fw-old/changes', { since: 'own' }, expect.anything());
    fireEvent.click(within(own).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Install …' }));

    const asked = await screen.findByRole('dialog', { name: 'Firmware for Controller' });
    expect(within(asked).getByText(/installs e4f5a6b and stays on it/)).toBeInTheDocument();
    expect(api.patch).not.toHaveBeenCalled();
    fireEvent.click(within(asked).getByRole('button', { name: 'Install' }));

    await waitFor(() => expect(api.patch).toHaveBeenCalledWith('/devices/sim-controller-1', { firmware: { channel: 'manual', targetId: 'fw-new' } }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(told).toEqual([
      { label: 'Update to e4f5a6b asked for · Controller restarts with it', undo: null, from: expect.stringMatching(/^firmware-/) },
    ]);
  });

  it('lists the versions installed so far only once unfolded, each with what it changed, ten at a time', async () => {
    const install = (id: string, day: string, firmware: object | null) => ({
      id,
      kind: 'system',
      source: 'device',
      deviceId: 'sim-controller-1',
      occurredAt: `2025-09-${day}T10:00:00.000Z`,
      message: { key: 'message-firmware-update-complete-with-ids', params: ['0ld0ld0 -> a1b2c3d'] },
      text: null,
      firmware,
    });
    const pages: Record<string, object> = {
      first: {
        items: [
          install('up-3', '20', { id: 'fw-old', version: 'a1b2c3d-back', previousId: 'fw-new' }),
          install('up-2', '15', { id: 'fw-new', version: 'e4f5a6b-new', previousId: null }),
        ],
        nextCursor: 'more',
      },
      more: { items: [install('up-1', '01', null)], nextCursor: null },
    };
    await drawWith(controller());
    const drawn = vi.mocked(api.get).getMockImplementation()!;
    vi.mocked(api.get).mockImplementation((path: string, query?: unknown, ...rest) =>
      path === '/entries'
        ? (Promise.resolve(pages[(query as { cursor?: string }).cursor ?? 'first']) as never)
        : drawn(path, query as never, ...rest),
    );
    const asked = () => vi.mocked(api.get).mock.calls.filter(([path, query]) => path === '/entries' && (query as { message?: string }).message);
    expect(asked()).toHaveLength(0);

    const fold = screen.getByText('Installed versions').closest('details')!;
    fireEvent.click(within(fold).getByText('Installed versions'));
    await waitFor(() => expect(within(fold).getAllByRole('listitem')).toHaveLength(2));
    expect(asked()[0][1]).toMatchObject({ deviceId: 'sim-controller-1', message: 'message-firmware-update-complete-with-ids', cursor: null });
    const [newest, first] = within(fold).getAllByRole('listitem');
    expect(newest).toHaveTextContent(/Firmware a1b2c3d · What changed$/);
    // Nothing is known of the build before it, so there is nothing to compare with; its own notes are there.
    expect(first).toHaveTextContent(/Firmware e4f5a6b$/);

    fireEvent.click(within(newest).getByRole('button', { name: 'What changed' }));
    const sheet = await screen.findByRole('dialog', { name: 'Firmware changes' });
    expect(api.get).toHaveBeenCalledWith(
      '/devices/sim-controller-1/firmwares/fw-old/changes',
      { since: 'previous', previous: 'fw-new' },
      expect.anything(),
    );
    fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));

    // A line from before lines named their build says the two in its own words.
    fireEvent.click(within(fold).getByRole('button', { name: 'Show earlier versions' }));
    await waitFor(() => expect(within(fold).getAllByRole('listitem')).toHaveLength(3));
    expect(within(fold).getAllByRole('listitem')[2]).toHaveTextContent('0ld0ld0 → a1b2c3d');
    expect(within(fold).queryByRole('button', { name: 'Show earlier versions' })).not.toBeInTheDocument();
  });

  /** Installing is an update like the one beside the build: it waits for a device that is heard. */
  it('holds an install back while the device is offline', async () => {
    await drawWith(controller({ state: { ...controller().state, lastSeenAt: DateTime.now().minus({ minutes: 25 }).toISO()! } }));

    fireEvent.change(await screen.findByRole('combobox', { name: 'Firmware version' }), { target: { value: 'fw-new' } });
    const install = screen.getByRole('button', { name: 'Install …' });
    expect(install).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(install);

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText('Maintenance, restart and update have to wait until the device is back online.')).toBeInTheDocument();
  });

  /** The newest build here is a beta: the stable channel points at none, so nothing is called an update. */
  it('offers no update where no stable build is newer than the one that runs', async () => {
    await drawWith(controller());

    await screen.findByRole('combobox', { name: 'Firmware version' });
    expect(screen.queryByRole('button', { name: 'Update now' })).not.toBeInTheDocument();
  });
});

describe('giving a device up', () => {
  it('asks twice, with two different buttons, before it leaves the account - and its page with it', async () => {
    await drawWith(controller());
    fireEvent.click(screen.getByRole('button', { name: 'Give the device up' }));

    const first = await screen.findByRole('dialog', { name: 'Give Controller up' });
    expect(await within(first).findByText(/^The device takes its grow plan and its alarms with it\.$/)).toBeInTheDocument();
    expect(within(first).getByText(/The place Tent 1 and its diary stay/)).toBeInTheDocument();
    fireEvent.click(within(first).getByRole('button', { name: 'Continue' }));

    const second = await screen.findByRole('dialog', { name: 'Give this device up?' });
    expect(api.delete).not.toHaveBeenCalled();
    // The one danger style of every step that cannot be taken back, at a control's height.
    expect(within(second).getByRole('button', { name: 'Give up' }).className).toMatch(/button.*dangerFilled/);
    fireEvent.click(within(second).getByRole('button', { name: 'Give up' }));

    await waitFor(() => expect(api.delete).toHaveBeenCalledWith('/devices/sim-controller-1/claim'));
    expect(await screen.findByText(/has been given up and can be added by someone else/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));

    // The page of a device that is gone is no page to be left on.
    expect(await screen.findByText('elsewhere')).toBeInTheDocument();
  });

  /** The server lets every camera read through the device go, a stream as much as the one paired at it, and a plan wherever one is stored. */
  it.each([
    [
      'with its plan and both its cameras',
      true,
      ['Terp Cam 1', 'Side'],
      'The device takes its grow plan, its alarms, the camera “Terp Cam 1”, and the camera “Side” with it.',
    ],
    ['with neither', false, [], 'The device takes its alarms with it.'],
  ])('names what goes with a fan %s', async (_with, planned, names, goes) => {
    const fan = controller({ id: 'sim-fan-1', name: 'fan', type: 'fan', classId: 'class-fan' });
    answer(fan);
    const rest = vi.mocked(api.get).getMockImplementation()!;
    const cameras = [
      ...names.map((name, index) => ({ id: `camera-${index}`, name, deviceId: 'sim-fan-1', removedAt: null })),
      { id: 'camera-gone', name: 'Gone', deviceId: 'sim-fan-1', removedAt: '2026-09-01T00:00:00.000Z' },
      { id: 'camera-other', name: 'Other', deviceId: null, removedAt: null },
    ];
    vi.mocked(api.get).mockImplementation((path: string, query?: unknown) => {
      if (path === '/cameras') return Promise.resolve({ items: cameras, nextCursor: null }) as never;
      if (path.endsWith('/plan') && !planned) return Promise.reject(new ApiError({ ...NOT_FOUND, code: 'plan_not_found' })) as never;
      return rest(path, query as never) as never;
    });
    drawDevicePages('/devices/sim-fan-1');
    fireEvent.click(await screen.findByRole('button', { name: 'Give the device up' }));

    const first = await screen.findByRole('dialog', { name: /^Give .* up$/ });
    expect(await within(first).findByText(goes)).toBeInTheDocument();
  });

  it('says that what goes with it could not be read, asks again, and lets the device go all the same', async () => {
    let reads = false;
    answer(controller());
    const rest = vi.mocked(api.get).getMockImplementation()!;
    vi.mocked(api.get).mockImplementation((path: string, query?: unknown) =>
      path.endsWith('/plan') && !reads ? (Promise.reject(new TypeError('Failed to fetch')) as never) : (rest(path, query as never) as never),
    );
    drawDevicePages('/devices/sim-controller-1');
    fireEvent.click(await screen.findByRole('button', { name: 'Give the device up' }));

    const first = await screen.findByRole('dialog', { name: /^Give .* up$/ });
    expect(await within(first).findByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(within(first).getByText(/its grow plan and the cameras connected through it if it has any/)).toBeInTheDocument();
    fireEvent.click(within(first).getByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('button', { name: 'Give up' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    fireEvent.click(await screen.findByRole('button', { name: 'Give the device up' }));
    reads = true;
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/^The device takes its grow plan/)).toBeInTheDocument();
  });

  it('is not offered to somebody who manages a device they do not own', async () => {
    const theirs = controller({ ownerId: 'user-2' });
    answer(theirs, [], CAPABILITIES, 'manage');
    drawDevicePages('/devices/sim-controller-1');

    expect(await screen.findByRole('switch', { name: 'Update automatically' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Give the device up' })).not.toBeInTheDocument();
  });
});

describe('pairing a socket by its address', () => {
  it('is offered on the device´s page, and sends the role, the address and a pump’s timer', async () => {
    const sheet = await openPairing();
    // The roles the controller always had, the humidifier this build announces and the two timed ones; the others wait for a test in a real tent.
    expect(
      within(sheet)
        .getAllByRole('button', { pressed: false })
        .map(button => button.textContent),
    ).toEqual(['Heater', 'Dehumidifier', 'Humidifier', 'CO₂', 'Light', 'Second light', 'Pump', 'Custom timer']);
    fireEvent.click(within(sheet).getByRole('button', { name: 'Pump' }));
    fireEvent.change(within(sheet).getByRole('textbox', { name: 'Address' }), { target: { value: ' 192.168.1.57 ' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Pair' }));

    await waitFor(() =>
      expect(api.put).toHaveBeenCalledWith('/devices/sim-controller-1/sockets/new', {
        role: 'pump',
        address: '192.168.1.57',
        credentials: null,
        timer: { onSeconds: 120, everySeconds: 21600 },
      }),
    );
    // Sent to a device that was listening, the sheet has nothing left to ask.
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('takes the address as it is copied from a browser, and sends it without what a device builds no address from', async () => {
    const sheet = await openPairing();
    fireEvent.click(within(sheet).getByRole('button', { name: 'Heater' }));
    fireEvent.change(within(sheet).getByRole('textbox', { name: 'Address' }), { target: { value: 'http://192.168.1.57/' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Pair' }));

    await waitFor(() =>
      expect(api.put).toHaveBeenCalledWith('/devices/sim-controller-1/sockets/new', expect.objectContaining({ address: '192.168.1.57' })),
    );
  });

  it.each(['my socket', '999.1.1.1'])('says what is wrong with the address %s and sends nothing', async typed => {
    const sheet = await openPairing();
    fireEvent.click(within(sheet).getByRole('button', { name: 'Heater' }));
    fireEvent.change(within(sheet).getByRole('textbox', { name: 'Address' }), { target: { value: typed } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Pair' }));

    expect(within(sheet).getByText(/name or IP address, such as 192\.168\.1\.50/)).toBeInTheDocument();
    expect(api.put).not.toHaveBeenCalled();
  });
});

describe('a socket’s timer, its address and its removal', () => {
  it('says a pump without a timer stays off, and sends the cycle it is given with its address and role', async () => {
    await drawSocket(socket({ role: 'pump' }));

    const change = screen.getByRole('button', { name: /^Timer, address, role/ });
    expect(change).toHaveTextContent('No timer set – without one the socket stays off');
    fireEvent.click(change);
    fireEvent.change(screen.getByRole('textbox', { name: 'How long on' }), { target: { value: '5' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Unit of “How often”' }), { target: { value: 'h' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'How often' }), { target: { value: '4' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() =>
      expect(api.put).toHaveBeenCalledWith('/devices/sim-controller-1/sockets/0', {
        role: 'pump',
        address: '10.0.0.63',
        credentials: null,
        timer: { onSeconds: 300, everySeconds: 14400 },
      }),
    );
  });

  it('refuses a cycle that is on for as long as it repeats, and says so', async () => {
    await drawSocket(socket({ role: 'custom_timer', timer: { onSeconds: 60, everySeconds: 3600 } }));

    expect(screen.getByText('on 1 min every 1 h')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Timer, address, role' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'How long on' }), { target: { value: '60' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    expect(screen.getByText(/has to be on for less than its interval/)).toBeInTheDocument();
    expect(api.put).not.toHaveBeenCalled();
  });

  it('says a build without timers cannot take one', async () => {
    await drawSocket(socket({ role: 'pump' }), { ...CAPABILITIES, socketTimer: false });

    fireEvent.click(screen.getByRole('button', { name: /^Timer, address, role/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    expect(screen.getByText('This firmware has no timer. It comes with a firmware update.')).toBeInTheDocument();
    expect(api.put).not.toHaveBeenCalled();
  });

  it('asks before it removes a socket, and sends the removal by its slot', async () => {
    await drawSocket(socket({ slot: 3 }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove the socket' }));

    const asked = await screen.findByRole('dialog', { name: 'Remove Heater?' });
    expect(within(asked).getByText(/forgets the socket \(10.0.0.63\) and resets it/)).toBeInTheDocument();
    fireEvent.click(within(asked).getByRole('button', { name: 'Remove' }));

    await waitFor(() => expect(api.delete).toHaveBeenCalledWith('/devices/sim-controller-1/sockets/3'));
  });

  it('changes a socket’s address and keeps its credentials unless new ones are typed', async () => {
    await drawSocket(socket({ slot: 2, role: 'heater', address: '10.0.0.63' }));
    fireEvent.click(screen.getByRole('button', { name: 'Address, role, credentials' }));

    const sheet = await screen.findByRole('dialog', { name: 'Change Heater' });
    expect(within(sheet).getByRole('textbox', { name: 'Address' })).toHaveValue('10.0.0.63');
    fireEvent.change(within(sheet).getByRole('textbox', { name: 'Address' }), { target: { value: '10.0.0.64' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Send' }));

    await waitFor(() =>
      expect(api.put).toHaveBeenCalledWith('/devices/sim-controller-1/sockets/2', {
        role: 'heater',
        address: '10.0.0.64',
        credentials: null,
        timer: null,
      }),
    );
  });

  /**
   * A fridge's exhaust socket opened its Change sheet with no role chosen, and
   * offered neither the exhaust nor the humidifier: whoever only wanted a new
   * address had to make the exhaust a heater first.
   */
  it('changes an exhaust socket as an exhaust, where the build announces one', async () => {
    await drawSocket(socket({ slot: 1, role: 'exhaust', address: '10.0.0.70' }), { ...CAPABILITIES, roles: [...CAPABILITIES.roles, 'exhaust'] });
    fireEvent.click(screen.getByRole('button', { name: 'Address, role, credentials' }));

    const sheet = await screen.findByRole('dialog', { name: 'Change Exhaust' });
    expect(within(sheet).getByRole('button', { name: 'Exhaust' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(sheet).getByRole('button', { name: 'Humidifier' })).toBeInTheDocument();
    fireEvent.change(within(sheet).getByRole('textbox', { name: 'Address' }), { target: { value: '10.0.0.71' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Send' }));

    await waitFor(() =>
      expect(api.put).toHaveBeenCalledWith('/devices/sim-controller-1/sockets/1', {
        role: 'exhaust',
        address: '10.0.0.71',
        credentials: null,
        timer: null,
      }),
    );
  });
});

describe('the socket form', () => {
  it('offers the exhaust and the humidifier where the build announces them, and a socket´s own role whatever it is', () => {
    const all: DeviceCapabilities = { ...CAPABILITIES, roles: [...CAPABILITIES.roles, 'exhaust', 'circulation'] };

    expect(rolesFor(all)).toEqual(['heater', 'dehumidifier', 'humidifier', 'exhaust', 'co2', 'light', 'secondary_light', 'pump', 'custom_timer']);
    expect(rolesFor(CAPABILITIES)).not.toContain('exhaust');
    // A circulation fan is not offered for a new socket, and stays what it is when only its address changes.
    expect(rolesFor(all, 'circulation')).toContain('circulation');
    expect(draftFor({ role: 'circulation', address: '10.0.0.5', timer: null }).role).toBe('circulation');
    expect(draftFor({ role: '', address: '10.0.0.5', timer: null }).role).toBeNull();
  });

  it('reads a span in the coarsest whole unit and back, and sends only what makes sense for the role', () => {
    expect(spanOf(21600)).toEqual({ value: '6', unit: 'h' });
    expect(spanOf(90)).toEqual({ value: '90', unit: 's' });
    expect(secondsOfSpan({ value: '1,5', unit: 'min' })).toBe(90);
    expect(secondsOfSpan({ value: '', unit: 'min' })).toBeNull();

    const draft = { ...draftFor(null), role: 'heater' as const, address: '10.0.0.9', username: 'admin', password: '' };
    expect(problemOf(draft, CAPABILITIES)).toBeNull();
    expect(updateOf(draft)).toEqual({ role: 'heater', address: '10.0.0.9', credentials: { username: 'admin', password: '' }, timer: null });
    // A role the build does not announce is not offered, and not sent.
    expect(problemOf({ ...draft, role: 'exhaust' }, CAPABILITIES)).toBe('role');
    expect(problemOf({ ...draft, role: 'pump', every: { value: '25', unit: 'h' } }, CAPABILITIES)).toBe('timer');
  });
});

describe('Erweitert of an AIR fan, opened by its address', () => {
  const fan = (over: Partial<Device> = {}) => controller({ id: 'fan-1', name: 'Exhaust', type: 'fan', classId: 'class-fan', ...over });

  it('waits for its place instead of turning the reader away, while it is not known whether the fan leads it', async () => {
    place.leads = null;
    answer(fan());
    drawDevicePages('/devices/fan-1/advanced');

    expect(await screen.findByRole('heading', { name: 'Advanced' })).toBeInTheDocument();
    // The places are read by now: until then any page waits.
    await waitFor(() => expect(vi.mocked(api.get).mock.calls.some(([path]) => path === '/spaces')).toBe(true));
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(screen.getByRole('heading', { name: 'Advanced' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Exhaust' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Change Leaf against air/ })).not.toBeInTheDocument();
  });

  it('offers the leaf offsets of a fan leading its place', async () => {
    answer(fan());
    drawDevicePages('/devices/fan-1/advanced');

    expect(await screen.findByRole('button', { name: /^Change Leaf against air · day/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Change Leaf against air · night/ })).toBeInTheDocument();
  });

  /** Start works a VPD out of the leaf offsets of whichever device leads the place. */
  it.each(['light', 'plug'] as const)('offers the leaf offsets of a %s leading its place', async type => {
    answer(fan({ type, configuration: type === 'light' ? { day: 21600, night: 64800, limit: 100 } : { workmode: 'heater', day: {}, night: {} } }));
    drawDevicePages('/devices/fan-1/advanced');

    expect(await screen.findByRole('button', { name: /^Change Leaf against air · day/ })).toBeInTheDocument();
  });

  it("sends a reader to the fan's own page where it stands beside the place's climate, for it has nothing there", async () => {
    place.leads = false;
    answer(fan());
    drawDevicePages('/devices/fan-1/advanced');

    expect(await screen.findByRole('heading', { name: 'Exhaust' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Change Leaf against air/ })).not.toBeInTheDocument();
  });
});
