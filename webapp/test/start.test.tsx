import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import i18next from 'i18next';
import { DateTime } from 'luxon';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Route, Routes } from 'react-router';
import type { Device, SpaceOverview, SpaceTimeline } from '@fg2/shared-types/v1';
import { session } from '@/api/session';
import { DayCurve } from '@/screens/start/DayCurve';
import { failedLampOf, statusOf, statusText } from '@/screens/start/place';
import { readingsOf } from '@/screens/start/readings';
import { Start, StartOfPlace } from '@/screens/start/Start';
import { drawAt, reading } from './harness';
import {
  ago,
  cardOf,
  entry,
  fetchStub,
  fridge,
  growOf,
  hhmm,
  homeOf,
  meOf,
  overviewOf,
  reboot,
  resetServer,
  server,
  setpoints,
  values,
  writes,
} from './place-wire';
import { spaceWhere, THE_HOST, YOU } from './session';
import { translate } from './translations';

/** Who reads Start: the grower, whoever runs the install, or the demo. */
const who = vi.hoisted(() => ({ demo: false, admin: false }));

vi.mock('@/api/session', async importOriginal => {
  const { SIGNED_IN, ON_THE_DEMO } = await import('./session');

  return {
    ...(await importOriginal<object>()),
    mediaUrl: (id: string) => `/media/${id}`,
    useSession: () => (who.demo ? ON_THE_DEMO : who.admin ? { ...SIGNED_IN, user: { ...SIGNED_IN.user, isAdmin: true } } : SIGNED_IN),
  };
});

/** The entry sheet and the tick, which Start only asks for: what it asks is what these tests are about. */
const log = vi.hoisted(() => ({ openSheet: vi.fn(), openDetails: vi.fn(), log: vi.fn(), complete: vi.fn(), tell: vi.fn() }));

vi.mock('@/log/log-context', async importOriginal => ({ ...(await importOriginal<object>()), useLog: () => log }));

/**
 * Start, drawn from what the server answers, in the shapes an account has:
 * one place with a camera and a grow, one that only regulates, a diary kept
 * by hand, several places, somebody else's, the demo, nothing yet - and the
 * states a place and the app go through. A window without `matchMedia` counts
 * as wide, so these draw the desktop's arrangement.
 */

const camera = (minutes = 5): SpaceOverview['cameras'][number] => ({
  cameraId: 'cam-1',
  name: 'Terp Cam · B07171',
  lastStillAt: ago(minutes),
  stills: [{ mediaId: 'still-1', capturedAt: ago(minutes) }],
  litStill: null,
});

/** A task waiting on the task list, which is what "Today" is drawn from, and a grow as the grows' list says where it stands. */
const due = (id: string, kind: string, label: string, subject: { type: 'grow' | 'space'; id: string }, minutes = 30) => ({
  id,
  source: 'reminder',
  kind,
  label,
  dueAt: ago(minutes),
  subject,
  assigneeId: null as string | null,
});

const standing = (spaceId: string | null, over: Record<string, unknown> = {}) => ({
  id: 'grow-1',
  ownerId: THE_HOST,
  name: 'Spring run',
  placements: [{ spaceId, endedAt: null }],
  ...over,
});

const onePlace = (overview: SpaceOverview, diary = false) => {
  server.me = meOf(diary);
  server.home = homeOf([cardOf({ grow: overview.grows[0] ?? null })], diary);
  server.overviews.set('space-1', overview);
  server.grows = overview.grows.map(grow => standing('space-1', { id: grow.growId, name: grow.name }));
};

const draw = (at = '/') =>
  drawAt(
    <Routes>
      <Route path="/" element={<Start />} />
      <Route path="/spaces/:spaceId" element={<StartOfPlace />} />
      <Route path="*" element={<p>elsewhere</p>} />
    </Routes>,
    { at },
  );

/** A reading's tile, found by the one link it is: its name. */
const tileOf = async (name: string | RegExp) => (await screen.findByRole('link', { name })).closest('article')!;

beforeAll(() => translate(['en', 'de']));

beforeEach(() => {
  // Midday in Europe/Berlin, so that no reading, stamp or light window of a fixture straddles a day.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-12T11:00:00.000Z'));
  vi.stubGlobal('fetch', fetchStub);
  localStorage.clear();
  resetServer();
  who.demo = false;
  who.admin = false;
  // Leaving a session and opening the demo are the store's; Start only asks for them.
  vi.spyOn(session, 'logOut').mockResolvedValue(undefined);
  vi.spyOn(session, 'openDemo').mockResolvedValue(undefined as never);
  Object.values(log).forEach(spy => spy.mockClear());
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/**
 * A place lives and falls silent with the device that holds its climate. With its regulation switched off a controller
 * holds no targets and the read has no climate of it, so the place's values were a socket's that still reported:
 * Start said "online · 10 s ago" under a controller Steuerung called offline since 08:50.
 */
describe('Start of a place whose controller fell silent beside a socket that reports', () => {
  const silentFor = 25;
  const controller = (running: boolean) =>
    fridge({
      type: 'controller',
      name: 'Tent controller',
      state: { lastSeenAt: ago(silentFor), hardware: {}, maintenanceUntil: null },
      control: { running },
    } as never);
  const socket = fridge({
    id: 'plug-1',
    type: 'plug',
    name: 'Socket',
    configuration: null,
    state: { lastSeenAt: ago(0.2), hardware: {}, maintenanceUntil: null },
  } as never);

  const place = (running: boolean) => {
    server.devices = [controller(running), socket];
    onePlace(
      overviewOf({
        deviceIds: ['device-1', 'plug-1'],
        // The socket's temperature is the one live value; regulation on, the controller's own are its climate's.
        values: [{ metric: 'temperature', value: 24, measuredAt: ago(0.2), state: 'live' }],
        climates: running
          ? [{ deviceId: 'device-1', values: values(silentFor), setpoints, targets: overviewOf().targets, verdict: overviewOf().verdict }]
          : [],
        cameras: [camera(silentFor + 12)],
        grows: [growOf()],
      }),
      true,
    );
  };

  it.each([
    ['off', false],
    ['on', true],
  ])('says it offline since the controller was last heard, regulation %s', async (_said, running) => {
    place(running);
    draw();

    await waitFor(() => expect(document.querySelector('[data-liveness]')).toHaveAttribute('data-liveness', 'offline'));
    expect(document.querySelector('[data-liveness]')).toHaveTextContent(`offline · for ${silentFor} min`);
    // With two devices here, the box names the silent one.
    expect(screen.getByText(`Tent controller has been offline since ${hhmm(ago(silentFor))}.`)).toBeInTheDocument();
    // What it last said is said in the past; nothing says in the present that the place holds no targets.
    expect(screen.queryByText(/Control off: the device holds no targets/)).not.toBeInTheDocument();
    if (!running) expect(screen.getByText(/Control was off when it last reported/)).toBeInTheDocument();
    // The camera's picture steps back and its row says it is the last there is.
    const picture = screen.getByRole('img', { name: 'Fridge 1: the newest picture' }).closest('a')!;
    expect(picture).toHaveAttribute('data-age', 'offline');
    expect(picture).toHaveTextContent(/last picture from/);
  });
});

/**
 * A controller never heard leaves its place waiting, whatever else of it reports (Chris): a socket that reported made
 * the server's first climate, and Start read "online · 21 s ago" with the socket's figures as the place's, its
 * settings and its maintenance, while the controller stood nowhere.
 */
describe('Start of a place whose controller was never heard beside a socket that reports', () => {
  it('waits for the controller by name and shows none of the socket´s figures as the place´s', async () => {
    const never = fridge({
      type: 'controller',
      name: 'Tent controller',
      configuration: null,
      state: { lastSeenAt: null, hardware: {}, maintenanceUntil: null },
    } as never);
    const socket = fridge({
      id: 'plug-1',
      type: 'plug',
      name: 'Socket',
      configuration: { workmode: 'heater' },
      state: { lastSeenAt: ago(0.2), hardware: {}, maintenanceUntil: null },
    } as never);
    const live = [
      { metric: 'temperature' as const, value: 24.5, measuredAt: ago(0.2), state: 'live' as const },
      { metric: 'co2' as const, value: 933, measuredAt: ago(0.2), state: 'live' as const },
    ];
    server.devices = [socket, never];
    onePlace(
      overviewOf({
        deviceIds: ['plug-1', 'device-1'],
        values: live,
        climates: [{ deviceId: 'plug-1', values: live, setpoints, targets: overviewOf().targets, verdict: overviewOf().verdict }],
      }),
    );
    draw('/spaces/space-1');

    await waitFor(() => expect(document.querySelector('[data-liveness]')).toHaveAttribute('data-liveness', 'waiting'));
    expect(document.querySelector('[data-liveness]')).toHaveTextContent('waiting for first values · Tent controller');
    expect(screen.queryByText('24.5 °C')).not.toBeInTheDocument();
    expect(screen.queryByText(/Readings arriving/)).not.toBeInTheDocument();
    // Nor under the head: the socket's CO₂ unnamed, and at a desktop its day as the place's last 24 hours.
    await waitFor(() => expect(server.calls).toContain('GET /devices/device-1/live'));
    expect(screen.queryByText(/CO₂/)).not.toBeInTheDocument();
    expect(screen.queryByText('Last 24 h')).not.toBeInTheDocument();
  });

  /** A stage picked at the claim waits for the controller's settings: "Wartet auf die Einstellungen des Geräts." left it out. */
  it('says the climate the controller is put on once its settings arrive', async () => {
    server.devices = [
      fridge({
        type: 'controller',
        name: 'Tent controller',
        configuration: null,
        state: { lastSeenAt: null, hardware: {}, maintenanceUntil: null, awaitedClimate: { stage: 'vegetative', preset: null } },
      } as never),
    ];
    onePlace(overviewOf({ values: [], setpoints: [], targets: null as never }));
    draw('/spaces/space-1');

    expect(await screen.findByText('Tent controller has not been heard from yet. Veg is set as soon as it sends its settings.')).toBeInTheDocument();
  });

  /** Steuerung has nothing to set there yet, while the card said "Works now too" and offered "Change". */
  it.each([
    ['controller', 0.2, 'en', /has not sent its settings yet, so there is nothing to write a climate into/],
    ['controller', 42, 'de', /hat seine Einstellungen noch nicht geschickt\. Bis sie da sind, lässt sich hier kein Klima setzen/],
    ['controller', null, 'en', /has not been heard from yet\. .* a climate can be set here/],
    ['fridge', 0.2, 'de', /hat seine Einstellungen noch nicht geschickt\. Bis sie da sind/],
    ['fridge', 42, 'en', /has not sent its settings yet, so there is nothing to write a climate into/],
    ['plug', 0.2, 'en', /has not sent its settings yet, so there is nothing to change here/],
    ['plug', 42, 'de', /hat seine Einstellungen noch nicht geschickt, darum lässt sich hier noch nichts ändern/],
  ] as const)('says of a %s without settings, last heard %s min ago, that nothing can be set yet (%s)', async (type, heard, language, said) => {
    await i18next.changeLanguage(language);
    try {
      server.devices = [
        fridge({
          type,
          name: 'Tent device',
          configuration: null,
          control: null,
          state: { lastSeenAt: heard === null ? null : ago(heard), hardware: {}, maintenanceUntil: null },
        } as never),
      ];
      onePlace(overviewOf({ values: heard === null ? [] : values(heard), setpoints: [], targets: null as never }));
      draw('/spaces/space-1');

      const card = (await screen.findByText(said)).closest('section')!;
      expect(card).not.toHaveTextContent(/Works now too|Geht auch jetzt|No targets yet|Noch keine Zielwerte/);
      expect(within(card).queryByRole('link')).not.toBeInTheDocument();
    } finally {
      await i18next.changeLanguage('en');
    }
  });
});

/**
 * Changed on Steuerung while the device was silent, the page named the new target as the one it goes on holding: the
 * tile and the table read 25 °C of a tent still kept at 24.
 */
describe('Start of a silent device that has not been handed what was stored', () => {
  const pendingOf = (settings: { field: string; held: unknown }[]) => ({
    since: ago(42),
    settings: settings.map(one => ({ ...one, savedAt: ago(20) })),
  });
  const quiet = { lastSeenAt: ago(42), hardware: { co2: 'on' }, maintenanceUntil: null };
  const card = async (name: string) => (await screen.findByRole('heading', { name })).closest('section')!;

  const silent = (device: Partial<Record<keyof Device, unknown>>, settings: { field: string; held: unknown }[] | null, over = {}) => {
    server.devices = [fridge({ state: quiet, ...device } as never)];
    server.live = { ...server.live, ...(settings ? { pending: pendingOf(settings) } : {}) } as never;
    onePlace(overviewOf({ values: values(42), ...over }));
    draw('/spaces/space-1');
  };

  it.each(['controller', 'fridge'] as const)('shows the target a %s still holds, and says the stored one as Steuerung does', async type => {
    silent({ type, name: 'Tent device' }, [{ field: 'day.temperature', held: 24 }]);

    const targets = await card('Targets');
    await waitFor(() =>
      expect(targets).toHaveTextContent(
        new RegExp(`Day temperature: 25\\.0\\s°C saved at ${hhmm(ago(20))}\\. The device still holds 24\\.0\\s°C until it is back online\\.`),
      ),
    );
    const day = within(targets).getByRole('row', { name: /^Day/ });
    expect(day).toHaveTextContent(/24/);
    expect(day).not.toHaveTextContent(/25/);
    expect(targets).not.toHaveTextContent('Works now too');
    const tile = await tileOf('Temperature');
    expect(tile).toHaveTextContent(/24/);
    expect(tile).not.toHaveTextContent(/25\s?°C/);
  });

  it('says it in German as well', async () => {
    await i18next.changeLanguage('de');
    try {
      silent({}, [{ field: 'day.temperature', held: 24 }]);
      const targets = await card('Zielwerte');
      await waitFor(() =>
        expect(targets).toHaveTextContent(/25,0\s°C gespeichert um .*\. Am Gerät gelten noch 24,0\s°C, bis es wieder online ist\./),
      );
      expect(within(targets).getByRole('row', { name: /^Tag/ })).not.toHaveTextContent(/25/);
    } finally {
      await i18next.changeLanguage('en');
    }
  });

  it('shows the day and the night a tent still holds while drying is stored for it', async () => {
    silent(
      {
        control: { running: true, drying: true, mode: 'standard', energySaving: false },
        configuration: {
          ...fridge().configuration,
          workmode: 'dry',
          day: { temperature: 18, humidity: 58 },
          night: { temperature: 18, humidity: 58 },
        },
      },
      [
        { field: 'workmode', held: 'small' },
        { field: 'day.temperature', held: 25 },
        { field: 'day.humidity', held: 60 },
        { field: 'night.temperature', held: 21 },
        { field: 'night.humidity', held: 55 },
      ],
      { setpoints: [{ metric: 'temperature', value: 18, band: 1 }], targets: { day: [], night: [{ metric: 'temperature', value: 18, band: 1 }] } },
    );

    const targets = await card('Targets');
    await waitFor(() => expect(within(targets).getByRole('row', { name: /^Day/ })).toHaveTextContent(/25.*60/));
    expect(within(targets).getByRole('row', { name: /^Night/ })).toHaveTextContent(/21.*55/);
    expect(targets).toHaveTextContent(/saved .*, not with the device yet/);
    expect(await tileOf('Temperature')).toHaveTextContent(/Day target by the schedule 25\s°C/);
  });

  it('keeps the targets of a tent whose switch-off is stored, which still holds them', async () => {
    silent({ control: { running: false, drying: false, mode: 'standard', energySaving: false } }, [{ field: 'workmode', held: 'small' }], {
      setpoints: [],
      targets: null,
    });

    const targets = await card('Targets');
    await waitFor(() => expect(targets).toHaveTextContent('Control off saved, not with the device yet'));
    expect(within(targets).getByRole('row', { name: /^Day/ })).toHaveTextContent(/25/);
  });

  it('shows the mode and the points a socket still switches by', async () => {
    silent(
      { type: 'plug', name: 'Heater socket', control: null, configuration: { workmode: 'heater', heater: { day: { on: 20, off: 23 } } } },
      [{ field: 'heater.day.off', held: 22 }],
      { setpoints: [], targets: null },
    );

    const settings = await card('Settings');
    await waitFor(() => expect(settings).toHaveTextContent(/23(\.0)?\s°C saved at .*\. The device still holds 22(\.0)?\s°C/));
    // Its own line names the point that holds; the stored one stands in the note alone.
    expect(settings).toHaveTextContent(/on below 20\s°C · off above 22\s°COff above: 23/);
  });

  it('shows what is stored of one that was handed everything, silent or not', async () => {
    silent({}, null);
    const targets = await card('Targets');
    expect(within(targets).getByRole('row', { name: /^Day/ })).toHaveTextContent(/25/);
    expect(targets).toHaveTextContent('Works now too');
    expect(targets).not.toHaveTextContent('still holds');
  });
});

/** The grow of the place as its own read answers it, fed by a scheme of twelve weeks and with no phase to shift it. */
const fedGrow = {
  id: 'grow-1',
  type: 'photoperiod',
  startedAt: '2026-01-01T09:00:00.000Z',
  phases: [],
  scheme: { flipWeek: 4, grid: Array.from({ length: 12 }, (_, week) => ({ week: week + 1, amounts: [] })) },
  summary: { zone: 'UTC', groups: [] },
};

describe('Start of one place with a camera and a grow', () => {
  beforeEach(() => onePlace(overviewOf({ cameras: [camera()], grows: [growOf()] }), true));

  /** Master's cockpit on the new page (Chris, 2026-11-26): the tiles first, then the camera's picture with the grow under it. */
  it('reads the tiles first, then the camera´s picture with the grow under it in the same card, and opens each', async () => {
    draw();

    const tiles = (await tileOf('Temperature')).parentElement!;
    expect(tiles).toHaveTextContent(/^Temperature25.1°C.*Humidity61%61 %VPD 1.03.*CO₂880ppm/);
    // A tile is the way to its reading's curve, and in the order every width keeps.
    await waitFor(() =>
      expect([...tiles.querySelectorAll('article')].map(one => one.dataset.tile)).toEqual(['temperature', 'humidity', 'co2', 'light']),
    );
    const toCamera = screen.getByRole('img', { name: 'Fridge 1: the newest picture' }).closest('a')!;
    expect(toCamera).toHaveAttribute('href', '/cameras/cam-1');
    // The hours wait for the account's answer: they are the account's. The time is the stamp on the picture, and the
    // caption beside the camera's name does not say it a second time.
    await waitFor(() => expect(toCamera).toHaveTextContent(new RegExp(`^\\d+ \\w+ \\d{4} ${hhmm(ago(5))}:\\d\\dTerp Cam$`)));
    // The grow waits for the account's answer too, and stands under the picture in its card, its stage as a pill.
    const toGrow = (await screen.findByText('Spring run')).closest('a')!;
    expect(toGrow).toHaveAttribute('href', '/grow');
    expect(toGrow).toHaveTextContent(/^Spring runBlue DreamDay 29 · Flower · week 3$/);
    expect(toCamera.closest('section')).toContainElement(toGrow);
    expect(tiles.compareDocumentPosition(toCamera) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(toCamera.compareDocumentPosition(toGrow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('opens each reading´s curve from its tile, named after the reading: its panel of Verlauf', async () => {
    server.means = { temperature: 24.96, humidity: 60.4, co2: 905 };
    draw();

    const temperature = await tileOf('Temperature');
    expect(screen.getByRole('link', { name: 'Temperature' })).toHaveAttribute('href', '/timeline?space=space-1&focus=temperature');
    // The figure, its last hour and its target with the verdict, said as they are drawn.
    await waitFor(() => expect(temperature).toHaveTextContent('25.1 °C, average of the last hour 25.0 °C'));
    // A narrow tile says "Target 25 °C" instead, which a style chooses by the tile's width.
    expect(temperature).toHaveTextContent(/Day target 25 °C(Target 25 °C)? · on target/);
    expect(screen.getByRole('link', { name: 'Humidity' })).toHaveAttribute('href', '/timeline?space=space-1&focus=humidity');
    expect(screen.getByRole('link', { name: 'CO₂' })).toHaveAttribute('href', '/timeline?space=space-1&focus=co2');
    // VPD stands in the humidity's tile, explaining itself, and has no tile or curve of its own.
    const humidity = await tileOf('Humidity');
    expect(humidity).toContainElement(screen.getByRole('button', { name: 'VPD' }));
    expect(humidity).toHaveTextContent('VPD 1.03');
    expect(screen.queryByRole('link', { name: 'VPD' })).not.toBeInTheDocument();
    // The lamp is a tile of its own, with when it switches next and what it does.
    const light = await tileOf('Light');
    expect(screen.getByRole('link', { name: 'Light' })).toHaveAttribute('href', '/timeline?space=space-1&focus=light');
    expect(light).toHaveTextContent(/^LightOn65 %06:00–18:00 · 12 h.*off at 18:00.*Lamp on$/);
  });

  it('says under each tile what the hardware does about its reading, and the last hour´s mean where the hour has one', async () => {
    server.means = { temperature: 24.96 };
    draw();

    const temperature = await tileOf('Temperature');
    await waitFor(() => expect(temperature).toHaveTextContent('1 h avg 25.0 °C'));
    // A fridge's dehumidifier is its compressor, under both readings it moves; the heater stands beside it.
    expect(
      within(temperature)
        .getAllByRole('listitem')
        .map(item => item.textContent),
    ).toEqual(['Compressor running', 'Heater off']);
    expect(within(await tileOf('Humidity')).getByRole('listitem')).toHaveTextContent('Compressor running');
    expect(within(await tileOf('CO₂')).getByRole('listitem')).toHaveTextContent('CO₂ valve closed');
    // A reading with no sample in the hour has no mean at all.
    expect(await tileOf('Humidity')).not.toHaveTextContent('1 h avg');
    // The first curve says what it spans, and what a curve like it shows.
    expect(within(temperature).getByRole('button', { name: '24 h' })).toBeInTheDocument();
  });

  it('names the grow under the picture, its strains and what was last done for it beside its stage, whatever the name´s length', async () => {
    onePlace(
      overviewOf({
        cameras: [camera()],
        grows: [growOf({ name: 'Amnesia Haze and Gelato 41, second run' })],
        entries: [entry('entry-1', { kind: 'feed', growId: 'grow-1', occurredAt: ago(3 * 1440), values: { kind: 'feed' } as never })],
      }),
      true,
    );
    draw();

    const row = (await screen.findByText('Amnesia Haze and Gelato 41, second run')).closest('a')!;
    expect(row).toHaveTextContent(/second runBlue Dream · Fed 3 days agoDay 29/);
  });

  it('says of a camera carried here just now that nothing has come from here yet', async () => {
    onePlace(overviewOf({ cameras: [{ ...camera(), lastStillAt: null, stills: [] }], deviceIds: [], values: [] }), true);
    draw();

    expect(await screen.findByText('Terp Cam has not delivered a picture here yet')).toBeInTheDocument();
    expect(screen.getByText(/No picture here yet/)).toBeInTheDocument();
  });

  it('names the place with how fresh its readings are, and says in one sentence that all is well', async () => {
    draw();

    expect(await screen.findByRole('heading', { level: 1, name: 'Fridge 1' })).toBeInTheDocument();
    // A place that reports is "online": one word for it on the pill, a device's card and a camera's row.
    expect(screen.getByText('online')).toBeInTheDocument();
    expect(screen.getByText('· 18 s ago')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('All on target.');
  });

  /** "Alles im Ziel." stood over a temperature tile saying "im Übergang bis 18:16": the sentence says it on its way. */
  it('says a reading on its way between day and night as that, never "all on target" over it', async () => {
    const until = ago(-40);
    const changing = [
      { metric: 'temperature' as const, value: 21, band: 1, transition: { from: 'day' as const, to: 'night' as const, until, low: 20, high: 26 } },
      ...setpoints.slice(1),
    ];
    onePlace(overviewOf({ cameras: [camera()], grows: [growOf()], setpoints: changing }), true);
    draw();

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(`Temperature changing over until ${hhmm(until)}`));
    expect(screen.queryByText('All on target.')).not.toBeInTheDocument();
  });

  /** "CO₂ 619 ppm too high · since 08:22" stood over a fridge that had only breathed its CO2 up overnight. */
  it('says a morning CO2 above its band is still from the night, and all on target', async () => {
    const night = setpoints.map(one => (one.metric === 'co2' ? { ...one, fromTheNight: true } : one));
    const high = values().map(one => (one.metric === 'co2' ? { ...one, value: 1619 } : one));
    onePlace(overviewOf({ cameras: [camera()], grows: [growOf()], setpoints: night, values: high }), true);
    draw();

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('All on target.'));
    expect(screen.getByText('still from the night')).toBeInTheDocument();
    expect(screen.queryByText(/ppm too high/)).not.toBeInTheDocument();
  });

  /**
   * At 320 px "PPFD 600" wrapped onto a row of its own 44 px lower: every reading was a finger high. The line is a line
   * of text and each reading reaches into its padding, under the words of the one beside it (measured in a browser: a
   * wrapped reading 20 px lower, every reading's words its own, one row 44 px high as before).
   */
  /** At 320 px "Grow hierher" broke onto two lines beside a one-line "Grow starten": an outlined button kept 16 px a side. */
  it('leaves the two ways into a grow side by side room for their words', () => {
    const sheet = readFileSync(resolve(__dirname, '../src/screens/start/Start.module.css'), 'utf8');
    expect(/\.pair > :is\(button, a\) \{([^}]*)\}/.exec(sheet)?.[1]).toMatch(/padding-inline: var\(--space-2\)/);
  });

  /**
   * The curve is what one presses to see the curve, and it lay over the tile's stretched link: a press on it did
   * nothing (the design's walk of 2026-11-26). jsdom has no hit testing, so the press is the stylesheet's to let through
   * and the page's to leave nothing pressable in the curve's box; a browser walk presses it.
   */
  it('lets a press on the curve through to the tile´s one link', async () => {
    draw();

    const tile = await tileOf('Temperature');
    const curve = await within(tile).findByRole('img', { name: /^Temperature over the last 24 hours/ });
    const side = curve.closest('[class*="side"]')!;
    expect(tile).toContainElement(side as HTMLElement);
    expect(within(side as HTMLElement).queryAllByRole('link')).toHaveLength(0);
    expect(within(side as HTMLElement).queryAllByRole('button')).toHaveLength(0);
    const sheet = readFileSync(resolve(__dirname, '../src/screens/start/Tiles.module.css'), 'utf8');
    expect(/\n\.side \{([^}]*)\}/.exec(sheet)?.[1]).toMatch(/pointer-events: none/);
    // A tile is named by its reading for a reader that lists a page's parts.
    expect(screen.getByRole('article', { name: 'Temperature' })).toBe(tile);
  });

  /**
   * The tiles re-formed as the reads landed - three, then a lamp's fourth; the hour's means, the alarms and the curves
   * after them (the design's walk of 2026-11-26). The page waits in its shape until the set and what fills it are in.
   */
  it('waits in its shape until the lamp has said whether it is there, then draws every tile at once', async () => {
    let answer = () => {};
    const held = new Promise<void>(resolve => (answer = resolve));
    const wire = fetchStub.getMockImplementation()!;
    fetchStub.mockImplementation(async (input, init) => {
      if (new URL(String(input), 'http://localhost').pathname === '/v1/devices/device-1/live') await held;
      return wire(input, init);
    });
    server.means = { temperature: 24.96 };
    try {
      draw();

      expect(await screen.findByLabelText('Home is loading')).toBeInTheDocument();
      // Everything else of the place is in: only the lamp's own report is outstanding.
      await waitFor(() => expect(server.calls).toEqual(expect.arrayContaining(['GET /devices/device-1/series', 'GET /spaces/space-1/timeline'])));
      expect(screen.queryByRole('article')).not.toBeInTheDocument();
      answer();
      const tiles = (await tileOf('Temperature')).parentElement!;
      // Drawn whole: the lamp's tile, the hour's mean, the curves and the alarms come with the first draw.
      expect([...tiles.querySelectorAll('article')].map(one => one.dataset.tile)).toEqual(['temperature', 'humidity', 'co2', 'light']);
      expect(await tileOf('Temperature')).toHaveTextContent('1 h avg 25.0 °C');
      expect(within(tiles).getAllByRole('img', { name: /over the last 24 hours/ })).not.toHaveLength(0);
      expect(screen.getByRole('heading', { name: 'Alarms' })).toBeInTheDocument();
    } finally {
      fetchStub.mockImplementation(wire);
    }
  });

  /** A record of two hours held inside its one band drew that band edge to edge: a green block (the design's walk, 2026-11-26). */
  it('keeps air above and below the band of a young record´s curve', () => {
    const points = Array.from({ length: 12 }, (_, index) => ({ measuredAt: ago(120 - index * 10), value: 25 + (index % 2) * 0.2 }));
    const timeline = {
      startsAt: ago(24 * 60),
      endsAt: ago(0),
      panels: [{ metric: 'temperature', points, targets: [] }],
      nights: [],
      transitions: [],
    } as unknown as SpaceTimeline;
    const targets = {
      day: [{ metric: 'temperature' as const, value: 25, band: 1 }],
      night: [{ metric: 'temperature' as const, value: 25, band: 1 }],
    };
    const { container } = drawAt(<DayCurve timeline={timeline} targets={targets} metric="temperature" label="Temperature" />);

    const band = container.querySelector('svg rect[class*="band"]')!;
    const top = Number(band.getAttribute('y'));
    const bottom = top + Number(band.getAttribute('height'));
    // Of a plot 48 high: a quarter of the band's height above and below it, beyond the 4 the line keeps anyway.
    expect(top).toBeGreaterThan(8);
    expect(bottom).toBeLessThan(40);
  });

  /** The fall of the line's colour under it is decoration: it follows the line's own strokes and ends where the record does. */
  it('lets the colour fall under each heard piece of a curve, and under no silence', () => {
    // Two hours heard, four silent, two heard again, and one reading alone after another silence.
    const minutes = [600, 570, 540, 510, 480, 240, 210, 180, 150, 120, 10];
    const timeline = {
      startsAt: ago(24 * 60),
      endsAt: ago(0),
      panels: [
        { metric: 'temperature', points: minutes.map((before, index) => ({ measuredAt: ago(before), value: 24 + (index % 2) })), targets: [] },
      ],
      nights: [],
      transitions: [],
    } as unknown as SpaceTimeline;
    const { container } = drawAt(<DayCurve timeline={timeline} targets={null} metric="temperature" label="Temperature" />);

    const [fall, line] = [...container.querySelectorAll('svg g > path')].map(path => path.getAttribute('d')!);
    // The line is three strokes; the fall is the two that have a length, each closed down to the floor of the plot.
    expect(line.match(/M/g)).toHaveLength(3);
    expect(fall.match(/M/g)).toHaveLength(2);
    expect(fall.match(/,48 L[\d.]+,48 Z/g)).toHaveLength(2);
    expect(fall.startsWith(line.slice(0, line.indexOf(' M')))).toBe(true);
  });

  /** The offer stood at the foot of the other column, the tiles alone on the left (the design's walk of 2026-11-26). */
  it('offers the grow under the tiles, where the grow will stand once it is started', async () => {
    onePlace(overviewOf(), true);
    draw();

    const offer = await screen.findByRole('heading', { name: 'What grows here?' });
    const tiles = (await tileOf('Temperature')).parentElement!;
    expect(tiles.compareDocumentPosition(offer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(offer.compareDocumentPosition(screen.getByRole('heading', { name: 'Targets' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  /**
   * The grid is a rule from the tiles present, never fixed positions (Chris, 2026-11-26: most places have four tiles,
   * a leaf sensor is rare): rows filled evenly, the fuller first, every row across the width - four as two rows of two.
   */
  it('stands the tiles by how many there are, and lays each out by its own width', () => {
    const sheet = readFileSync(resolve(__dirname, '../src/screens/start/Tiles.module.css'), 'utf8');
    const rule = (query: string) => sheet.slice(sheet.indexOf(query), sheet.indexOf('\n}\n', sheet.indexOf(query)));
    expect(rule('@container tiles (min-width: 330px) and (max-width: 629px)')).toMatch(
      /\.tile:nth-child\(odd\):last-child \{\s*grid-column: 1 \/ -1;/,
    );
    const three = rule('@container tiles (min-width: 630px)');
    expect(three).toMatch(/repeat\(6, minmax\(0, 1fr\)\)/);
    expect(three).toMatch(/\.tile:first-child:nth-last-child\(4\) ~ \.tile \{\s*grid-column: span 3;/);
    expect(rule('@container tile (min-width: 300px)')).toMatch(/minmax\(0, 3fr\) minmax\(0, 2fr\)/);
  });

  it('says phase and week in the grow´s stage, and leads to the grow', async () => {
    draw();

    const phase = (await screen.findByText('Day 29 · Flower · week 3')).closest('a')!;
    expect(phase).toHaveAttribute('href', '/grow');
    // Nothing states how long this grow runs, so no harvest is promised.
    expect(screen.queryByText(/Harvest in about/)).not.toBeInTheDocument();
  });

  it('says what is left where a feeding scheme states how long the grow runs', async () => {
    server.grow.set('grow-1', fedGrow);
    draw();

    // Day 29 is week 5 of 12.
    expect(await screen.findByText('Harvest in about 7 weeks')).toBeInTheDocument();
  });

  /** A grow reopened after its last plant came down read "Noch keine Phase", as if it waited for one. */
  it('says of a running grow whose plants are all harvested that they are, and no stage or harvest to come', async () => {
    server.grow.set('grow-1', fedGrow);
    onePlace(overviewOf({ grows: [growOf({ stage: null, stageWeek: null, standingCount: 0, allCut: true })] }), true);
    draw();

    expect((await screen.findByText('Every plant harvested')).closest('a')).toHaveAttribute('href', '/grow');
    expect(screen.queryByText(/No phase yet|Harvest in about/)).not.toBeInTheDocument();
  });

  it('lists what is due today: a watering opens the entry sheet on that kind, a chore is ticked off', async () => {
    onePlace(overviewOf({ grows: [growOf()] }), true);
    server.tasks = [
      due('task-1', 'water', 'Water', { type: 'grow', id: 'grow-1' }),
      due('task-2', 'chore', 'Clean the filter', { type: 'space', id: 'space-1' }),
      // Tomorrow's is not today's, and one with somebody else's name on it is not the reader's: the task list has both.
      due('task-3', 'feed', 'Feed', { type: 'grow', id: 'grow-1' }, -26 * 60),
      { ...due('task-4', 'chore', 'Trim', { type: 'space', id: 'space-1' }), assigneeId: 'user-mia' },
    ];
    draw();

    const today = (await screen.findByRole('heading', { name: 'Today' })).closest('section')!;
    expect(
      within(today)
        .getAllByRole('listitem')
        .map(row => row.textContent),
    ).toEqual([`Waterdue since ${hhmm(ago(30))}Log`, `Clean the filterdue since ${hhmm(ago(30))}Done`]);

    fireEvent.click(within(today).getByRole('button', { name: 'Log: Water' }));
    expect(log.openSheet).toHaveBeenCalledWith({ growId: 'grow-1', spaceId: 'space-1', kind: 'water', taskId: expect.any(String) });
    expect(log.complete).not.toHaveBeenCalled();

    fireEvent.click(within(today).getByRole('button', { name: 'Done: Clean the filter' }));
    // The toast names what was ticked, so the Undo beside it says what it takes back.
    expect(log.complete).toHaveBeenCalledWith('task-2', 'Done · Clean the filter');
  });

  it('asks before it confirms a waiting step of the grow plan, which cannot be taken back', async () => {
    server.tasks = [
      {
        id: 'step-1',
        source: 'plan_step',
        sourceId: 'plan-1',
        kind: 'custom',
        label: 'Late flower',
        dueAt: ago(10),
        subject: { type: 'space', id: 'space-1' },
        assigneeId: null,
      },
    ];
    draw();

    // The row is the step by its name, said to be the plan's; the verb is on the button beside it.
    const button = await screen.findByRole('button', { name: 'Confirm: Late flower' });
    expect(button).toHaveTextContent(/^Confirm$/);
    expect(button.closest('li')).toHaveTextContent(`Late flowergrow plan · due since ${hhmm(ago(10))}Confirm`);
    fireEvent.click(button);
    expect(log.complete).not.toHaveBeenCalled();
    // Whether a step follows is not read here, so none is promised: the last one was said to start the next.
    expect(screen.getByText('This confirms the step; it cannot be taken back.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm the step' }));
    // What it moves - the plan and the device's targets - is read again once it has landed.
    expect(log.complete).toHaveBeenCalledWith('step-1', 'Step confirmed · Late flower', { undoable: false, changed: expect.any(Function) });
  });

  it('lists a waiting step that is about the grow standing here, which is what a plan´s step is about where one grows', async () => {
    server.tasks = [
      {
        id: 'step-1',
        source: 'plan_step',
        sourceId: 'plan-1',
        kind: 'chore',
        label: 'Late flower',
        dueAt: ago(10),
        subject: { type: 'grow', id: 'grow-1' },
        assigneeId: null,
      },
    ];
    draw();

    expect(await screen.findByRole('button', { name: 'Confirm: Late flower' })).toBeInTheDocument();
  });

  it('names the last three things that happened as the diary says them - maintenance as one line - and leads to the diary', async () => {
    onePlace(
      overviewOf({
        grows: [growOf()],
        // The tail of the diary as the server answers it: its lines, and when maintenance was on.
        events: [{ kind: 'maintenance', at: ago(22), endedAt: ago(20) }],
        entries: [
          entry('entry-3', { kind: 'water', text: null, growId: 'grow-1', values: { kind: 'water' } as never, occurredAt: ago(120) }),
          entry('entry-4', { text: 'Looks good', occurredAt: ago(26 * 60), mediaIds: ['photo-1', 'photo-2'] }),
          entry('entry-5', { text: 'Older still', occurredAt: ago(50 * 60) }),
        ],
      }),
      true,
    );
    draw();

    const latest = (await screen.findByRole('heading', { name: 'Latest' })).closest('section')!;
    const lines = within(latest).getAllByRole('listitem');
    expect(lines).toHaveLength(3);
    // On and off are one line, and a person's: it carries no mark of a device.
    expect(lines[0].textContent?.replace(/\u00a0/g, ' ')).toBe(`${hhmm(ago(22))}Maintenance · 2 min`);
    await waitFor(() => expect(lines[1]).toHaveTextContent(`${hhmm(ago(120))}Watered: You watered`));
    expect(lines[2]).toHaveTextContent(/^yesterdayNote: Looks good/);
    expect(within(latest).getByRole('link', { name: 'Whole diary ›' })).toHaveAttribute('href', '/grow');

    // The count is the way to a line's pictures, beside the words that correct it.
    fireEvent.click(within(lines[2]).getByRole('button', { name: '2 pictures, open the picture' }));
    expect(screen.getByRole('dialog')).toHaveAccessibleName('Picture 1 of 2');
  });

  it('names the plants a line of Latest is about, from the place´s own answer', async () => {
    onePlace(
      overviewOf({
        grows: [growOf()],
        plants: [
          { id: 'plant-a', growId: 'grow-1', label: 'A1' },
          { id: 'plant-b', growId: 'grow-1', label: 'B2' },
        ],
        entries: [entry('entry-3', { kind: 'water', text: null, growId: 'grow-1', plantIds: ['plant-b'], values: { kind: 'water' } as never })],
      }),
      true,
    );
    draw();

    const latest = (await screen.findByRole('heading', { name: 'Latest' })).closest('section')!;
    await waitFor(() => expect(within(latest).getByRole('listitem')).toHaveTextContent(/You watered.*B2/));
    expect(within(latest).getByRole('listitem')).not.toHaveTextContent(/A1/);
  });

  /** "Veg begonnen" of one grow stood beside "Du hast gedüngt" of the other, and neither said whose. */
  it('names the grow of each line where two grows run in the place, and none where one does', async () => {
    const lines = [
      entry('entry-2', { kind: 'water', text: null, growId: 'grow-2', values: { kind: 'water' } as never }),
      entry('entry-3', { kind: 'water', text: null, growId: 'grow-1', values: { kind: 'water' } as never, occurredAt: ago(30) }),
    ];
    onePlace(overviewOf({ grows: [growOf({ growId: 'grow-2', name: 'Gelato' }), growOf()], entries: lines }), true);
    const drawn = draw();

    const latest = (await screen.findByRole('heading', { name: 'Latest' })).closest('section')!;
    await waitFor(() =>
      expect(
        within(latest)
          .getAllByRole('listitem')
          .map(line => line.textContent),
      ).toEqual([expect.stringMatching(/You watered · Spring run/), expect.stringMatching(/You watered · Gelato/)]),
    );
    drawn.unmount();

    onePlace(overviewOf({ grows: [growOf()], entries: lines.slice(1) }), true);
    draw();
    const one = (await screen.findByRole('heading', { name: 'Latest' })).closest('section')!;
    await waitFor(() => expect(within(one).getByRole('listitem')).toHaveTextContent(/You watered/));
    expect(within(one).getByRole('listitem')).not.toHaveTextContent(/Spring run/);
  });

  it('keeps amber for what needs a person: an alarm raised, not a restart or an alarm that is over', async () => {
    const alarm = (id: string, minutes: number, severity: 'warning' | 'info') =>
      entry(id, {
        kind: 'alarm',
        source: 'alarm',
        authorId: null,
        text: `alarm ${id}`,
        values: { kind: 'alarm' } as never,
        severity,
        occurredAt: ago(minutes),
      });
    onePlace(
      overviewOf({
        grows: [growOf()],
        entries: [alarm('raised', 10, 'warning'), alarm('over', 20, 'info'), { ...reboot('entry-3', 30), severity: 'warning' }],
      }),
      true,
    );
    draw();

    const lines = within((await screen.findByRole('heading', { name: 'Latest' })).closest('section')!).getAllByRole('listitem');
    expect(lines.map(line => line.getAttribute('data-severity'))).toEqual(['warning', null, null]);
  });

  /**
   * An alarm's repeats are counted as the day's card of the diary counts them: every firing of its day that the server
   * sends along, not only those among the newest lines - and none of the day before. Start read "2× since 01:53" where
   * the diary said "3× since 01:22".
   */
  it('counts an alarm´s repeats of its day, as the diary does', async () => {
    const fired = (id: string, minutes: number) =>
      entry(id, {
        kind: 'alarm',
        source: 'alarm',
        authorId: null,
        text: null,
        deviceId: 'device-1',
        values: { kind: 'alarm' } as never,
        severity: 'warning',
        message: { key: 'message-alarm-triggered', params: ['Too hot (temperature), value=31.2, upper threshold=28, lower threshold=n/a'] },
        occurredAt: ago(minutes),
      });
    onePlace(
      overviewOf({
        grows: [growOf()],
        // The newest lines hold two of its firings; the third of the day and one of yesterday come after them.
        entries: [fired('third', 10), fired('second', 60), fired('first', 120), fired('yesterday', 24 * 60)],
      }),
      true,
    );
    draw();

    const latest = (await screen.findByRole('heading', { name: 'Latest' })).closest('section')!;
    await waitFor(() => expect(within(latest).getByRole('listitem')).toHaveTextContent(`3× since ${hhmm(ago(120))}`));
  });

  it('says how much a watering poured', async () => {
    onePlace(
      overviewOf({
        grows: [growOf()],
        entries: [
          entry('entry-1', { kind: 'water', text: null, growId: 'grow-1', values: { kind: 'water', litres: 1.5 } as never, occurredAt: ago(120) }),
        ],
      }),
      true,
    );
    draw();

    const latest = (await screen.findByRole('heading', { name: 'Latest' })).closest('section')!;
    await waitFor(() => expect(within(latest).getByRole('listitem')).toHaveTextContent('You watered · 1.5 L'));
  });

  it('draws no card saying that nothing happened yet', async () => {
    onePlace(overviewOf({ grows: [growOf()], entries: [] }), true);
    draw();

    expect(await screen.findByRole('heading', { name: 'Targets' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Latest' })).not.toBeInTheDocument();
  });

  it('opens a line of one´s own in the sheet it was written in, and leaves a device´s line inert', async () => {
    onePlace(overviewOf({ grows: [growOf()], entries: [reboot('entry-1', 20), entry('entry-2', { text: 'Looks good' })] }), true);
    draw();

    fireEvent.click(await screen.findByRole('button', { name: /Looks good/ }));
    expect(log.openDetails).toHaveBeenCalledWith('note', expect.objectContaining({ spaceId: 'space-1' }), expect.objectContaining({ id: 'entry-2' }));
    expect(screen.queryByRole('button', { name: /Device rebooted/ })).not.toBeInTheDocument();
  });

  it('sums the targets up as a table with the half in force marked, leads to Steuerung, and offers no setting of its own', async () => {
    draw();

    const card = (await screen.findByRole('heading', { name: 'Targets' })).closest('section')!;
    expect(within(card).getByRole('link', { name: 'Change ›: Targets' })).toHaveAttribute('href', '/control?space=space-1');
    const table = within(card).getByRole('table', { name: 'Targets' });
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map(head => head.textContent),
    ).toEqual(['', 'Temperature', 'Humidity', 'CO₂']);
    expect(
      within(table)
        .getAllByRole('row')
        .map(row => row.textContent),
    ).toEqual(['TemperatureHumidityCO₂', 'Daynow25 °C60 %900 ppm', 'Night21 °C55 %—', 'Light06:00–18:00 · 12 h06:00 to 18:00, 12 hours']);
    expect(screen.queryByRole('slider')).not.toBeInTheDocument();
    expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument();
  });

  /** Master's alarms summary, new on the place's page: a rule a line, where it trips, three at most. */
  it('lists what watches over the place, a rule a line with where it trips, and leads to the alarms', async () => {
    const rule = (id: string, name: string, watch: Record<string, unknown>, over: Record<string, unknown> = {}) => ({
      id,
      deviceId: 'device-1',
      name,
      enabled: true,
      origin: 'custom',
      watch,
      forSeconds: 0,
      state: { triggered: false },
      ...over,
    });
    server.rules = [
      rule('rule-1', 'Device offline', { kind: 'reading', metric: 'offline', upper: null, lower: null }, { origin: 'always' }),
      rule('rule-2', 'Too cold', { kind: 'reading', metric: 'temperature', upper: null, lower: 16 }),
      rule('rule-3', 'CO₂ high', { kind: 'reading', metric: 'co2', upper: 1500, lower: null }),
      rule('rule-4', 'Too humid', { kind: 'reading', metric: 'humidity', upper: 70, lower: null }),
      rule('rule-5', 'Quiet', { kind: 'reading', metric: 'humidity', upper: 90, lower: null }, { enabled: false }),
    ];
    draw();

    const card = (await screen.findByRole('heading', { name: 'Alarms' })).closest('section')!;
    await waitFor(() => expect(within(card).getAllByRole('listitem')).toHaveLength(3));
    expect(
      within(card)
        .getAllByRole('listitem')
        .map(line => line.textContent),
    ).toEqual(['Device offline', 'Too coldbelow 16 °C', 'CO₂ highabove 1500 ppm']);
    expect(card).toHaveTextContent('+1 more');
    expect(within(card).getByRole('link', { name: 'Change ›: Alarms' })).toHaveAttribute('href', '/control/alarms?space=space-1');
  });

  it('says which alarms rest while regulation is off', async () => {
    const rule = (id: string, name: string, watch: Record<string, unknown>, over: Record<string, unknown> = {}) => ({
      id,
      deviceId: 'device-1',
      name,
      enabled: true,
      origin: 'custom',
      watch,
      forSeconds: 0,
      state: { triggered: false },
      ...over,
    });
    server.devices = [{ ...server.devices[0], configuration: { ...server.devices[0].configuration, workmode: 'off' } }];
    server.rules = [
      rule('rule-1', 'Device offline', { kind: 'reading', metric: 'offline', upper: null, lower: null }, { origin: 'always' }),
      rule('rule-2', 'Too cold', { kind: 'reading', metric: 'temperature', upper: null, lower: 16 }),
      rule('rule-3', 'CO₂ high', { kind: 'reading', metric: 'co2', upper: 8000, lower: null }),
    ];
    draw();

    const card = (await screen.findByRole('heading', { name: 'Alarms' })).closest('section')!;
    await waitFor(() =>
      expect(
        within(card)
          .getAllByRole('listitem')
          .map(line => line.textContent),
      ).toEqual(['Device offline', 'Too coldrests because control was switched off', 'CO₂ highabove 8000 ppm']),
    );
  });

  it('says where a running plan stands on the targets´ row', async () => {
    server.devices = [fridge({ control: { running: true, drying: false, mode: 'standard', energySaving: false } as never })];
    const step = { id: 'step-1', name: 'Flower', stage: 'flowering', duration: { value: 6, unit: 'weeks' }, waitForConfirmation: false };
    server.plan = {
      id: 'plan-1',
      createdAt: ago(40 * 1440),
      deviceId: 'device-1',
      templateId: null,
      name: 'Photoperiod',
      steps: [step],
      loop: false,
      notify: { mode: 'off', email: null, writeEntries: true },
      state: {
        status: 'paused',
        activeStepIndex: 0,
        stepStartedAt: ago(4 * 1440),
        pausedElapsedMs: 0,
        pauseReason: 'by hand',
        lastAppliedAt: ago(20),
        confirmationNotifiedAt: null,
        confirmationAskedAt: null,
        confirmationAskTriedAt: null,
      },
    };
    draw();

    expect(await screen.findByText('Plan: Flower, paused – resume under Control')).toBeInTheDocument();
  });

  it('draws the last day across each tile, which leads to its curve', async () => {
    draw();

    // The lowest and the highest sample of the day, as Verlauf's head says them - not the lowest and highest mean.
    const curve = await screen.findByRole('img', { name: /^Temperature over the last 24 hours, between 20.6 °C and 25.2 °C$/ });
    expect(await tileOf('Temperature')).toContainElement(curve);
    expect(await tileOf('Humidity')).toContainElement(screen.getByRole('img', { name: /^Humidity over the last 24 hours/ }));
    // No card of its own: the curves are the tiles'.
    expect(screen.queryByText('Last 24 h')).not.toBeInTheDocument();
  });

  /** A second grow started where one runs pushed the first off Start, and its task stopped saying whose it is. */
  it('shows both grows of a place that holds two, and a task there names its grow', async () => {
    const gelato = growOf({ growId: 'grow-2', name: 'Gelato', dayNumber: 1, stage: 'seedling', stageWeek: 1, stagesReached: ['seedling'] });
    onePlace(overviewOf({ cameras: [camera()], grows: [gelato, growOf()] }), true);
    server.grows = [
      standing('space-1', { id: 'grow-2', name: 'Gelato', endedAt: null, summary: { locations: [{ spaceId: 'space-1' }] } }),
      standing('space-1', { endedAt: null, summary: { locations: [{ spaceId: 'space-1' }] } }),
    ];
    server.tasks = [due('task-1', 'water', 'Water', { type: 'grow', id: 'grow-1' })];
    draw();

    // The newer leads, the one that ran here first is a row of its own under it, leading to its page.
    expect(await screen.findByRole('link', { name: /^Spring run\s*Day 29/ })).toHaveAttribute('href', '/grows/grow-1');
    const today = (await screen.findByRole('heading', { name: 'Today' })).closest('section')!;
    await waitFor(() => expect(within(today).getByRole('listitem')).toHaveTextContent(/^WaterSpring run · due since/));
  });

  /** The picture named the grow started yesterday while Eintrag over the same page opened on the one there for weeks. */
  it('leads with the grow standing there longest, which Eintrag over the place aims at too', async () => {
    const gelato = growOf({ growId: 'grow-2', name: 'Gelato', dayNumber: 1, stage: 'seedling', stageWeek: 1, stagesReached: ['seedling'] });
    onePlace(overviewOf({ cameras: [camera()], grows: [gelato, growOf()] }), true);
    const here = (hoursAgo: number) => ({
      endedAt: null,
      placements: [{ spaceId: 'space-1', startedAt: ago(hoursAgo), endedAt: null }],
      summary: { locations: [{ spaceId: 'space-1' }] },
    });
    server.grows = [standing('space-1', { id: 'grow-2', name: 'Gelato', ...here(20) }), standing('space-1', here(28 * 24))];
    draw();

    const second = await screen.findByRole('link', { name: /^Gelato\s*Day 1/ });
    expect(second).toHaveAttribute('href', '/grows/grow-2');
    // The one there longest is the place's grow, the one Grow opens on, and comes first.
    const spring = screen.getByRole('link', { name: /^Spring run\s*Blue Dream/ });
    expect(spring).toHaveAttribute('href', '/grow');
    expect(spring.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('draws the leaf and the light that reaches it as the last tile, where a place measures them', async () => {
    const more = [
      { metric: 'leafTemperature', value: 24.2, measuredAt: ago(0.3), state: 'live' },
      { metric: 'lux', value: 34000, measuredAt: ago(0.3), state: 'live' },
      { metric: 'ppfd', value: 510, measuredAt: ago(0.3), state: 'live' },
    ] as SpaceOverview['values'];
    onePlace(overviewOf({ cameras: [camera()], grows: [growOf()], values: [...values(), ...more] }), true);
    draw();

    const leaf = await tileOf('Leaf & light');
    expect(screen.getByRole('link', { name: 'Leaf & light' })).toHaveAttribute('href', '/timeline?space=space-1&focus=leafTemperature');
    expect(leaf).toHaveTextContent(/^Leaf & light24.2°C.*0.9 °C cooler than the air34\s000 lx · PPFD 510$/);
    expect(within(leaf).getByRole('button', { name: 'PPFD 510' })).toBeInTheDocument();
    expect(leaf.parentElement!.lastElementChild).toBe(leaf);
  });

  it('leaves the light out of the leaf´s tile while the lamp is dark, and a place without a leaf sensor without the tile', async () => {
    const more = [
      { metric: 'leafTemperature', value: 24.2, measuredAt: ago(0.3), state: 'live' },
      { metric: 'lux', value: 0, measuredAt: ago(0.3), state: 'live' },
      { metric: 'ppfd', value: 0, measuredAt: ago(0.3), state: 'live' },
    ] as SpaceOverview['values'];
    server.live = { ...server.live, outputs: { light: { value: 0, measuredAt: ago(0.3), state: 'live' } } } as never;
    onePlace(overviewOf({ cameras: [camera()], grows: [growOf()], values: [...values(), ...more] }), true);
    draw();

    // A dark lamp is a tile that says so.
    const light = await tileOf('Light');
    expect(light).toHaveTextContent(/^LightOff.*Lamp off$/);
    const leaf = await tileOf('Leaf & light');
    expect(leaf).not.toHaveTextContent(/lx|PPFD/);

    onePlace(overviewOf({ cameras: [camera()], grows: [growOf()] }), true);
    draw();
    expect(await screen.findAllByRole('link', { name: 'Temperature' })).not.toHaveLength(0);
    expect(screen.queryAllByRole('link', { name: 'Leaf & light' })).toHaveLength(1);
  });

  /** A late device is said once, by the pill's word and its age: not again under the figures, nor in a sentence. */
  it('steps figures that have stopped coming back, and says they are late once, by the pill', async () => {
    onePlace(overviewOf({ values: values(5).map(value => ({ ...value, state: 'stale' as const })), cameras: [camera(1)], grows: [growOf()] }), true);
    draw();

    const tile = await tileOf('Temperature');
    expect(tile.querySelector('[data-age]')).toHaveAttribute('data-age', 'stale');
    await waitFor(() => expect(document.querySelector('[data-liveness="stale"]')).toHaveTextContent('5 min ago'));
    expect(tile.parentElement).not.toHaveTextContent(/As of/);
    expect(screen.queryByText(/reporting late|late values|is late/i)).not.toBeInTheDocument();
    expect(document.body.textContent?.match(/5\smin\sago/g)).toHaveLength(1);
  });

  /** A fridge drying keeps its lamp off for weeks: its place showed a picture from before it (Chris, 2026-11-30). */
  it('shows a place by its newest picture, lamp on or off, without a caption', async () => {
    onePlace(
      overviewOf({
        grows: [growOf()],
        cameras: [
          {
            ...camera(),
            stills: [
              { mediaId: 'lit-1', capturedAt: ago(200) },
              { mediaId: 'dark-1', capturedAt: ago(1) },
            ],
            litStill: { mediaId: 'lit-1', capturedAt: ago(200) },
          },
        ],
      }),
      true,
    );
    draw();

    const picture = await screen.findByRole('img', { name: 'Fridge 1: the newest picture' });
    expect(picture).toHaveAttribute('src', '/media/dark-1');
    expect(picture.closest('a')).not.toHaveTextContent(/Light off/);
  });
});

describe('Start of a place that only regulates', () => {
  beforeEach(() => onePlace(overviewOf()));

  /** A lamp aims at no climate: its settings are its light, never "no targets yet". */
  it('says what a lamp alone is set to, by its light', async () => {
    server.devices = [
      fridge({ type: 'light', name: 'Bar light', configuration: { day: 6 * 3600, night: 0, limit: 65 } as never, control: null } as never),
    ];
    onePlace(overviewOf({ setpoints: [], targets: null as never, values: [] }));
    draw();

    // Titled by what it holds, "Light", which the line under it does not say again.
    const card = (await screen.findByRole('heading', { name: 'Light' })).closest('section')!;
    await waitFor(() => expect(card).toHaveTextContent(/^LightChange ›: Light06:00–(24|00):00 · 18 h · limit 65 %/));
    expect(card).not.toHaveTextContent(/Settings|No targets yet/i);
  });

  /** A fan at a fixed speed was "Targets" over "Speed By day 70 % At night 40 %": its card is its speed, by day and by night. */
  it('says what a fan at a fixed speed is set to, under its speed', async () => {
    server.devices = [
      fridge({
        type: 'fan',
        name: 'Air fan',
        configuration: { mode: 0, day: { fixed_speed: 70 }, night: { fixed_speed: 40 } } as never,
        control: null,
      } as never),
    ];
    onePlace(overviewOf({ setpoints: [], targets: null as never, values: [] }));
    draw();

    const card = (await screen.findByRole('heading', { name: 'Speed' })).closest('section')!;
    expect(card).toHaveTextContent(/^SpeedChange ›: SpeedDay 70 % · Night 40 %/);
    expect(card).not.toHaveTextContent(/Targets|By day/);
  });

  it('draws the readings as tiles, each the way to its curve, and the lamp as a tile of its own', async () => {
    draw();

    const temperature = await tileOf('Temperature');
    expect(screen.getByRole('link', { name: 'Temperature' })).toHaveAttribute('href', '/timeline?space=space-1&focus=temperature');
    expect(temperature).toHaveTextContent(/^Temperature25.1°C25.1 °C.*Day target 25 °C(Target 25 °C)? · on target/);
    expect(await tileOf('Humidity')).toHaveTextContent(/^Humidity61%61 %VPD 1.03/);
    // The lamp says how bright it is and when it switches next, by the account's clock.
    await waitFor(async () => expect(await tileOf('Light')).toHaveTextContent(/On65 %.*off at 18:00/));
    // No grow, no diary: nothing about either but the one card that offers it.
    expect(screen.queryByRole('heading', { name: 'Today' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Whole diary ›' })).not.toBeInTheDocument();
  });

  /**
   * Each lamp is controlled on its own (ADR 0001, question 4): Start said "Licht 100 % · an bis 19:00" of a place
   * whose lamp module burned until 23:00, and nothing said which lamp that was.
   */
  it('says each lamp of a place with a lamp module beside its device, named, with when each switches', async () => {
    const lamp = fridge({
      id: 'lamp-1',
      type: 'light',
      name: null,
      configuration: { day: 6 * 3600, night: 21 * 3600, limit: 100 } as never,
      control: null,
    });
    server.devices = [fridge(), lamp];
    onePlace(overviewOf({ deviceIds: ['device-1', 'lamp-1'] }));
    draw();

    // A tile each, named, each with its own window.
    expect(await tileOf('Light · Fridge module')).toHaveTextContent(/On65 %06:00–18:00 · 12 h.*off at 18:00/);
    expect(await tileOf('Light · Lamp module')).toHaveTextContent(/On65 %06:00–21:00 · 15 h.*off at \d\d:00/);
    expect(screen.queryByRole('link', { name: 'Light' })).not.toBeInTheDocument();
    // A place's card among several gives each its own figure, and its line when each switches.
    const t = i18next.t.bind(i18next);
    const level = { percent: 65, measuredAt: ago(0.2), state: 'live' as const };
    const lit = [fridge(), lamp].map(device => ({ device, level, live: null, held: null }));
    const readings = readingsOf(t, { values: [], setpoints: [], device: fridge(), lit, hold: null, now: DateTime.now(), zone: null });
    expect(readings.map(one => [one.label, one.number, one.unit, one.deviceId])).toEqual([
      ['Light · Fridge module', '65', '%', 'device-1'],
      ['Light · Lamp module', '65', '%', 'lamp-1'],
    ]);
    expect(readings[0].said).toMatch(/^Light · Fridge module (on|off) until \d\d:\d\d$/);
    expect(readings[1].said).toMatch(/^Light · Lamp module (on|off) until \d\d:\d\d$/);
  });

  /**
   * Germination is dark for every lamp of the place (ADR 0007): "Keimung · dunkel · Alles im Ziel" stood above
   * "Lampenmodul 100 % · an bis 23:00". A lamp off is off for germination; one that burns says so, and why.
   */
  it('says each lamp of a germinating place as dark, and one that burns as burning despite germination, with why', () => {
    const t = i18next.t.bind(i18next);
    const germinating = fridge({ control: { running: true, drying: false, mode: 'germination', energySaving: false } as never });
    const lamp = fridge({
      id: 'lamp-1',
      type: 'light',
      name: null,
      configuration: { day: 6 * 3600, night: 21 * 3600, limit: 50 } as never,
      control: null,
      state: { ...fridge().state, limitBeforeDark: 100 },
    });
    const level = (percent: number) => ({ percent, measuredAt: ago(0.2), state: 'live' as const });
    const lit = [
      { device: germinating, level: level(0), live: null, held: null },
      { device: lamp, level: level(65), live: null, held: null },
    ];
    const readings = readingsOf(t, { values: [], setpoints: [], device: germinating, lit, hold: null, now: DateTime.now(), zone: null });

    expect(readings.map(one => [one.label, one.figure, one.note])).toEqual([
      ['Light · Fridge module', 'Off', 'germination'],
      ['Light · Lamp module', '65 %', 'despite germination · its brightness was set since'],
    ]);
    // The line under a card's figures says the dark once, and of a lamp that burns why: its figure says how bright.
    expect(readings.map(one => one.said)).toEqual([
      'Light · Fridge module off · germination',
      'Light · Lamp module despite germination · its brightness was set since',
    ]);
    // Not yet handed the dark, it says that instead.
    const coming = readingsOf(t, {
      values: [],
      setpoints: [],
      device: germinating,
      lit: [lit[0], { ...lit[1], device: { ...lamp, configuration: { ...lamp.configuration, limit: 0 } } }],
      hold: null,
      now: DateTime.now(),
      zone: null,
    });
    expect(coming[1].note).toBe('despite germination · the dark has not reached it yet');
    // Lit where no spell darkened it - joined before lamps were kept dark -, nobody set its brightness since.
    const never = readingsOf(t, {
      values: [],
      setpoints: [],
      device: germinating,
      lit: [lit[0], { ...lit[1], device: { ...lamp, state: { ...lamp.state, limitBeforeDark: null } } }],
      hold: null,
      now: DateTime.now(),
      zone: null,
    });
    expect(never[1].note).toBe('despite germination · the dark has not reached it yet');
  });

  /** Drying is as dark for a lamp module as germination (Chris, 2026-11-15). */
  it('says each lamp of a drying place as dark, and one that burns as burning despite drying', () => {
    const t = i18next.t.bind(i18next);
    const drying = fridge({ control: { running: true, drying: true, mode: 'standard', energySaving: false } as never });
    const lamp = fridge({
      id: 'lamp-1',
      type: 'light',
      name: null,
      configuration: { day: 6 * 3600, night: 21 * 3600, limit: 50 } as never,
      control: null,
      state: { ...fridge().state, limitBeforeDark: 100 },
    });
    const level = (percent: number) => ({ percent, measuredAt: ago(0.2), state: 'live' as const });
    const lit = [
      { device: drying, level: level(0), live: null, held: null },
      { device: lamp, level: level(65), live: null, held: null },
    ];
    const readings = readingsOf(t, { values: [], setpoints: [], device: drying, lit, hold: null, now: DateTime.now(), zone: null });

    expect(readings.map(one => [one.label, one.note])).toEqual([
      ['Light · Fridge module', 'drying'],
      ['Light · Lamp module', 'despite drying · its brightness was set since'],
    ]);
    expect(readings.map(one => one.said)).toEqual([
      'Light · Fridge module off · drying',
      'Light · Lamp module despite drying · its brightness was set since',
    ]);
  });

  /** Each lamp is controlled on its own (ADR 0001, question 4), so each is a tile, after the readings it lights. */
  it('stands two lamps as two tiles after the readings, each the way to its curve', async () => {
    const lamp = fridge({
      id: 'lamp-1',
      type: 'light',
      name: null,
      configuration: { day: 6 * 3600, night: 21 * 3600, limit: 100 } as never,
      control: null,
    });
    server.devices = [fridge(), lamp];
    onePlace(overviewOf({ deviceIds: ['device-1', 'lamp-1'], cameras: [camera()] }));
    draw();

    const module = await tileOf('Light · Lamp module');
    expect(screen.getByRole('link', { name: 'Light · Lamp module' })).toHaveAttribute('href', '/timeline?space=space-1&focus=light');
    const tiles = [...module.parentElement!.querySelectorAll('article')].map(one => one.dataset.tile);
    expect(tiles).toEqual(['temperature', 'humidity', 'co2', 'light', 'light']);
  });

  /**
   * A lamp somebody holds off keeps to no schedule. "All on target" alone over
   * it read as a tent keeping its day, and the tile promised a switch at an
   * hour the hold would pass.
   */
  it('says a lamp held by hand on its tile and under the sentence, with the way to where it is handed back', async () => {
    localStorage.setItem('terp.lightHold.device-1', JSON.stringify({ state: 'off', until: new Date(Date.now() + 65 * 60_000).toISOString() }));
    server.live = { ...server.live, outputs: { light: { value: 0, measuredAt: ago(0.3), state: 'live' } } } as never;
    draw();

    await waitFor(async () => expect(await tileOf('Light')).toHaveTextContent('held off until 12:05'));
    expect(screen.getByRole('status')).toHaveTextContent('All on target.');
    // Said on the lamp's tile and again under the sentence, where it is changed.
    const line = screen
      .getAllByText('Light held off until 12:05')
      .map(one => one.closest('p'))
      .find(Boolean)!;
    expect(within(line).getByRole('link', { name: 'Change ›' })).toHaveAttribute('href', '/control/outputs?space=space-1');
  });

  it('says nothing of a hold whose time is up', async () => {
    localStorage.setItem('terp.lightHold.device-1', JSON.stringify({ state: 'off', until: new Date(Date.now() - 60_000).toISOString() }));
    draw();

    await waitFor(async () => expect(await tileOf('Light')).toHaveTextContent('off at 18:00'));
    expect(screen.queryByText(/held off/)).not.toBeInTheDocument();
  });

  it('says the one thing that is off its target, and leads to that reading´s curve', async () => {
    onePlace(overviewOf({ values: values().map(value => (value.metric === 'temperature' ? { ...value, value: 28 } : value)) }));
    draw();

    // The figure is bound to its unit, so the sentence never breaks between the two.
    const sentence = await screen.findByRole('link', { name: 'Temperature 3.0\u00a0°C too high just now' });
    expect(sentence).toHaveAttribute('href', '/timeline?space=space-1&focus=temperature');
    // The tile takes the warning's ink and says how far off it is.
    const tile = await tileOf('Temperature');
    expect(tile).toHaveAttribute('data-tone', 'off');
    expect(tile).toHaveTextContent(/Day target 25 °C(Target 25 °C)? · 3.0 °C too high/);
  });

  it('says an open alarm, and leads to Meldungen', async () => {
    onePlace(
      overviewOf({
        openAlerts: [
          { alertId: 'alert-1', kind: 'threshold', severity: 'warning', startedAt: ago(20), value: 31, metric: 'temperature', name: 'Too warm' },
        ],
      }),
    );
    draw();

    expect(await screen.findByRole('link', { name: new RegExp(`^Too warm.*since ${hhmm(ago(20))}$`) })).toHaveAttribute('href', '/alerts');
  });

  it('names a second device gone silent beside the one that reports, and how many more alerts the place has open', async () => {
    server.devices = [fridge(), fridge({ id: 'device-2', type: 'controller', name: 'Mother controller', state: { lastSeenAt: ago(35) } as never })];
    const silent = { kind: 'offline', severity: 'critical', startedAt: ago(5), value: 1800, metric: 'offline', name: null };
    const mould = { kind: 'threshold', severity: 'warning', startedAt: ago(20), value: 75, metric: 'humidity', name: 'Mould watch' };
    server.alerts = [
      { id: 'alert-1', deviceId: 'device-1', spaceId: 'space-1', ...mould },
      { id: 'alert-2', deviceId: 'device-2', spaceId: 'space-1', ...silent },
    ];
    onePlace(
      overviewOf({
        deviceIds: ['device-1', 'device-2'],
        openAlerts: [
          { alertId: 'alert-1', ...mould },
          { alertId: 'alert-2', ...silent },
        ] as never,
      }),
    );
    draw();

    const sentence = await screen.findByRole('link', { name: new RegExp(`^Mother controller offline.*since ${hhmm(ago(35))}.*\\+1$`) });
    expect(sentence).toHaveAttribute('href', '/alerts');
  });

  /** "Zu feucht · 62 %" stood under the bar's "59 % im Ziel", which is the controller's: the lamp module had measured it. */
  it('names the device a reading´s alarm is of where another device of the place measures the same', async () => {
    server.devices = [fridge(), fridge({ id: 'lamp-1', type: 'light', name: 'Lamp', state: { lastSeenAt: ago(0), hardware: {} } as never })];
    const humid = { kind: 'threshold', severity: 'warning', startedAt: ago(20), value: 62, metric: 'humidity', name: 'Too humid' };
    server.alerts = [{ id: 'alert-1', deviceId: 'lamp-1', spaceId: 'space-1', ...humid }];
    onePlace(overviewOf({ deviceIds: ['device-1', 'lamp-1'], openAlerts: [{ alertId: 'alert-1', ...humid }] as never }));
    draw();

    expect(
      await screen.findByRole('link', { name: new RegExp(`^Too humid.*62\u00a0% Humidity.*Lamp.*since ${hhmm(ago(20))}$`) }),
    ).toBeInTheDocument();
  });

  it('says a work mode that is not the everyday one in two words, with the way to change it', async () => {
    server.devices = [fridge({ control: { running: true, drying: true, mode: 'standard', energySaving: false } as never })];
    draw();

    const mode = (await screen.findAllByText('Drying')).map(one => one.closest('p')).find(Boolean)!;
    expect(within(mode).getByRole('link', { name: 'Change ›' })).toHaveAttribute('href', '/control?space=space-1');
  });

  /** A grow moved out of here to no fixed place had no way back from the place's own question. */
  it('offers to move a grow here beside starting one, on the grow that left this place for no fixed place', async () => {
    server.grows = [
      standing(null, {
        id: 'grow-9',
        ownerId: 'user-1',
        name: 'Wanderer',
        endedAt: null,
        placements: [
          { spaceId: 'space-1', endedAt: ago(60) },
          { spaceId: null, endedAt: null },
        ],
        summary: { locations: [{ spaceId: null }] },
      }),
    ];
    draw();

    const card = (await screen.findByRole('heading', { name: 'What grows here?' })).closest('section')!;
    expect(within(card).getByRole('button', { name: 'Start a grow' })).toBeInTheDocument();
    fireEvent.click(await within(card).findByRole('button', { name: 'Move a grow here' }));
    const sheet = await screen.findByRole('dialog', { name: 'Fridge 1: move a grow here' });
    expect(within(sheet).getByRole('button', { name: /^Wanderer/ })).toHaveAttribute('aria-pressed', 'true');
  });

  it('offers the diary as a card, and keeps "no thanks" with the account', async () => {
    draw();

    // On the place's own Start the question says "here": the name stands in the head, not behind a preposition.
    const card = (await screen.findByRole('heading', { name: 'What grows here?' })).closest('section')!;
    expect(within(card).getByRole('button', { name: 'Start a grow' })).toBeInTheDocument();
    fireEvent.click(within(card).getByRole('button', { name: 'No thanks' }));

    await waitFor(() => expect(server.bodies.get('PATCH /me')).toEqual({ preferences: { diary: 'off' } }));
    // The card is gone with the tap, so a toast answers it: what holds now, where it is changed, and the way back.
    await waitFor(() => expect(log.tell).toHaveBeenCalledTimes(1));
    const told = log.tell.mock.calls[0][0] as { label: string; undo: () => Promise<unknown> };
    expect(told.label).toBe('The diary stays off. You can switch it on under Me › Grow diary.');
    await told.undo();
    expect(server.bodies.get('PATCH /me')).toEqual({ preferences: { diary: null } });
  });

  it('does not ask what grows on a place whose setup was just left with "Not now"', async () => {
    localStorage.setItem('terp.growLater.space-1', new Date().toISOString());
    draw();

    expect(await screen.findByRole('heading', { level: 1, name: 'Fridge 1' })).toBeInTheDocument();
    await waitFor(() => expect(server.calls).toContain('GET /spaces'));
    expect(screen.queryByRole('heading', { name: 'What grows here?' })).not.toBeInTheDocument();
    localStorage.removeItem('terp.growLater.space-1');
  });

  it('opens the short form on the seedling, never on flower by the length of the day nor on germination', async () => {
    // Twelve hours of light, and figures nobody took from a preset: no stage's climate, and the grow begins today.
    draw();

    fireEvent.click(await screen.findByRole('button', { name: 'Start a grow' }));
    const sheet = await screen.findByRole('dialog', { name: 'Fridge 1: What grows here?' });
    await waitFor(() => expect(within(sheet).getByRole('button', { name: 'Seedling' })).toHaveAttribute('aria-pressed', 'true'));
    expect(within(sheet).getByRole('button', { name: 'Flower' })).toHaveAttribute('aria-pressed', 'false');
    expect(within(sheet).getByRole('button', { name: 'Germination' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('opens the short form from the card, and an answer starts the grow and its phase without touching the climate', async () => {
    draw();

    fireEvent.click(await screen.findByRole('button', { name: 'Start a grow' }));
    const sheet = await screen.findByRole('dialog', { name: 'Fridge 1: What grows here?' });
    fireEvent.change(within(sheet).getByRole('textbox', { name: 'Strain or name' }), { target: { value: 'Blue Dream' } });
    fireEvent.change(within(sheet).getByRole('spinbutton', { name: 'Plants' }), { target: { value: '3' } });
    await waitFor(() => expect(within(sheet).getByRole('button', { name: 'Seedling' })).toHaveAttribute('aria-pressed', 'true'));
    fireEvent.click(within(sheet).getByRole('button', { name: 'Start a grow' }));

    await waitFor(() => expect(writes()).toContain('POST /grows/grow-new/phases'));
    expect(server.bodies.get('POST /grows')).toMatchObject({
      name: 'Blue Dream',
      type: 'photoperiod',
      spaceId: 'space-1',
      plants: [{ strain: 'Blue Dream', count: 3 }],
      scheme: null,
    });
    expect(server.bodies.get('POST /grows/grow-new/phases')).toMatchObject({ stage: 'seedling', preset: null });
    expect(writes()).not.toContain('POST /spaces/space-1/preset-applications');
    expect(await screen.findByText('elsewhere')).toBeInTheDocument();
  });

  it('offers no diary to an account that said no', async () => {
    onePlace(overviewOf());
    server.me = meOf(false, { preferences: { diary: 'off' } });
    draw();

    expect(await tileOf('Temperature')).toBeInTheDocument();
    await waitFor(() => expect(server.calls).toContain('GET /spaces'));
    expect(screen.queryByRole('heading', { name: /What grows/ })).not.toBeInTheDocument();
  });

  it('keeps "no thanks" with the place for somebody who keeps a diary elsewhere, and asks no more there', async () => {
    onePlace(overviewOf(), true);
    draw();

    fireEvent.click(await screen.findByRole('button', { name: 'No thanks' }));
    await waitFor(() => expect(server.bodies.get('PATCH /spaces/space-1')).toEqual({ presetPrompt: 'never' }));
    expect(server.bodies.has('PATCH /me')).toBe(false);
    await waitFor(() => expect(log.tell).toHaveBeenCalledTimes(1));
    const told = log.tell.mock.calls[0][0] as { label: string; undo: () => Promise<unknown> };
    expect(told.label).toBe('The app no longer asks here. You start a grow under Grow › All grows.');
    await told.undo();
    expect(server.bodies.get('PATCH /spaces/space-1')).toEqual({ presetPrompt: 'ask' });
  });

  it('asks nothing of a place whose owner said it never holds a grow', async () => {
    onePlace(overviewOf(), true);
    server.spaces = [spaceWhere('own', { presetPrompt: 'never' })];
    draw();

    expect(await tileOf('Temperature')).toBeInTheDocument();
    await waitFor(() => expect(server.calls).toContain('GET /spaces'));
    expect(screen.queryByRole('heading', { name: /What grows/ })).not.toBeInTheDocument();
  });

  it('offers what makes another place: a device, a grow, a camera of its own', async () => {
    draw();

    fireEvent.click(await screen.findByRole('button', { name: '+ Add a place' }));
    const sheet = await screen.findByRole('dialog', { name: 'Add a place' });
    expect(
      within(sheet)
        .getAllByRole('link')
        .map(link => link.getAttribute('href')),
    ).toEqual(['/claim', '/grows/new?space=none', '/cameras/add']);
  });

  it('offers the owner two things behind the ⋯ beside the name: the page that edits the place, and adding a device to it', async () => {
    draw();

    fireEvent.click(await screen.findByRole('button', { name: 'More about Fridge 1' }));
    // Name, kind, room, devices, people and the end are that one page's.
    expect(screen.getByRole('link', { name: 'Edit place' })).toHaveAttribute('href', '/spaces/space-1/edit');
    // A fan for the one tent is three taps: the ⋯, this row, and the claim, which knows the place and asks nothing.
    expect(screen.getByRole('link', { name: 'Add a device' })).toHaveAttribute('href', '/claim?space=space-1');
  });

  it('leads a guest who manages the place from the ⋯ to the one page that edits it, and offers no device to add', async () => {
    server.youMay = 'manage';
    draw();

    // A device stands in a place of its owner, so there is nothing for a list: the ⋯ says what it is for and leads there.
    const menu = await screen.findByRole('link', { name: 'Edit place: Fridge 1' });
    expect(menu).toHaveTextContent(/^Edit place$/);
    expect(menu).toHaveAttribute('href', '/spaces/space-1/edit');
    expect(screen.queryByRole('button', { name: /^More about/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Add a device' })).not.toBeInTheDocument();
  });

  it('lets the device the server names as the place´s climate speak, where several stand there', async () => {
    server.devices = [fridge(), fridge({ id: 'device-2', type: 'controller', name: 'Mother controller' })];
    onePlace(
      overviewOf({
        deviceIds: ['device-1', 'device-2'],
        climates: [
          { deviceId: 'device-1', values: values(), setpoints, targets: overviewOf().targets, verdict: overviewOf().verdict },
          {
            deviceId: 'device-2',
            values: [{ metric: 'temperature', value: 31.5, measuredAt: ago(0.3), state: 'live' }],
            setpoints: [{ metric: 'temperature', value: 25, band: 1 }],
            targets: { day: [{ metric: 'temperature', value: 25, band: 1 }], night: [] },
            verdict: { ...overviewOf().verdict, deviceId: 'device-2' },
          },
        ],
      }),
    );
    draw();

    expect(await tileOf('Temperature')).toHaveTextContent(/^Temperature25.1°C/);
    expect(screen.getByRole('status')).toHaveTextContent('All on target.');
    expect(screen.queryByText(/31.5/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Mother controller/)).not.toBeInTheDocument();
  });
});

describe('the states of Start', () => {
  it('waits in the shape of a place, saying so to whoever cannot see it', () => {
    server.home = null;
    fetchStub.mockImplementationOnce(() => new Promise(() => {}));
    draw();

    expect(screen.getByLabelText('Home is loading')).toHaveAttribute('aria-busy', 'true');
  });

  it('says the server cannot be reached and what that means for the tent, with the way to try again and when it last loaded', async () => {
    localStorage.setItem('terp.loaded.user-1', ago(180));
    server.reachable = false;
    draw();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('No connection to the server');
    expect(alert).toHaveTextContent('Your devices keep controlling the climate.');
    expect(await screen.findByText(`Last loaded at ${hhmm(ago(180))}.`)).toBeInTheDocument();

    // The answer is held back, so the moment between the tap and it can be looked at: the button says it is trying.
    let answer = () => {};
    fetchStub.mockImplementationOnce(() => new Promise<Response>((_resolve, reject) => (answer = () => reject(new TypeError('Failed to fetch')))));
    fireEvent.click(await within(alert).findByRole('button', { name: 'Try again' }));
    expect(await within(alert).findByRole('button', { name: 'Trying …' })).toBeDisabled();
    answer();

    onePlace(overviewOf());
    server.reachable = true;
    fireEvent.click(await within(alert).findByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Fridge 1' })).toBeInTheDocument();
    // An answer is noted, so the next failure can say how old the picture is.
    await waitFor(() => expect(localStorage.getItem('terp.loaded.user-1')).toBe('2026-11-12T11:00:00.000Z'));
  });

  it('tells an account that had no device, as this browser last saw it, nothing about devices that regulate on', async () => {
    localStorage.setItem('terp.shape.user-1', JSON.stringify({ steering: false, managed: false, diary: true }));
    server.reachable = false;
    draw();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('No connection to the server');
    expect(alert).toHaveTextContent('The app shows anything again once the connection is back.');
    expect(alert).not.toHaveTextContent(/devices/);
    localStorage.removeItem('terp.shape.user-1');
  });

  it('tells a server that answered with a fault from a connection that is gone', async () => {
    server.fault = 500;
    draw();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The server reports an error');
    expect(alert).toHaveTextContent('It is not your connection');
    expect(alert).not.toHaveTextContent('No connection');
  });

  it('asks an account with nothing what it starts with, and offers the device, the grow, the demo and the invitation', async () => {
    server.home = homeOf([]);
    draw();

    expect(await screen.findByRole('heading', { level: 1, name: 'What do you start with?' })).toBeInTheDocument();
    expect(screen.getAllByRole('link').map(link => [link.textContent, link.getAttribute('href')])).toEqual([
      ['Add a devicewith the code on its display', '/claim'],
      ['Start a grow without a deviceA diary with photos, watering and feeding', '/grows/new?space=none'],
      ['I have an invitation ›', '/join'],
    ]);
  });

  it('offers no demo where the server has none', async () => {
    server.demo = false;
    server.home = homeOf([]);
    const { client } = draw();

    expect(await screen.findByRole('link', { name: /^Add a device/ })).toBeInTheDocument();
    await waitFor(() => expect(client.getQueryData(['demo-offer'])).toEqual({ available: false }));
    expect(screen.queryByRole('button', { name: /^Look at the demo/ })).not.toBeInTheDocument();
  });

  it('says what the demo costs, and asks before it takes it', async () => {
    server.home = homeOf([]);
    draw();

    fireEvent.click(await screen.findByRole('button', { name: /^Look at the demo/ }));
    expect(session.openDemo).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Open the demo · sign out of mine' }));
    await waitFor(() => expect(session.openDemo).toHaveBeenCalledTimes(1));
  });

  it('offers no grow on the empty Start to somebody who said no to the diary', async () => {
    server.home = homeOf([]);
    server.me = meOf(false, { preferences: { diary: 'off' } });
    draw();

    expect(await screen.findByRole('link', { name: /^Add a device/ })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('link', { name: /^Start a grow without a device/ })).not.toBeInTheDocument());
  });

  it('tells the demo that the demo is empty rather than asking it what it starts with', async () => {
    who.demo = true;
    server.home = homeOf([]);
    draw();

    expect(await screen.findByRole('heading', { level: 1, name: 'The demo is empty.' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with my own account' }));
    await waitFor(() => expect(session.logOut).toHaveBeenCalledTimes(1));
  });

  it('says a place gone quiet is silent since when, keeps its last readings with their hour, and what to try a tap away', async () => {
    server.devices = [fridge({ state: { lastSeenAt: ago(42), hardware: {}, maintenanceUntil: null } as never })];
    onePlace(overviewOf({ values: values(42) }));
    draw();

    const box = (await screen.findByRole('heading', { name: `The device has not reported since ${hhmm(ago(42))}.` })).closest('section')!;
    expect(screen.getByText('offline')).toBeInTheDocument();
    expect(screen.getByText('· for 42 min')).toBeInTheDocument();
    // Each tile keeps its last value, stepped back, and says as of when it is; its target is the schedule's.
    const tile = await tileOf('Temperature');
    expect(tile.querySelector('[data-age]')).toHaveAttribute('data-age', 'offline');
    expect(tile).toHaveTextContent(`Day target by the schedule 25 °C · last value ${hhmm(ago(42))}`);
    // What the hardware did is nobody's report any more.
    expect(within(tile).queryAllByRole('listitem')).toHaveLength(0);
    // The box says it; no second sentence does, and nothing claims "on target" about a tent nobody has heard from.
    expect(screen.queryByText('All on target.')).not.toBeInTheDocument();
    expect(screen.queryByText('on target')).not.toBeInTheDocument();

    expect(within(box).queryByText('What you can check:')).not.toBeInTheDocument();
    fireEvent.click(within(box).getByRole('button', { name: 'What you can do ›' }));
    expect(within(box).getByText('Unplug the device, wait 10 seconds, plug it back in.')).toBeInTheDocument();
    expect(within(box).getByRole('link', { name: 'See the device ›' })).toHaveAttribute('href', '/devices/device-1');
  });

  it('says a silent device still takes new targets, and offers no maintenance it could not hear', async () => {
    server.devices = [fridge({ state: { lastSeenAt: ago(42), hardware: {}, maintenanceUntil: null } as never })];
    onePlace(overviewOf({ values: values(42) }));
    draw();

    const card = (await screen.findByRole('heading', { name: 'Targets' })).closest('section')!;
    expect(within(card).getByRole('link', { name: 'Change ›: Targets' })).toHaveAttribute('href', '/control?space=space-1');
    expect(card).toHaveTextContent('Works now too. It reaches the device as soon as it is back online.');
    // The half the schedule puts it in, not the device's word - said under the table, not as a tag that took its row a line
    // deeper.
    expect(card).toHaveTextContent("By the schedule the day's targets apply now.");
    expect(within(card).getByRole('table')).not.toHaveTextContent(/now|schedule/);
    expect(screen.queryByRole('button', { name: /^Maintenance/ })).not.toBeInTheDocument();
  });

  it('dims the last picture of a silent place and says how old picture and readings are', async () => {
    server.devices = [fridge({ state: { lastSeenAt: ago(42), hardware: {}, maintenanceUntil: null } as never })];
    onePlace(overviewOf({ values: values(42), cameras: [camera(43)], grows: [growOf()] }), true);
    draw();

    const picture = (await screen.findByRole('img', { name: 'Fridge 1: the newest picture' })).closest('a')!;
    expect(picture).toHaveAttribute('data-age', 'offline');
    await waitFor(() => expect(picture).toHaveTextContent(`last picture from ${hhmm(ago(43))}`));
    expect(await tileOf('Temperature')).toHaveTextContent(`last value ${hhmm(ago(42))}`);
  });

  /** The place showed the lit picture as "letztes Bild von 13:28" while Steuerung dated the camera's newest 13:29. */
  it('shows a silent place the last picture there is, dated as Steuerung dates it, not the newest one taken in the light', async () => {
    server.devices = [fridge({ state: { lastSeenAt: ago(42), hardware: {}, maintenanceUntil: null } as never })];
    const dark = { ...camera(43), stills: [{ mediaId: 'dark-1', capturedAt: ago(43) }], litStill: { mediaId: 'lit-1', capturedAt: ago(200) } };
    onePlace(overviewOf({ values: values(42), cameras: [dark], grows: [growOf()] }), true);
    draw();

    const shown = await screen.findByRole('img', { name: 'Fridge 1: the newest picture' });
    await waitFor(() => expect(shown).toHaveAttribute('src', '/media/dark-1'));
    expect(shown.closest('a')!).toHaveTextContent(`last picture from ${hhmm(ago(43))}`);
  });

  it('says a device that has sent no value yet is waiting for its first ones, and not that it is offline', async () => {
    server.devices = [fridge({ state: { lastSeenAt: null, hardware: {}, maintenanceUntil: null } as never })];
    onePlace(overviewOf({ values: [] }));
    draw();

    expect(await screen.findByText('waiting for first values')).toBeInTheDocument();
    expect(screen.queryByText('offline')).not.toBeInTheDocument();
    // The pill says it once; no sentence under it repeats it, no box calls the device silent, and nothing offers what it could not hear.
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.queryByText(/has not reported since/)).not.toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Targets' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Temperature' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Maintenance/ })).not.toBeInTheDocument();
  });

  it('says a device heard whose first values have yet to come as it was heard, and not that it waits for them', async () => {
    // Claimed while it runs, the way a claim lands here: it spoke seconds ago, and none of its values is in the read yet.
    server.devices = [fridge({ state: { lastSeenAt: ago(13 / 60), hardware: {}, maintenanceUntil: null } as never })];
    onePlace(overviewOf({ values: [] }));
    draw();

    await waitFor(() => expect(document.querySelector('[data-liveness]')).toHaveAttribute('data-liveness', 'live'));
    const pill = document.querySelector('[data-liveness]');
    expect(pill).toHaveTextContent(/^online · 1\d s ago/);
    expect(pill).toHaveTextContent(/ · first values coming$/);
    expect(screen.queryByText('waiting for first values')).not.toBeInTheDocument();
    expect(screen.queryByText(/has not reported since/)).not.toBeInTheDocument();
  });

  /**
   * A lamp module whose sensor delivers nothing keeps its lamp off by design, and reports that once a minute: Start said
   * it was online with "first values coming", and "off · on at 08:00" in the middle of its light hours.
   */
  describe('with a lamp module whose sensor failed', () => {
    const lamp = (over: Partial<Device> = {}) =>
      fridge({ id: 'lamp-1', type: 'light', name: null, control: null, configuration: { day: 0, night: 86_399, limit: 100 } as never, ...over });
    const dark = { light: { value: 0, measuredAt: ago(0.2), state: 'live' as const } };

    it('says that it is online and stays dark for its sensor, where it stands alone', async () => {
      server.devices = [lamp()];
      server.live = { deviceId: 'lamp-1', pending: null, metrics: {}, outputs: dark, setpoints: null } as never;
      onePlace(overviewOf({ deviceIds: ['lamp-1'], values: [], setpoints: [], targets: null }));
      draw();

      const sentence = await screen.findByRole('link', { name: /^Sensor failed.*light.stays.off$/ });
      expect(sentence).toHaveAttribute('data-tone', 'warn');
      expect(sentence).toHaveAttribute('href', '/devices/lamp-1');
      const pill = document.querySelector('[data-liveness]');
      expect(pill).toHaveAttribute('data-liveness', 'live');
      expect(pill).not.toHaveTextContent('first values coming');
      const tile = await tileOf('Light');
      expect(tile).toHaveTextContent('sensor failed');
      expect(tile).not.toHaveTextContent(/on at/);
    });

    it('is not called silent for the values its sensor left behind', async () => {
      server.devices = [lamp()];
      server.live = {
        deviceId: 'lamp-1',
        pending: null,
        metrics: { temperature: { value: 24, measuredAt: ago(42), state: 'offline' } },
        outputs: dark,
        setpoints: null,
      } as never;
      onePlace(overviewOf({ deviceIds: ['lamp-1'], values: values(42), setpoints: [], targets: null }));
      draw();

      expect(await screen.findByRole('link', { name: /^Sensor failed.*light.stays.off$/ })).toBeInTheDocument();
      expect(document.querySelector('[data-liveness]')).toHaveAttribute('data-liveness', 'live');
      expect(screen.queryByText(/has not reported since/)).not.toBeInTheDocument();
    });

    it('is named beside a controller, and says nothing where the place is dark for germination', () => {
      const t = i18next.t.bind(i18next);
      const now = DateTime.now();
      const unmeasured = { percent: 0, measuredAt: ago(0.2), state: 'live' as const, unmeasured: true as const };
      const here = [fridge(), lamp()];
      const lit = [{ device: lamp(), level: unmeasured }];
      const place = { values: values(), setpoints, deviceIds: ['device-1', 'lamp-1'], openAlerts: [], leadId: 'device-1', quiet: null };

      const status = statusOf({ ...place, failedLamp: failedLampOf(lit, fridge(), here, now) }, now);
      expect(statusText(t, status, now, null)).toBe('Lamp module · Sensor failed · light stays off');
      const germinating = fridge({ control: { running: true, drying: false, mode: 'germination', energySaving: false } as never });
      expect(failedLampOf(lit, germinating, here, now)).toBeNull();
      // One that measures and is off by its schedule has not failed.
      expect(failedLampOf([{ device: lamp(), level: { percent: 0, measuredAt: ago(0.2), state: 'live' } }], fridge(), here, now)).toBeNull();
    });
  });

  /**
   * A Plantalytix Socket without a sensor sends 0 °C and 0 %, which the server drops as no reading. On its timer it needs
   * none: no fault is claimed, and no first values are promised that never come.
   */
  describe('with a Plantalytix Socket that measures nothing', () => {
    const socket = (workmode: string): Device =>
      fridge({
        id: 'plug-1',
        type: 'plug',
        name: null,
        control: null,
        configuration: { workmode, usedaynight: false, timer: { timeframes: [] } } as never,
      });
    const sends = (relay: number, metrics: Record<string, unknown> = {}, minutes = 0.2) => {
      server.live = {
        deviceId: 'plug-1',
        pending: null,
        metrics,
        outputs: { relais: { value: relay, measuredAt: ago(minutes), state: minutes < 2 ? 'live' : 'stale' } },
        setpoints: null,
      } as never;
    };
    const drawn = (workmode: string, read: ReturnType<typeof values> = []) => {
      server.devices = [socket(workmode)];
      onePlace(overviewOf({ deviceIds: ['plug-1'], values: read, setpoints: [], targets: null }));
      draw();
    };
    const pill = () => document.querySelector('[data-liveness]');

    it('is online and set to its timer, with nothing wrong and nothing to wait for', async () => {
      sends(1);
      drawn('timer');

      const sentence = await screen.findByText('Plantalytix Socket: Timer');
      expect(sentence.closest('[data-tone="warn"]')).toBeNull();
      expect(pill()).toHaveAttribute('data-liveness', 'live');
      expect(pill()).not.toHaveTextContent('first values coming');
      expect(screen.queryByText(/Readings arriving|No sensor reading|Waiting for/)).not.toBeInTheDocument();
    });

    it('promises no first values either once its last word is a few minutes old', async () => {
      sends(0, {}, 5);
      drawn('timer');

      await screen.findByText('Plantalytix Socket: Timer');
      expect(pill()).not.toHaveTextContent('first values coming');
    });

    it.each([
      [0, /^No sensor reading.*stays.off$/],
      [1, /^No sensor reading.*all.the.same$/],
    ])('says that it switches without its reading, and what its relay does (%i)', async (relay, said) => {
      sends(relay);
      drawn('heater');

      const sentence = await screen.findByRole('link', { name: said });
      expect(sentence).toHaveAttribute('data-tone', 'warn');
      expect(sentence).toHaveAttribute('href', '/devices/plug-1');
    });

    it('reads a server that still passes on its 0 °C and 0 %, and one that measures, as it did', async () => {
      const at = { measuredAt: ago(0.2), state: 'live' as const };
      sends(1, { temperature: { ...at, value: 0 }, humidity: { ...at, value: 0 } });
      drawn('timer', values());

      expect(await screen.findByText(/^Readings arriving/)).toBeInTheDocument();
      expect(screen.queryByText(/No sensor reading/)).not.toBeInTheDocument();
    });
  });

  /** Regulation switched off is said once as a sentence, over the readings; the card of targets under it names the state and does not repeat it. */
  it('says once that control is off and that no targets are held, and names the state where the targets would stand', async () => {
    server.devices = [fridge({ control: { running: false, drying: false, mode: 'standard', energySaving: false } as never })];
    onePlace(overviewOf({ setpoints: [], targets: null }));
    draw();

    expect(await screen.findByText(/^Control off: the device holds no targets/)).toBeInTheDocument();
    expect(screen.getByText('Control off')).toBeInTheDocument();
    expect(screen.queryByText(/holds no targets right now/)).not.toBeInTheDocument();
  });

  /** A device that went quiet with its control off does not go on holding the last targets, and the card says what it was left on. */
  it('says of a silent device whose control was off that it was off, and keeps "Control off" on the targets', async () => {
    server.devices = [
      fridge({
        control: { running: false, drying: false, mode: 'standard', energySaving: false } as never,
        state: { lastSeenAt: ago(42), hardware: {}, maintenanceUntil: null } as never,
      }),
    ];
    onePlace(overviewOf({ values: values(42), setpoints: [], targets: null }));
    draw();

    const box = (await screen.findByRole('heading', { name: /^The device has not reported since/ })).closest('section')!;
    expect(box).toHaveTextContent('Control was off when it last reported.');
    expect(box).not.toHaveTextContent('keeps holding the last targets');
    expect(screen.getByRole('heading', { name: 'Targets' }).closest('section')).toHaveTextContent('Control off');
  });

  /** Switched off after the device went quiet, it never heard it: Start says what Steuerung says, not that it was off. */
  it('says of a switch-off a silent device was never handed that it is saved and not with the device yet', async () => {
    server.devices = [
      fridge({
        control: { running: false, drying: false, mode: 'standard', energySaving: false } as never,
        state: { lastSeenAt: ago(42), hardware: {}, maintenanceUntil: null } as never,
      }),
    ];
    server.live = { ...server.live, pending: { since: ago(42), settings: [{ field: 'workmode', held: 'small', savedAt: ago(40) }] } } as never;
    onePlace(overviewOf({ values: values(42), setpoints: [], targets: null }));
    draw();

    const box = (await screen.findByRole('heading', { name: /^The device has not reported since/ })).closest('section')!;
    await waitFor(() => expect(box).toHaveTextContent(`Control off saved at ${hhmm(ago(40))}, not with the device yet`));
    expect(box).not.toHaveTextContent('Control was off when it last reported.');
    // The card under it said "Control off" of a device the box says still regulates.
    const card = screen.getByRole('heading', { name: 'Targets' }).closest('section')!;
    expect(card).toHaveTextContent('Control off saved, not with the device yet');
    expect(card).not.toHaveTextContent(/Control off(?! saved)/);
  });

  /** An offline fan's card read "Change targets and light", and its box that it held the last targets. */
  it('keeps an offline fan´s card its own title, and says it runs on its last settings', async () => {
    server.devices = [
      fridge({
        type: 'fan',
        name: 'Air fan',
        configuration: { mode: 0, day: { fixed_speed: 70 }, night: { fixed_speed: 40 } } as never,
        control: null,
        state: { lastSeenAt: ago(42), hardware: {}, maintenanceUntil: null } as never,
      } as never),
    ];
    onePlace(overviewOf({ values: values(42), setpoints: [], targets: null as never }));
    draw();

    const box = (await screen.findByRole('heading', { name: /^The device has not reported since/ })).closest('section')!;
    expect(box).toHaveTextContent('It keeps running on its last settings.');
    expect(screen.getByRole('heading', { name: 'Speed' }).closest('section')).toHaveTextContent(/^SpeedChange ›: SpeedDay 70 % · Night 40 %/);
    expect(screen.queryByRole('heading', { name: 'Targets' })).not.toBeInTheDocument();
  });

  /**
   * Switched on after the device went quiet with its control off: it still holds no targets, as it last reported. The
   * box said it went on regulating with its last targets, and nothing named the switch that waits for it.
   */
  it('says of a switch-on a silent device was never handed that it is saved, and that control is still off at the device', async () => {
    server.devices = [
      fridge({
        control: { running: true, drying: false, mode: 'standard', energySaving: false } as never,
        state: { lastSeenAt: ago(42), hardware: {}, maintenanceUntil: null } as never,
      }),
    ];
    server.live = { ...server.live, pending: { since: ago(42), settings: [{ field: 'workmode', held: 'off', savedAt: ago(10) }] } } as never;
    onePlace(overviewOf({ values: values(42) }));
    draw();

    const box = (await screen.findByRole('heading', { name: /^The device has not reported since/ })).closest('section')!;
    await waitFor(() => expect(box).toHaveTextContent(`Control on saved at ${hhmm(ago(10))}, not with the device yet`));
    expect(box).not.toHaveTextContent('keeps holding the last targets');
  });

  /** A switch-off the silent device was not handed is not said in Zuletzt as a regulation that is off. */
  it('says a stored switch-off in Zuletzt as stored, not as regulation off', async () => {
    server.devices = [
      fridge({
        control: { running: false, drying: false, mode: 'standard', energySaving: false } as never,
        state: { lastSeenAt: ago(42), hardware: {}, maintenanceUntil: null } as never,
      }),
    ];
    server.live = { ...server.live, pending: { since: ago(42), settings: [{ field: 'workmode', held: 'small', savedAt: ago(40) }] } } as never;
    onePlace(overviewOf({ values: values(42), setpoints: [], targets: null, events: [{ kind: 'controlOff', at: ago(40), endedAt: null }] }));
    draw();

    const latest = (await screen.findByRole('heading', { name: 'Latest' })).closest('section')!;
    await waitFor(() => expect(latest).toHaveTextContent('Control off saved, not with the device yet'));
    expect(latest).not.toHaveTextContent('Control is off');
    // Under the line's stamp the time is said once: "17:12 Regelung aus gespeichert um 17:12" said it twice.
    expect(latest.textContent?.split(hhmm(ago(40)))).toHaveLength(2);
  });

  /** Regulation off is never hidden behind maintenance: it is what the place is while the window runs, and after it. */
  it('says control is off before maintenance', async () => {
    server.devices = [
      fridge({
        control: { running: false, drying: false, mode: 'standard', energySaving: false } as never,
        state: { lastSeenAt: ago(0), hardware: {}, maintenanceUntil: ago(-10) } as never,
      }),
    ];
    onePlace(overviewOf({ setpoints: [], targets: null }));
    draw();

    const sentence = (await screen.findByText(/^Control off: the device holds no targets/)).closest('[data-tone]')!;
    expect(sentence).toHaveAttribute('data-tone', 'warn');
    expect(sentence).not.toHaveTextContent('Maintenance');
  });

  /** "Alles im Ziel" in green over a tent left drying under a grow in flower denied what the tent was doing. */
  it('says a work mode the grow´s phase contradicts in the status, once, leading to Control', async () => {
    server.devices = [fridge({ control: { running: true, drying: true, mode: 'standard', energySaving: false } as never })];
    onePlace(overviewOf({ grows: [growOf()] }), true);
    draw();

    const sentence = await screen.findByRole('link', { name: 'The device is drying, the grow is in the Flower phase' });
    expect(sentence).toHaveAttribute('href', '/control?space=space-1');
    expect(sentence).toHaveAttribute('data-tone', 'warn');
    expect(screen.queryByText('All on target.')).not.toBeInTheDocument();
    // Said in the status, the mode is not said again under it (the targets' table names what drying holds).
    expect(screen.queryAllByText('Drying').filter(one => one.closest('p'))).toHaveLength(0);
  });

  /** After a status that is not an alert's own sentence, what is open is said in words - never a lone "+3" - and in red where one is critical. */
  it('says during maintenance how many alerts stand open, in words and in the alarm´s colour, and leaves the warning´s ground to the control', async () => {
    server.devices = [fridge({ state: { lastSeenAt: ago(0), hardware: {}, maintenanceUntil: ago(-10) } as never })];
    const alert = { kind: 'threshold', startedAt: ago(20), value: 31, metric: 'temperature', name: 'Too warm' };
    onePlace(
      overviewOf({
        openAlerts: [
          { alertId: 'alert-1', severity: 'warning', ...alert },
          { alertId: 'alert-2', severity: 'critical', ...alert, name: 'Too hot' },
          { alertId: 'alert-3', severity: 'warning', ...alert, name: 'Mould watch' },
        ] as never,
      }),
    );
    draw();

    const said = await screen.findByText(reading('3 alerts open, 1 critical'));
    expect(said).toHaveAttribute('data-tone', 'alarm');
    const sentence = said.closest('[data-tone="quiet"]')!;
    // Maintenance itself is the control's to say, further down: the sentence says what stands open behind it, and that
    // the red it is drawn in is a critical one's.
    expect(sentence).toHaveTextContent(/^3 alerts open, 1 critical$/);
    expect(sentence).not.toHaveTextContent('+3');
    // What stands open is what the sentence leads to; the window is ended at its own control.
    expect(sentence).toHaveAttribute('href', '/alerts');
    // While maintenance pauses the alarms, that none would reach anybody is not a second warning beside it.
    expect(screen.queryByText('Alarms do not reach you')).not.toBeInTheDocument();
  });

  /** Silence is the box's and the pill's to say: the sentence beside them says what else stands open, and nothing more. */
  it('says of a silent place only what alerts stand open beside the box that says it is silent', async () => {
    server.devices = [fridge({ state: { lastSeenAt: ago(42), hardware: {}, maintenanceUntil: null } as never })];
    const alert = { kind: 'threshold', severity: 'warning', startedAt: ago(50), value: 31, metric: 'temperature', name: 'Too warm' };
    onePlace(overviewOf({ values: values(42), openAlerts: [{ alertId: 'alert-1', ...alert }] as never }));
    draw();

    const sentence = await screen.findByRole('link', { name: '1 alert open' });
    expect(sentence).toHaveAttribute('href', '/alerts');
    expect(sentence).toHaveAttribute('data-tone', 'warn');
  });

  it('says a device heard long ago, whose values have left the live read, is offline since it was last heard', async () => {
    server.devices = [fridge({ state: { lastSeenAt: ago(40 * 1440), hardware: {}, maintenanceUntil: null } as never })];
    onePlace(overviewOf({ values: [] }));
    draw();

    expect(await screen.findByText('offline')).toBeInTheDocument();
    expect(screen.queryByText('waiting for first values')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /^The device has not reported since/ })).toBeInTheDocument();
  });

  it('says whose place it is to somebody let into it, what they may do, and who can change the targets', async () => {
    server.youMay = 'log';
    onePlace(overviewOf({ grows: [growOf()], people: [{ id: THE_HOST, handle: 'host' }] }), true);
    // A step of the plan is not sent to somebody who may not confirm it; were it, it is not theirs to settle.
    server.tasks = [
      due('task-1', 'water', 'Water', { type: 'grow', id: 'grow-1' }),
      { ...due('step-1', 'chore', 'Late flower', { type: 'space', id: 'space-1' }), source: 'plan_step' },
    ];
    draw();

    // Whose place it is leads to who else is here, which is where a member leaves; a reader who may change
    // nothing about the place has no menu beside its name.
    expect(await screen.findByRole('link', { name: 'by @host, see the members' })).toHaveAttribute('href', '/spaces/space-1/members');
    expect(screen.getByText('you can log')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /^Edit place/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^More about/ })).not.toBeInTheDocument();
    // What a member may do is there: the watering is theirs to enter.
    expect(await screen.findByRole('button', { name: 'Log: Water' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Confirm/ })).not.toBeInTheDocument();
    // What they may not is absent rather than refused: the targets are read, not opened.
    const targets = screen.getByRole('heading', { name: 'Targets' }).closest('section')!;
    expect(targets).toHaveTextContent('Daynow25 °C60 %900 ppmNight21 °C55 %—');
    expect(targets).toHaveTextContent('Light06:00–18:00 · 12 h');
    expect(targets).toHaveTextContent('Whoever manages Fridge 1 can change them.');
    expect(within(targets).queryByRole('link')).not.toBeInTheDocument();
    expect(within(screen.getByRole('heading', { name: 'Alarms' }).closest('section')!).queryByRole('link')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Maintenance/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /What grows/ })).not.toBeInTheDocument();
  });

  it('lists nothing as due to somebody who may only look, who could settle none of it', async () => {
    server.youMay = 'view';
    onePlace(overviewOf({ grows: [growOf()] }), true);
    const grow = { type: 'grow' as const, id: 'grow-1' };
    server.tasks = [due('task-1', 'water', 'Water', grow), due('task-2', 'chore', 'Clean', { type: 'space', id: 'space-1' })];
    draw();

    expect(await screen.findByRole('heading', { level: 1, name: 'Fridge 1' })).toBeInTheDocument();
    await waitFor(() => expect(server.calls).toEqual(expect.arrayContaining(['GET /tasks', 'GET /grows'])));
    expect(screen.queryByRole('heading', { name: 'Today' })).not.toBeInTheDocument();
  });

  it('shows the demo what there is to see, says that nothing is saved, and offers an account', async () => {
    who.demo = true;
    onePlace(
      overviewOf({
        cameras: [camera()],
        grows: [growOf()],
        entries: [entry('entry-1', { kind: 'water', text: null, authorId: 'user-9', growId: 'grow-1', values: { kind: 'water' } as never })],
      }),
      true,
    );
    server.tasks = [due('task-1', 'water', 'Water', { type: 'grow', id: 'grow-1' })];
    draw();

    expect(await screen.findByText('Demo · try anything, nothing is saved')).toBeInTheDocument();
    expect(await screen.findByRole('img', { name: 'Fridge 1: the newest picture' })).toBeInTheDocument();
    // A line says what was done, not who did it.
    expect(screen.getByRole('heading', { name: 'Latest' }).closest('section')).toHaveTextContent('Watered: Watered');
    // The demo has no account and so no zone of one: the hours are the reader's own.
    expect(screen.getByRole('heading', { name: 'Targets' }).closest('section')).toHaveTextContent(/Light\d\d:00–\d\d:00/);
    // The place's forms are there to look at - the menu leads to them -, but nothing to tick, for no list is asked
    // for, no place to add, which is an account's, and nobody to ask for a change.
    expect(screen.queryByRole('heading', { name: 'Today' })).not.toBeInTheDocument();
    expect(server.calls).not.toContain('GET /tasks');
    expect(screen.getByRole('button', { name: /^More about/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '+ Add a place' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Whoever manages/)).not.toBeInTheDocument();
    // The demo has no account to read.
    expect(server.calls).not.toContain('GET /me');

    fireEvent.click(screen.getByRole('button', { name: 'Create an account' }));
    await waitFor(() => expect(session.logOut).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('elsewhere')).toBeInTheDocument();
  });

  it('heads a diary kept by hand with the place´s name too, the grow´s row with its newest photo, and offers a device under it', async () => {
    onePlace(
      overviewOf({
        name: 'Balcony',
        kind: 'balcony',
        deviceIds: [],
        values: [],
        setpoints: [],
        targets: null,
        grows: [growOf({ name: 'Balcony autos' })],
        entries: [
          entry('entry-1', {
            kind: 'photo',
            text: null,
            growId: 'grow-1',
            values: { kind: 'photo' } as never,
            mediaIds: ['photo-1'],
            occurredAt: ago(26 * 60),
          }),
        ],
      }),
      true,
    );
    server.devices = [];
    draw();

    // One name per place: the head is what the header, the cards and the menu call it.
    expect(await screen.findByRole('heading', { level: 1, name: 'Balcony' })).toBeInTheDocument();
    const toGrow = (await screen.findByRole('img', { name: 'The newest photo of Balcony autos' })).closest('a')!;
    expect(toGrow).toHaveAttribute('href', '/grow');
    expect(toGrow).toHaveTextContent('Balcony autosDay 29 · Flower · week 3 · your photo from yesterday');
    // Nothing measures here, so nothing is judged and nothing is steered.
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.queryByText(/^Targets/)).not.toBeInTheDocument();

    const offer = screen.getByRole('heading', { name: 'With a device it measures by itself here' }).closest('section')!;
    expect(within(offer).getByRole('link', { name: 'Add a device' })).toHaveAttribute('href', '/claim');
    fireEvent.click(within(offer).getByRole('button', { name: 'No thanks' }));
    await waitFor(() => expect(server.bodies.get('PATCH /me')).toEqual({ preferences: { deviceOfferDeclined: true } }));
  });

  /** Its grow harvested, a place kept by hand showed three "Geerntet …" lines of nobody, and nothing leading on. */
  it('leads a diary kept by hand whose grow just ended to the next one, and names the plants its last lines are about', async () => {
    const cut = (id: string, plantIds: string[], minutes: number) =>
      entry(id, {
        kind: 'harvest',
        text: null,
        growId: 'grow-old',
        plantIds,
        values: { kind: 'harvest', wetWeightG: 30, dryWeightG: 6 } as never,
        occurredAt: ago(minutes),
      });
    onePlace(
      overviewOf({
        name: 'Grow tent',
        kind: 'tent',
        deviceIds: [],
        values: [],
        setpoints: [],
        targets: null,
        grows: [],
        entries: [cut('cut-3', [], 1), cut('cut-2', ['plant-2'], 2), cut('cut-1', ['plant-1'], 3)],
      }),
      true,
    );
    server.devices = [];
    // The ended grow's plants, which the place no longer lists: they are read from the grow.
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
        new URL(String(input), 'http://localhost').pathname.endsWith('/grows/grow-old/plants')
          ? Promise.resolve(
              new Response(
                JSON.stringify({
                  items: [
                    { id: 'plant-1', growId: 'grow-old', label: 'OG Kush 1' },
                    { id: 'plant-2', growId: 'grow-old', label: 'OG Kush 2' },
                  ],
                  nextCursor: null,
                }),
                { headers: { 'Content-Type': 'application/json' } },
              ),
            )
          : fetchStub(input, init),
      ),
    );
    draw();

    const latest = (await screen.findByRole('heading', { name: 'Latest' })).closest('section')!;
    await waitFor(() => expect(latest).toHaveTextContent('dry 6 g · OG Kush 2'));
    expect(latest).toHaveTextContent('dry 6 g · OG Kush 1');
    const offer = (await screen.findByRole('heading', { name: 'What grows here?' })).closest('section')!;
    expect(offer).toHaveTextContent('With a grow you keep your diary here');
    expect(within(offer).getByRole('button', { name: 'Start a grow' })).toBeInTheDocument();
  });

  it('draws a grow that stands in no place as Start, from the home´s own card', async () => {
    server.me = meOf(true);
    server.home = homeOf(
      [
        cardOf({
          spaceId: null,
          name: 'Windowsill',
          kind: null,
          deviceIds: [],
          values: [],
          setpoints: [],
          grow: growOf({ name: 'Windowsill' }),
          entries: [entry('entry-1', { text: 'Repotted', growId: 'grow-1', spaceId: null })],
        }),
      ],
      true,
    );
    // A grow standing nowhere is its owner's alone, and so is what is due on it.
    server.grows = [standing(null, { ownerId: YOU, name: 'Windowsill' })];
    server.tasks = [due('task-1', 'water', 'Water', { type: 'grow', id: 'grow-1' })];
    draw();

    expect(await screen.findByRole('heading', { level: 1, name: 'Windowsill' })).toBeInTheDocument();
    expect(screen.getByText('Flower · week 3').closest('a')).toHaveAttribute('href', '/grow');
    expect(screen.getByRole('heading', { name: 'Latest' }).closest('section')).toHaveTextContent('Repotted');
    fireEvent.click(await screen.findByRole('button', { name: 'Log: Water' }));
    expect(log.openSheet).toHaveBeenCalledWith({ growId: 'grow-1', spaceId: null, kind: 'water', taskId: expect.any(String) });
  });

  it('says a place the reader was taken out of cannot be opened, and offers the way home rather than a retry', async () => {
    server.home = homeOf([cardOf(), cardOf({ spaceId: 'space-2', name: 'Tent 2' })]);
    draw('/spaces/space-9');

    expect(await screen.findByText('This place cannot be opened.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Home' })).toHaveAttribute('href', '/');
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('says the same of somebody else´s place that was removed, whose own read still answers', async () => {
    server.home = homeOf([cardOf(), cardOf({ spaceId: 'space-2', name: 'Tent 2' })]);
    server.overviews.set('space-9', overviewOf({ spaceId: 'space-9', name: 'Removed tent', deviceIds: [] }));
    draw('/spaces/space-9');

    expect(await screen.findByRole('heading', { level: 1, name: 'Place' })).toBeInTheDocument();
    expect(screen.getByText('This place cannot be opened.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Home' })).toHaveAttribute('href', '/');
    expect(screen.queryByText('Removed tent')).not.toBeInTheDocument();
  });

  /** Nobody took the owner out of a place they removed themselves: its address says that it has ended, as Verlauf and Steuerung do. */
  it('says of a place of one´s own that it has ended - an administrator´s too - and still draws a customer´s', async () => {
    who.admin = true;
    server.home = homeOf([cardOf(), cardOf({ spaceId: 'space-2', name: 'Tent 2' })]);
    server.overviews.set('space-9', overviewOf({ spaceId: 'space-9', name: 'Removed tent', deviceIds: [] }));
    server.overviews.set('space-7', overviewOf({ spaceId: 'space-7', name: 'A customer´s tent', deviceIds: [] }));
    server.ended = [spaceWhere('own', { id: 'space-9', name: 'Removed tent', archivedAt: '2026-05-01T00:00:00.000Z' })];
    const { unmount } = draw('/spaces/space-9');

    expect(await screen.findByText(/The place Removed tent no longer exists/)).toBeInTheDocument();
    expect(screen.queryByText('This place cannot be opened.')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Home' })).toHaveAttribute('href', '/');
    unmount();

    draw('/spaces/space-7');
    expect(await screen.findByRole('heading', { level: 1, name: 'A customer´s tent' })).toBeInTheDocument();
  });
});

describe('Start with several places', () => {
  const tent = () =>
    cardOf({
      spaceId: 'space-2',
      name: 'Tent 2',
      kind: 'tent',
      roomId: 'room-1',
      deviceIds: ['device-2'],
      values: values().map(value => (value.metric === 'humidity' ? { ...value, value: 72 } : value)),
      grow: growOf({ growId: 'grow-2', name: 'Autumn cuttings', dayNumber: 9, stage: 'vegetative' }),
      latestStill: { mediaId: 'still-2', cameraId: 'cam-2', capturedAt: ago(4), lightOff: false },
    });

  beforeEach(() => {
    server.me = meOf(true);
    server.devices = [fridge(), fridge({ id: 'device-2', type: 'controller', spaceId: 'space-2' })];
    server.spaces = [
      spaceWhere('own'),
      spaceWhere('own', { id: 'space-2', name: 'Tent 2', roomId: 'room-1' }),
      spaceWhere('own', { id: 'room-1', name: 'Cellar', kind: 'room' }),
    ];
    server.home = homeOf([cardOf(), tent()], true);
    server.grows = [standing('space-2', { id: 'grow-2', name: 'Autumn cuttings' })];
    server.tasks = [due('task-2', 'water', 'Water', { type: 'grow', id: 'grow-2' })];
    server.overviews.set('space-1', overviewOf());
    server.overviews.set('space-2', overviewOf({ spaceId: 'space-2', name: 'Tent 2', deviceIds: ['device-2'] }));
  });

  it('is a card per place under its room, the one that needs a person first, each opening that place´s Start', async () => {
    draw();

    expect(await screen.findByRole('heading', { level: 1, name: 'Home' })).toBeInTheDocument();
    const room = await screen.findByRole('region', { name: 'Cellar' });
    const cards = screen.getAllByRole('link').filter(link => link.getAttribute('href')?.startsWith('/spaces/'));
    expect(cards.map(card => card.getAttribute('href'))).toEqual(['/spaces/space-2', '/spaces/space-1']);
    expect(within(room).getByRole('link')).toBe(cards[0]);

    // As master's Home card: the readings as big figures with their names - CO₂ where the place measures it -, the one
    // that asks says what is wrong in the sentence of its own Start, the one that is fine says only that; the lamp in
    // a line, the grow under it beside the camera's newest picture, and that something is due there, which "Today" lists
    // further down a phone's page.
    await waitFor(() =>
      expect(cards[0]).toHaveTextContent(
        /^Tent 2off target25.1 °CTemperature72 %Humidity1.03 kPaVPD880 ppmCO₂65 %LightHumidity 12 % too highLight on until \d\d:\d\d · Heater off · Dehumidifier running · CO₂ valve closedTemperature · 24 hHumidity · 24 hAutumn cuttings · Day 9 · VegPicture from \d\d:\d\d1 task due$/,
      ),
    );
    // The figure off its target is drawn so.
    expect(within(cards[0]).getByText('72').closest('[data-tone]')).toHaveAttribute('data-tone', 'off');
    // The picture is small at the card's foot, never in its head, where it pushed the name out of line with the others';
    // the words beside it say it, so the link's name stays the place's.
    const picture = cards[0].querySelector('img');
    expect(picture?.getAttribute('src')).toContain('still-2');
    expect(picture).toHaveAttribute('alt', '');
    expect(picture?.closest('span')).toHaveTextContent(/Picture from/);
    // A place without a camera has no picture and says nothing of one.
    expect(cards[1].querySelector('img')).toBeNull();
    expect(cards[1]).toHaveTextContent(
      /^Fridge 1on target25.1 °CTemperature61 %Humidity1.03 kPaVPD880 ppmCO₂65 %LightLight on until \d\d:\d\d · Compressor running · Heater off · CO₂ valve closed/,
    );
    expect(cards[1]).not.toHaveTextContent('due');
    // A place in no room that follows a room´s cards is set off from them by saying so.
    expect(screen.getByRole('region', { name: 'In no room' })).toContainElement(cards[1]);
  });

  /**
   * From a desktop's width each card carries its place's last day as two small curves, which is one read per place that
   * Start made for nothing before (Chris, 2026-12-22, taking the look as built): the read a place's own Start and
   * Verlauf open on, and only where the curves are drawn.
   */
  it('draws the last day on a card from 1100 px, and reads it only there', async () => {
    const asked = () => server.calls.filter(call => call.endsWith('/timeline'));
    const windowOf = (width: number) =>
      vi.stubGlobal('matchMedia', (query: string) => ({
        matches: width >= Number(/min-width: (\d+)px/.exec(query)?.[1]),
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }));

    // A tablet beside the rail: one column of cards, as short as a phone's.
    windowOf(1099);
    const narrow = draw();
    expect(await screen.findByText(/Dehumidifier running/)).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: /over the last 24 hours/ })).not.toBeInTheDocument();
    expect(asked()).toEqual([]);
    narrow.unmount();

    windowOf(1100);
    draw();
    const card = (await screen.findByText(/Dehumidifier running/)).closest('a')!;
    await waitFor(() =>
      expect(
        within(card)
          .getAllByRole('img')
          .map(curve => curve.getAttribute('aria-label')),
      ).toEqual([expect.stringMatching(/^Temperature over the last 24 hours/), expect.stringMatching(/^Humidity over the last 24 hours/)]),
    );
    expect(asked()).toEqual(['GET /spaces/space-2/timeline', 'GET /spaces/space-1/timeline']);
  });

  /** A record of two hours stood under "24 h": the curve begins where the record does, and its caption says since when, as its tile does. */
  it('says since when under the curve of a record younger than a day', async () => {
    const young = (from: number) => Array.from({ length: 12 }, (_, index) => ({ measuredAt: ago(120 - index * 10), value: from + (index % 2) }));
    server.timeline = {
      spaceId: 'space-2',
      range: '24h',
      startsAt: ago(24 * 60),
      endsAt: ago(0),
      panels: [
        { metric: 'temperature', points: young(24), targets: [] },
        { metric: 'humidity', points: young(60), targets: [] },
      ],
      nights: [],
      transitions: [],
    } as unknown as SpaceTimeline;
    draw();

    const card = (await screen.findByText(/Dehumidifier running/)).closest('a')!;
    await waitFor(() => expect(card).toHaveTextContent(`Temperature · since ${hhmm(ago(120))}Humidity · since ${hhmm(ago(120))}`));
    expect(card).not.toHaveTextContent('24 h');
    // A reader who hears the curve is told the same reach as the one who sees its caption.
    expect(within(card).getAllByRole('img')[0]).toHaveAccessibleName(new RegExp(`^Temperature since ${hhmm(ago(120))}, between `));
  });

  /** In the order every page leads with them: the card's answer carries the newer, the mothers have stood there longer. */
  it('names both grows on the card of a place that holds two, the one standing there longest first', async () => {
    const here = (hoursAgo: number) => ({
      endedAt: null,
      placements: [{ spaceId: 'space-2', startedAt: ago(hoursAgo), endedAt: null }],
      summary: { locations: [{ spaceId: 'space-2' }] },
    });
    server.grows = [
      standing('space-2', { id: 'grow-2', name: 'Autumn cuttings', ...here(9 * 24) }),
      standing('space-2', { id: 'grow-3', name: 'Mothers', ...here(90 * 24) }),
    ];
    draw();

    const card = () => screen.getAllByRole('link').find(link => link.getAttribute('href') === '/spaces/space-2');
    await waitFor(() => expect(card()).toHaveTextContent('Mothers, Autumn cuttings'));
  });

  /** As the grow's own row and page say it: "Flower" alone read as if every plant here flowered. */
  it('names a split by the plants in the stage at its head, and says of plants all cut that they are', async () => {
    const split = growOf({
      growId: 'grow-2',
      name: 'Autumn cuttings',
      dayNumber: 9,
      plantCount: 3,
      standingCount: 3,
      allCut: false,
      stageGroups: [
        { stage: 'flowering', plantCount: 1 },
        { stage: 'vegetative', plantCount: 2 },
      ],
    });
    server.home = homeOf([cardOf({ grow: growOf({ plantCount: 2, standingCount: 0, allCut: true }) }), { ...tent(), grow: split }], true);
    draw();

    const card = (spaceId: string) => screen.getAllByRole('link').find(link => link.getAttribute('href') === `/spaces/${spaceId}`);
    await waitFor(() => expect(card('space-2')).toHaveTextContent('Autumn cuttings · Day 9 · Flower · 1 of 3 plants'));
    expect(card('space-1')).toHaveTextContent('Every plant harvested');
  });

  it('says of a grow on a card whose it is where that is somebody else, beside its name where the place holds two', async () => {
    const here = { endedAt: null, summary: { locations: [{ spaceId: 'space-2' }] } };
    const theirs = standing('space-2', { id: 'grow-2', name: 'Autumn cuttings', owner: { id: 'user-guest', handle: 'lea' }, ...here });
    server.grows = [theirs];
    const { unmount } = draw();
    const card = () => screen.getAllByRole('link').find(link => link.getAttribute('href') === '/spaces/space-2');
    await waitFor(() => expect(card()).toHaveTextContent('Autumn cuttings · Day 9 · Veg · by @lea'));

    unmount();
    server.grows = [theirs, standing('space-2', { id: 'grow-3', name: 'Mothers', owner: null, ...here })];
    draw();
    await waitFor(() => expect(card()).toHaveTextContent(/Autumn cuttings by @lea, Mothers(?! by)|Mothers, Autumn cuttings by @lea/));
  });

  it('counts a step of the grow plan waiting for its word among what is due at a place', async () => {
    server.tasks.push({ ...due('step-1', 'custom', 'Late flower', { type: 'space', id: 'space-2' }, 10), source: 'plan_step' });
    draw();

    const card = () => screen.getAllByRole('link').find(link => link.getAttribute('href') === '/spaces/space-2');
    await waitFor(() => expect(card()).toHaveTextContent('2 tasks due'));
  });

  it('leads the address of a room, which has no Start of its own, to Start', async () => {
    draw('/spaces/room-1');

    expect(await screen.findByRole('heading', { level: 1, name: 'Home' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1, name: 'Cellar' })).not.toBeInTheDocument();
    expect(server.calls).not.toContain('GET /spaces/room-1/overview');
  });

  it('gathers what is due today across the places, each saying where and since when', async () => {
    draw();

    const today = (await screen.findByRole('heading', { name: 'Today' })).closest('section')!;
    fireEvent.click(await within(today).findByRole('button', { name: 'Log: Water' }));
    expect(within(today).getByRole('listitem')).toHaveTextContent(`WaterAutumn cuttings · Tent 2 · due since ${hhmm(ago(30))}Log`);
    expect(log.openSheet).toHaveBeenCalledWith({ growId: 'grow-2', spaceId: 'space-2', kind: 'water', taskId: expect.any(String) });
  });

  /** The pill names the state as a device's pill and Steuerung do, and "check" named nothing. */
  it('says in the pill what state a place is in, in the words a device´s pill uses', async () => {
    server.devices = [
      fridge({ state: { lastSeenAt: ago(0), hardware: {}, maintenanceUntil: ago(-10) } as never }),
      fridge({
        id: 'device-2',
        type: 'controller',
        spaceId: 'space-2',
        state: { lastSeenAt: ago(5), hardware: {}, maintenanceUntil: null } as never,
      }),
    ];
    server.home = homeOf([cardOf(), { ...tent(), values: values(5).map(value => ({ ...value, state: 'stale' as const })) }], true);
    draw();

    const pill = (spaceId: string) =>
      screen
        .getAllByRole('link')
        .find(link => link.getAttribute('href') === `/spaces/${spaceId}`)
        ?.querySelector('[data-tone]');
    await waitFor(() => expect(pill('space-1')).toHaveTextContent(/^Maintenance$/));
    expect(pill('space-2')).toHaveTextContent(/^stale$/);
    // How old its values are, as the place's own page says beside "stale".
    expect(screen.getAllByRole('link').find(link => link.getAttribute('href') === '/spaces/space-2')).toHaveTextContent(/stale.*5\smin\sago/);
    expect(screen.queryByText('check')).not.toBeInTheDocument();
    // The line beside the pill says until when, and not "Maintenance" a second time.
    const card = screen.getAllByRole('link').find(link => link.getAttribute('href') === '/spaces/space-1')!;
    expect(card.textContent?.match(/Maintenance/g)).toHaveLength(1);
    expect(card).toHaveTextContent(`until ${hhmm(ago(-10))} · control and alarms paused`);
  });

  /** The pill says "offline", and the line beside it since when - not "offline" a second time. */
  it('says a place gone quiet is offline, once, and judges none of its figures', async () => {
    server.home = homeOf([cardOf({ values: values(30) }), tent()], true);
    draw();

    // Asked for again on every look: the card is drawn anew once the rooms are known.
    const card = () => screen.getAllByRole('link').find(link => link.getAttribute('href') === '/spaces/space-1')!;
    await waitFor(() => expect(card()).toHaveTextContent(new RegExp(`^Fridge 1offline25.1 °CTemperature61 %Humidity.*since ${hhmm(ago(30))}`)));
    expect(card().querySelector('[data-tone="off"], [data-tone="good"]:not(span)')).toBeNull();
    // A mean of old values and a state nobody reports would mislead: neither is drawn.
    expect(card()).not.toHaveTextContent(/1 h avg|Compressor|Heater|valve/);
    // Its last CO₂ stands with the other figures, as old as they are; the lamp still reporting says its level as it is.
    await waitFor(() => expect(card()).toHaveTextContent(/880 ppmCO₂65 %Lightsince \d\d:\d\dLight on until \d\d:\d\d/));
    expect(within(card()).getByText('CO₂').closest('[data-age]')).toHaveAttribute('data-age', 'offline');
    expect(within(card()).getByText('Light').closest('[data-age]')).toHaveAttribute('data-age', 'live');
  });

  /** A lamp's level is a figure of its own beside the climate's, as on the old card (Chris, 2026-12-01). */
  it('says a lamp that is off as a figure "Off", not as 0 %', async () => {
    server.live = { ...server.live, outputs: { ...server.live.outputs, light: { value: 0, measuredAt: ago(0.2), state: 'live' } } };
    draw();

    const card = () => screen.getAllByRole('link').find(link => link.getAttribute('href') === '/spaces/space-1')!;
    await waitFor(() => expect(card()).toHaveTextContent('880 ppmCO₂OffLight'));
    expect(card()).not.toHaveTextContent('0 %');
  });

  it('draws a lamp gone silent as old as its last level, and says nothing of when it switches', async () => {
    server.live = { ...server.live, outputs: { ...server.live.outputs, light: { value: 65, measuredAt: ago(30), state: 'offline' } } };
    draw();

    const card = () => screen.getAllByRole('link').find(link => link.getAttribute('href') === '/spaces/space-1')!;
    await waitFor(() => expect(card()).toHaveTextContent('880 ppmCO₂65 %Light'));
    expect(within(card()).getByText('Light').closest('[data-age]')).toHaveAttribute('data-age', 'offline');
    expect(within(card()).getByText('Temperature').closest('[data-age]')).toHaveAttribute('data-age', 'live');
    expect(card()).not.toHaveTextContent(/Light (on|off) until/);
  });

  it('gives each lamp of a place a figure of its own, named', async () => {
    server.devices = [
      fridge(),
      fridge({ id: 'lamp-1', type: 'light', name: null, configuration: { day: 6 * 3600, night: 21 * 3600, limit: 100 } as never, control: null }),
      fridge({ id: 'device-2', type: 'controller', spaceId: 'space-2' }),
    ];
    server.home = homeOf([cardOf({ deviceIds: ['device-1', 'lamp-1'] }), tent()], true);
    draw();

    const card = () => screen.getAllByRole('link').find(link => link.getAttribute('href') === '/spaces/space-1')!;
    await waitFor(() => expect(card()).toHaveTextContent('880 ppmCO₂65 %Light · Fridge module65 %Light · Lamp module'));
    expect(card()).toHaveTextContent(/Light · Fridge module on until \d\d:\d\d · Light · Lamp module on until \d\d:\d\d/);
  });

  it('draws no light figure, nor room for one, where no lamp reports', async () => {
    const { light: _light, ...outputs } = server.live.outputs;
    server.live = { ...server.live, outputs };
    draw();

    const card = () => screen.getAllByRole('link').find(link => link.getAttribute('href') === '/spaces/space-1')!;
    await waitFor(() => expect(card()).toHaveTextContent(/^Fridge 1on target25.1 °CTemperature61 %Humidity1.03 kPaVPD880 ppmCO₂Compressor running/));
    expect(card()).not.toHaveTextContent('Light');
  });

  /** A socket's figures stay under its own name (Chris): the card's are its climate device's, as on the place's Start. */
  it('says no CO₂ on a card whose climate device measures none, though a socket beside it does', async () => {
    server.devices = [
      fridge(),
      fridge({ id: 'device-2', type: 'controller', spaceId: 'space-2' }),
      fridge({ id: 'plug-2', type: 'plug', spaceId: 'space-2' }),
    ];
    const climate = values().filter(value => value.metric !== 'co2');
    server.home = homeOf(
      [
        cardOf(),
        {
          ...tent(),
          deviceIds: ['device-2', 'plug-2'],
          values: [...climate, { metric: 'co2', value: 1043, measuredAt: ago(0.2), state: 'live' }],
          climates: [{ deviceId: 'device-2', values: climate, setpoints }],
        } as never,
      ],
      true,
    );
    draw();

    const card = () => screen.getAllByRole('link').find(link => link.getAttribute('href') === '/spaces/space-2')!;
    await waitFor(() => expect(card()).toHaveTextContent('1.03 kPaVPD'));
    expect(card()).not.toHaveTextContent(/ppm|1043/);
  });

  /** Master's card (Chris, 2026-11-26): each figure's last hour under its name, without the unit the figure has. */
  it('says each figure´s last hour under its name, and what the hardware does after the lamps', async () => {
    server.means = { temperature: 24.96, humidity: 60.4, vpd: 1.01, co2: 905 };
    draw();

    const card = () => screen.getAllByRole('link').find(link => link.getAttribute('href') === '/spaces/space-1')!;
    await waitFor(() => expect(card()).toHaveTextContent('25.1 °CTemperature1 h avg 25.0average of the last hour 25.0 °C'));
    expect(card()).toHaveTextContent('61 %Humidity1 h avg 60average of the last hour 60 %');
    expect(card()).toHaveTextContent('1.03 kPaVPD1 h avg 1.01');
    expect(card()).toHaveTextContent('880 ppmCO₂1 h avg 905');
    await waitFor(() => expect(card()).toHaveTextContent(/65 %LightLight on until \d\d:\d\d · Compressor running · Heater off · CO₂ valve closed/));
    expect(server.calls).toContain('GET /devices/device-1/series');
  });

  it('opens a grow that stands in no place at the grow, because there is no place to open', async () => {
    server.home = homeOf(
      [
        cardOf(),
        cardOf({ spaceId: null, name: 'Windowsill', kind: null, deviceIds: [], values: [], setpoints: [], grow: growOf({ name: 'Windowsill' }) }),
      ],
      true,
    );
    draw();

    expect(await screen.findByRole('link', { name: /^Windowsill/ })).toHaveAttribute('href', '/grows/grow-1');
    expect(screen.getByRole('link', { name: /^Windowsill/ })).toHaveTextContent('No fixed place · Day 29 · Flower');
  });

  it('adds a place from under the cards', async () => {
    draw();

    fireEvent.click(await screen.findByRole('button', { name: '+ Add a place' }));
    expect(await screen.findByRole('dialog', { name: 'Add a place' })).toBeInTheDocument();
  });

  it('draws a place at its own address with the way back to the cards', async () => {
    draw('/spaces/space-2');

    expect(await screen.findByRole('heading', { level: 1, name: 'Tent 2' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Home' })).toHaveAttribute('href', '/');
  });

  it('hands the address of an account´s only place over to Start, which is that place', async () => {
    server.home = homeOf([cardOf()]);
    const { container } = draw('/spaces/space-1');

    await waitFor(() => expect(server.calls).toContain('GET /home'));
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Fridge 1' })).toBeInTheDocument());
    expect(screen.queryByRole('link', { name: 'Home' })).not.toBeInTheDocument();
    expect(container.querySelectorAll('h1')).toHaveLength(1);
  });

  /** A card judges its place as the place's own Start does: by the device that holds its climate. */
  it('calls a place offline on its card whose controller fell silent with regulation off, beside a socket that reports', async () => {
    server.devices = [
      fridge(),
      fridge({
        id: 'device-2',
        type: 'controller',
        spaceId: 'space-2',
        state: { lastSeenAt: ago(25), hardware: {}, maintenanceUntil: null },
        control: { running: false },
      } as never),
      fridge({ id: 'plug-2', type: 'plug', spaceId: 'space-2', configuration: null } as never),
    ];
    server.home = homeOf(
      [
        cardOf(),
        { ...tent(), deviceIds: ['device-2', 'plug-2'], values: [{ metric: 'temperature', value: 24, measuredAt: ago(0.2), state: 'live' }] },
      ],
      true,
    );
    draw();

    const card = () => screen.getAllByRole('link').find(link => link.getAttribute('href') === '/spaces/space-2')!;
    await waitFor(() => expect(card()).toHaveTextContent(/^Tent 2offline/));
    expect(card()).not.toHaveTextContent(/Control off/);
    // The pill says the state in its own grey, as the place's page does; how loud the card is, is the alerts' to say.
    expect(within(card()).getByText('offline')).toHaveAttribute('data-tone', 'quiet');
  });

  /** What stands open behind another status is red where an alert is critical, and says so, as on the place's own Start. */
  it('draws what stands open behind a card´s status in the alarm´s colour where one of it is critical', async () => {
    server.devices = [fridge(), fridge({ id: 'device-2', type: 'controller', spaceId: 'space-2', control: { running: false } } as never)];
    server.home = homeOf(
      [
        cardOf(),
        {
          ...tent(),
          openAlerts: [
            { alertId: 'a1', kind: 'threshold', severity: 'critical', name: 'Too hot', metric: 'temperature', value: 31, startedAt: ago(5) } as never,
          ],
        },
      ],
      true,
    );
    draw();

    const card = () => screen.getAllByRole('link').find(link => link.getAttribute('href') === '/spaces/space-2')!;
    await waitFor(() => expect(within(card()).getByText('1 critical alert open')).toHaveAttribute('data-tone', 'alarm'));
    // The card asks for somebody, and its edge says in which colour.
    expect(card()).toHaveAttribute('data-asks');
  });
});
