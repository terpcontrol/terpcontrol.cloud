import { cleanup, screen, within } from '@testing-library/react';
import { DateTime } from 'luxon';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Camera, Me, PremiumFree } from '@fg2/shared-types/v1';
import { CameraSettings } from '@/screens/camera/CameraSettings';
import { countdownDays } from '@/screens/me/premium/entitlement';
import { Premium } from '@/screens/me/premium/Premium';
import { Privacy } from '@/screens/me/privacy/Privacy';
import { drawAt, json, NOT_FOUND, reading } from './harness';
import { meWith, spacePage, spaceWhere } from './session';
import { Toast } from './toast';
import { translate } from './translations';

/**
 * Me › Premium, and the marks a camera carries elsewhere.
 *
 * Everything on the screen is read from three answers and inferred from none
 * of them, so what is checked is that the words follow the fields: a camera
 * is called entitled because the server says so and not because its date is
 * ahead, the sentence under it comes from `grant`, the countdown appears only
 * where the server allows a notice and only inside the last sixty days, and
 * every figure about the free tier is the install's own from `/me` - a width
 * where one is configured and the plain truth where none is. An install that
 * gates nothing draws no chip, no date and no offer however the records read.
 * The offer stands on the card of the camera it is for, and the price on it is
 * the install's or nothing.
 */

const NOW = DateTime.fromISO('2026-09-22T12:00:00.000Z');

const session = vi.hoisted(() => ({ demo: false }));

vi.mock('@/api/session', async importOriginal => {
  const { SIGNED_IN, ON_THE_DEMO } = await import('./session');

  return { ...(await importOriginal<object>()), useSession: () => (session.demo ? ON_THE_DEMO : SIGNED_IN) };
});

vi.mock('@/ui/useNow', () => ({ useNow: () => NOW }));

/** The install's own figures where it has set them all, as the hosted install would answer. */
const CONFIGURED: PremiumFree = { stillWidth: 640, stillDays: 90, timelapseDays: 30 };

const me = (premium: Partial<Me['premium']> = {}): Me =>
  meWith({
    handle: 'chrisgrows',
    premium: {
      enforced: true,
      extendUrl: 'https://shop.example.org/premium',
      priceLabel: '€ 29 / year',
      free: { stillWidth: null, stillDays: null, timelapseDays: null },
      ...premium,
    },
  });

const camera = (over: Partial<Camera> & { entitlement: Camera['entitlement'] }): Camera => ({
  id: `camera-${over.name ?? 'x'}`,
  createdAt: NOW.toISO()!,
  ownerId: 'user-1',
  kind: 'terpcam_controller',
  staleWarning: true,
  deviceId: 'device-1',
  spaceId: 'space-1',
  name: 'Terp Cam 1',
  looksAt: null,
  plantIds: [],
  did: 'SIMCAM',
  uid: null,
  ip: null,
  url: null,
  transport: null,
  tunnel: false,
  model: 'terp_cam',
  stillIntervalSeconds: 30,
  orientation: { rotation: 0, flipHorizontal: false, flipVertical: false },
  nightOff: false,
  maintenanceOff: false,
  phaseFilmNights: false,
  logErrors: false,
  removedAt: null,
  state: { firstStillAt: '2026-01-01T12:00:00.000Z', lastStillAt: NOW.toISO()!, lastError: null, firmwareVersion: null },
  ...over,
});

const ahead = (days: number) => NOW.plus({ days }).toISO()!;

const included = camera({
  name: 'Terp Cam 1',
  entitlement: { validUntil: ahead(300), grant: 'included', tier: 'premium', renewalVisible: false },
});

const migrated = camera({
  name: 'Old cam',
  entitlement: { validUntil: ahead(20), grant: 'migration', tier: 'premium', renewalVisible: true },
});

const bought = camera({
  name: 'Tapo C200',
  kind: 'rtsp',
  url: 'rtsp://192.168.1.40/stream1',
  entitlement: { validUntil: ahead(400), grant: 'purchase', tier: 'premium', renewalVisible: false },
});

const rtsp = camera({
  name: 'Side cam',
  kind: 'rtsp',
  url: 'rtsp://192.168.1.41/stream1',
  stillIntervalSeconds: 60,
  orientation: { rotation: 0, flipHorizontal: false, flipVertical: false },
  entitlement: { validUntil: null, grant: null, tier: 'free', renewalVisible: true },
});

const server = { me: me(), cameras: [] as Camera[] };

const fetchStub = vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
  const url = String(input);

  if (url.endsWith('/v1/me')) return json(server.me);
  if (url.endsWith('/v1/cameras')) return json({ items: server.cameras, nextCursor: null });
  if (url.endsWith('/v1/spaces')) return json(spacePage(spaceWhere('own'), spaceWhere('own', { id: 'space-2', name: 'Tent 2' })));
  if (url.endsWith('/v1/devices')) return json({ items: [], nextCursor: null });
  return json(NOT_FOUND, 404);
}) as unknown as typeof fetch;

const draw = () => drawAt(<Premium />, { at: '/me/premium' });

const drawLoaded = async () => {
  draw();
  await screen.findByText('What Premium covers');
};

const card = (name: string) => within(screen.getByText(name).closest('li')!);

/** The free and the Premium cell of every row, in the table's order; a drawn check reads as "✓". */
const tableSays = () =>
  within(screen.getByRole('table'))
    .getAllByRole('row')
    .slice(1)
    .map(row =>
      within(row)
        .getAllByRole('cell')
        .map(cell => (cell.querySelector('svg') ? '✓' : cell.textContent)),
    );

beforeAll(() => translate());

beforeEach(() => {
  vi.stubGlobal('fetch', fetchStub);
  vi.mocked(fetchStub).mockClear();
  session.demo = false;
  server.me = me();
  server.cameras = [];
});

afterEach(() => vi.unstubAllGlobals());

describe('an install that enforces Premium', () => {
  beforeEach(() => {
    server.cameras = [included, migrated, bought, rtsp];
  });

  it('says of every camera what and where it is, whether it is entitled and until when', async () => {
    await drawLoaded();

    expect(card('Terp Cam 1').getByText('until 19 Jul 2027')).toBeInTheDocument();
    expect(card('Terp Cam 1').getByText('Premium')).toBeInTheDocument();
    expect(card('Terp Cam 1').getByText(reading('Terp Cam · Tent 1'))).toBeInTheDocument();
    expect(card('Terp Cam 1').getByRole('link', { name: 'Terp Cam 1' })).toHaveAttribute('href', '/cameras/camera-Terp Cam 1');

    expect(card('Tapo C200').getByText(reading('RTSP · Tent 1'))).toBeInTheDocument();
    expect(card('Tapo C200').getByText('until 27 Oct 2027')).toBeInTheDocument();

    expect(card('Side cam').getByText('needs Premium')).toBeInTheDocument();
    expect(card('Side cam').queryByText(/^until /)).toBeNull();
  });

  it('tells two cameras with one name apart by the tent each stands in', async () => {
    server.cameras = [
      camera({ name: 'Canopy cam', id: 'camera-a', spaceId: 'space-1', entitlement: included.entitlement }),
      camera({ name: 'Canopy cam', id: 'camera-b', spaceId: 'space-2', kind: 'rtsp', entitlement: rtsp.entitlement }),
    ];
    await drawLoaded();

    const cards = screen.getAllByText('Canopy cam').map(name => within(name.closest('li')!));
    expect(cards).toHaveLength(2);
    expect(cards[0].getByText(reading('Terp Cam · Tent 1'))).toBeInTheDocument();
    expect(cards[1].getByText(reading('RTSP · Tent 2'))).toBeInTheDocument();
    expect(cards[0].getByRole('link', { name: 'Canopy cam' })).toHaveAttribute('href', '/cameras/camera-a');
    expect(cards[1].getByRole('link', { name: 'Canopy cam' })).toHaveAttribute('href', '/cameras/camera-b');
  });

  it('calls the only Terp Cam nobody named by its kind once, and two of them by what is printed on each', async () => {
    const unnamed = (tag: string) => camera({ name: `Terp Cam · ${tag}`, id: `camera-${tag}`, entitlement: included.entitlement });
    server.cameras = [unnamed('D878'), bought];
    const one = draw();

    expect(within((await screen.findByRole('link', { name: 'Terp Cam' })).closest('li')!).getByText(reading('Tent 1'))).toBeInTheDocument();
    one.unmount();

    server.cameras = [unnamed('D878'), unnamed('B071')];
    await drawLoaded();
    expect(screen.getAllByRole('link', { name: /^Terp Cam/ }).map(link => link.textContent)).toEqual(['Terp Cam · D878', 'Terp Cam · B071']);
  });

  it('reads the sentence under a camera from its grant rather than from its dates', async () => {
    await drawLoaded();

    expect(card('Terp Cam 1').getByText('included with the Terp Cam · 12 months · renews only if you say so')).toBeInTheDocument();
    expect(card('Old cam').getByText('carried over at the migration · 12 months from that day · renews only if you say so')).toBeInTheDocument();
    expect(card('Tapo C200').getByText('bought for this camera · renews only if you say so')).toBeInTheDocument();
  });

  it('tells a camera without Premium the truth where the install has set no figure: stills whole, films SD', async () => {
    await drawLoaded();

    expect(
      card('Side cam').getByText(
        'An RTSP camera comes without Premium of its own: this one shows stills every 60 s; its stills are served whole and kept just as long, but its films stay SD with a watermark until Premium covers it.',
      ),
    ).toBeInTheDocument();
  });

  it("tells a camera without Premium the install's own figures where it has set them", async () => {
    server.me = me({ free: CONFIGURED });
    server.cameras = [
      rtsp,
      camera({ name: 'Odd cam', entitlement: { validUntil: ahead(-200), grant: 'included', tier: 'free', renewalVisible: true } }),
    ];
    await drawLoaded();

    expect(
      card('Side cam').getByText(
        'An RTSP camera comes without Premium of its own: this one shows stills every 60 s; its stills are served 640 px wide and kept 90 days, and its films stay SD with a watermark until Premium covers it.',
      ),
    ).toBeInTheDocument();
    expect(
      card('Odd cam').getByText(
        'Its Premium ran out on 6 Mar 2026: its stills are served 640 px wide and kept 90 days, and its films stay SD with a watermark until it is extended.',
      ),
    ).toBeInTheDocument();
  });

  it('names only the width where the install has set a width and no window', async () => {
    server.me = me({ free: { stillWidth: 640, stillDays: null, timelapseDays: null } });
    server.cameras = [rtsp];
    await drawLoaded();

    expect(
      card('Side cam').getByText(/its stills are served 640 px wide and its films stay SD with a watermark until Premium covers it\.$/),
    ).toBeInTheDocument();
  });

  it('names only the window where the install has set a window and no width', async () => {
    server.me = me({ free: { stillWidth: null, stillDays: 7, timelapseDays: null } });
    server.cameras = [rtsp];
    await drawLoaded();

    expect(
      card('Side cam').getByText(/its stills are kept 7 days and its films stay SD with a watermark until Premium covers it\.$/),
    ).toBeInTheDocument();
  });

  it('counts down only inside the last sixty days, and only where the server allows a notice', async () => {
    await drawLoaded();

    expect(card('Old cam').getByRole('status')).toHaveTextContent('ends in 20 days');
    expect(card('Terp Cam 1').queryByRole('status')).toBeNull();
    expect(card('Tapo C200').queryByRole('status')).toBeNull();
  });

  it('draws no countdown for a camera whose renewal is not visible, however close its date', async () => {
    server.cameras = [
      camera({ name: 'Quiet cam', entitlement: { validUntil: ahead(20), grant: 'included', tier: 'premium', renewalVisible: false } }),
    ];
    await drawLoaded();

    expect(card('Quiet cam').queryByRole('status')).toBeNull();
    expect(card('Quiet cam').getByText('until 12 Oct 2026')).toBeInTheDocument();
  });

  it('never calls a camera entitled because its date is ahead', async () => {
    server.cameras = [camera({ name: 'Odd cam', entitlement: { validUntil: ahead(200), grant: 'included', tier: 'free', renewalVisible: true } })];
    await drawLoaded();

    expect(card('Odd cam').getByText('needs Premium')).toBeInTheDocument();
    expect(card('Odd cam').queryByText('Premium')).toBeNull();
    expect(card('Odd cam').getByText(/Its Premium ran out on 10 Apr 2027/)).toBeInTheDocument();
  });

  it('puts the offer on the card of the camera it is for, with the price, and leaves the app through it', async () => {
    await drawLoaded();

    // Inside its last sixty days: something to extend.
    const extend = card('Old cam').getByRole('link', { name: /Extend Premium/ });
    expect(extend).toHaveAttribute('href', 'https://shop.example.org/premium');
    expect(extend).toHaveAttribute('target', '_blank');
    expect(extend).toHaveTextContent('Extend Premium · € 29 / year');

    // Never had a year: nothing to extend, so it is offered Premium.
    expect(card('Side cam').getByRole('link', { name: /Get Premium/ })).toHaveTextContent('Get Premium · € 29 / year');

    // Not due: no offer on these, and none anywhere else on the page.
    expect(card('Terp Cam 1').queryByRole('link', { name: /Premium/ })).toBeNull();
    expect(card('Tapo C200').queryByRole('link', { name: /Premium/ })).toBeNull();
    expect(screen.getAllByRole('link', { name: /Extend Premium|Get Premium/ })).toHaveLength(2);
  });

  it('offers nothing while no camera is due', async () => {
    server.cameras = [included, bought];
    await drawLoaded();

    expect(screen.queryByRole('link', { name: /Extend Premium|Get Premium/ })).toBeNull();
    expect(screen.queryByText(/€ 29/)).toBeNull();
  });

  it("lists the account's own cameras alone: a host's camera is not a guest's to extend", async () => {
    server.cameras = [included, { ...migrated, name: 'Host cam', ownerId: 'user-9' }];
    await drawLoaded();

    expect(screen.getByText('Terp Cam 1')).toBeInTheDocument();
    expect(screen.queryByText('Host cam')).toBeNull();

    cleanup();
    server.cameras = [{ ...migrated, name: 'Host cam', ownerId: 'user-9' }];
    await drawLoaded();

    expect(screen.getByText('No camera of your own yet.')).toBeInTheDocument();
    expect(screen.queryByText('Host cam')).toBeNull();
  });

  it('draws no price the install has not given, even once a camera is due', async () => {
    server.me = me({ priceLabel: null });
    await drawLoaded();

    expect(card('Old cam').getByRole('link', { name: /Extend Premium/ })).toHaveTextContent(/^Extend Premium$/);
  });

  it('has no offer while the account it was read with names nowhere to extend', async () => {
    server.me = me({ extendUrl: null });
    server.cameras = [migrated, rtsp];
    await drawLoaded();

    expect(screen.queryByRole('link', { name: /Extend Premium|Get Premium/ })).toBeNull();
  });
});

describe('an install that gates nothing', () => {
  beforeEach(() => {
    server.me = me({ enforced: false, extendUrl: null, priceLabel: null });
    server.cameras = [included, migrated, rtspOnUngated()];
  });

  it('says so once, and draws no chip, no date, no countdown and no offer however the records read', async () => {
    await drawLoaded();

    expect(screen.getByText(/Nothing is locked on this installation/)).toBeInTheDocument();
    expect(screen.queryByText(/until /)).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('link', { name: /Extend Premium|Get Premium/ })).toBeNull();
    expect(screen.queryByText(/needs Premium/)).toBeNull();
    expect(screen.getAllByText('everything included on this installation')).toHaveLength(3);

    // The word is the page's title and the table's column, and is on no card:
    // a tier is not a fact about a camera where nothing is gated.
    for (const name of ['Terp Cam 1', 'Old cam', 'Side cam']) expect(card(name).queryByText('Premium')).toBeNull();
    expect(screen.getAllByText('Premium')).toHaveLength(2);
  });

  it('still names the tent beside each camera', async () => {
    await drawLoaded();

    expect(card('Old cam').getByText(reading('Terp Cam · Tent 1'))).toBeInTheDocument();
  });
});

describe('what Premium covers', () => {
  const FIXED = [
    ['✓', '✓'],
    ['–', '✓'],
    ['watermark', '✓'],
    ['✓', '✓'],
  ];

  it('draws the table row for row as the board does, about cameras only', async () => {
    await drawLoaded();

    expect(screen.getByText('cameras only')).toBeInTheDocument();
    const table = within(screen.getByRole('table'));
    expect(table.getByRole('columnheader', { name: 'Free' })).toBeInTheDocument();
    expect(table.getByRole('columnheader', { name: 'Premium' })).toBeInTheDocument();

    expect(
      table
        .getAllByRole('row')
        .slice(1)
        .map(row => within(row).getByRole('rowheader').textContent),
    ).toEqual([
      'Current picture and today’s timelapse',
      'Full-resolution stills',
      'Stills kept',
      'Timelapse over the whole grow, HD',
      'Reel export with overlays',
      'Control, Timeline, diary, alarms, sharing',
    ]);
  });

  it('prints the figures the install has set where it has set them', async () => {
    server.me = me({ free: CONFIGURED });
    await drawLoaded();

    expect(tableSays()).toEqual([FIXED[0], ['640 px', 'whole'], ['90 days', 'whole grow'], ...FIXED.slice(1)]);
  });

  it('says on an enforcing install with no figures set that free stills are whole and kept the whole grow', async () => {
    await drawLoaded();

    expect(tableSays()).toEqual([FIXED[0], ['whole', 'whole'], ['whole grow', 'whole grow'], ...FIXED.slice(1)]);
  });

  it('says the same on an install that gates nothing, which is what its null figures mean', async () => {
    server.me = me({ enforced: false, extendUrl: null, priceLabel: null });
    await drawLoaded();

    expect(tableSays()).toEqual([FIXED[0], ['whole', 'whole'], ['whole grow', 'whole grow'], ...FIXED.slice(1)]);
  });

  it('keeps the rule behind the help button at the table: per camera, the offer on the card, nothing automatic', async () => {
    await drawLoaded();

    expect(screen.getByRole('button', { name: 'About Premium' })).toHaveAccessibleDescription(
      /belongs to one camera, not to the account, and never renews by itself: the offer is under Me › Premium on the camera’s card/,
    );
    expect(screen.queryByText(/Per camera, not per account/)).toBeNull();
  });

  it("is told, as the demo, that there is no account to look at, asks for nothing, and says the figures are the install's", async () => {
    session.demo = true;
    draw();

    expect(await screen.findByText('The demo has no account of its own, so there is no Premium to look at.')).toBeInTheDocument();
    expect(tableSays()).toEqual([FIXED[0], ['per installation', 'whole'], ['per installation', 'whole grow'], ...FIXED.slice(1)]);
    expect(vi.mocked(fetchStub).mock.calls).toHaveLength(0);
  });
});

describe('the two screens that describe the free tier', () => {
  // The privacy page answers its writes through the toast, so it is drawn with one.
  const drawPrivacy = () =>
    drawAt(
      <Toast>
        <Privacy />
      </Toast>,
      { at: '/me/privacy' },
    );

  it('agree that nothing of a free camera is deleted where the install names no window', async () => {
    server.me = me({ enforced: false, extendUrl: null, priceLabel: null });
    await drawLoaded();
    expect(tableSays()[2]).toEqual(['whole grow', 'whole grow']);

    drawPrivacy();
    expect(await screen.findByText('Premium: the whole grow · free: kept just as long on this installation')).toBeInTheDocument();
  });

  it('agree on the days where the install names them', async () => {
    server.me = me({ free: CONFIGURED });
    await drawLoaded();
    expect(tableSays()[2]).toEqual(['90 days', 'whole grow']);

    drawPrivacy();
    expect(await screen.findByText('Premium: the whole grow · free: 90 days')).toBeInTheDocument();
  });
});

describe('when the renewal is due', () => {
  it('counts whole days down to today and stops once the year is over', () => {
    expect(countdownDays({ entitlement: { validUntil: ahead(60), grant: 'included', tier: 'premium', renewalVisible: true } }, NOW)).toBe(60);
    expect(
      countdownDays({ entitlement: { validUntil: NOW.plus({ hours: 5 }).toISO()!, grant: 'included', tier: 'premium', renewalVisible: true } }, NOW),
    ).toBe(0);
    expect(countdownDays({ entitlement: { validUntil: ahead(-1), grant: 'included', tier: 'free', renewalVisible: true } }, NOW)).toBeNull();
  });
});

describe('the camera page', () => {
  // The camera page works out what this reader may do with this camera and
  // hands it down as two answers: its settings are `manage` where it stands,
  // and taking it off the account is `own`.
  const drawSettings = (one: Camera) => drawAt(<CameraSettings camera={one} mayManage={false} mayOwn={false} tell={() => {}} onClose={() => {}} />);

  it('lets a camera without Premium say what it misses on this install, with the door to what Premium covers', async () => {
    drawSettings(rtsp);

    expect(
      await screen.findByText('Without Premium, its stills are served whole and kept just as long, but its films stay SD with a watermark.'),
    ).toBeInTheDocument();
    expect(screen.getByText('no Premium')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /What Premium covers/ })).toHaveAttribute('href', '/me/premium');
  });

  it('names the width a free camera´s stills are served at only where the install sets one', async () => {
    server.me = me({ free: { stillWidth: 640, stillDays: null, timelapseDays: null } });
    drawSettings(rtsp);

    expect(await screen.findByText('Without Premium, its stills are served 640 px wide and its films stay SD with a watermark.')).toBeInTheDocument();
  });

  it('says the year ran out rather than reading a past date as a promise', async () => {
    drawSettings(camera({ name: 'Terp Cam 1', entitlement: { validUntil: ahead(-3), grant: 'included', tier: 'free', renewalVisible: true } }));

    expect(await screen.findByText('ran out 19 Sep 2026')).toBeInTheDocument();
  });

  it('counts the year down where a notice is allowed and it is inside the last sixty days', async () => {
    drawSettings(migrated);

    expect(await screen.findByRole('status')).toHaveTextContent('ends in 20 days');
    expect(screen.getByText('carried over until 12 Oct 2026')).toBeInTheDocument();
  });

  it('says on an install that gates nothing that everything is included, whatever the date on the record', async () => {
    server.me = me({ enforced: false, extendUrl: null, priceLabel: null });
    drawSettings(migrated);

    expect(await screen.findByText('everything included')).toBeInTheDocument();
    expect(screen.queryByRole('status')).toBeNull();
  });
});

/** An RTSP camera as an install that gates nothing answers it: no year of its own, and yet `premium`. */
function rtspOnUngated(): Camera {
  return camera({
    name: 'Side cam',
    kind: 'rtsp',
    url: 'rtsp://192.168.1.41/stream1',
    entitlement: { validUntil: null, grant: null, tier: 'premium', renewalVisible: false },
  });
}
