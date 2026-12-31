import { DateTime } from 'luxon';
import { z } from 'zod';
import type {
  AlarmRulePage,
  Alert,
  Camera,
  CardSetpoint,
  CardValue,
  Device,
  DeviceLive,
  DeviceSeries,
  Entry,
  EntryPage,
  Grow,
  GrowListItem,
  HomeAnswer,
  Media,
  Plan,
  PlanTemplate,
  PlanTemplatePage,
  Plant,
  SocketPage,
  Space,
  SpaceOverview,
  Task,
} from '@fg2/shared-types/v1';
import { entryKind, metric, outputMetric, vapourPressureDeficit } from '@fg2/shared-types/v1-schemas';
import { restsWhileOff, watchNow } from '@fg2/shared-types/v1-schemas/climate-presets.js';
import { TOPICS, TOPIC_NAMES } from './guide';
import { MOST_ROWS, stepFor, tableOf } from './history';
import { segment } from './route-calls';
import { figureRead, lineRead, nameOfPath, settingsOf, stepClockOf, stepRead, targetsOf } from './settings';
import { instantOf, isoOf, localOf } from './times';
import { Answer, Tool, ToolRefusal, allOf, deviceId, deviceOf, isOnline, nameOf, readTool, spaceId } from './tool-kit';

const UNITS: Readonly<Record<string, string>> = {
  temperature: '°C',
  leafTemperature: '°C',
  humidity: '%',
  co2: 'ppm',
  vpd: 'kPa',
  lux: 'lx',
  ppfd: 'µmol/m²/s',
};

const ageOf = (instant: string | null): number | null =>
  instant === null ? null : Math.max(0, Math.round((Date.now() - Date.parse(instant)) / 1000));

const rounded = (value: number | null): number | null => (value === null ? null : Math.round(value * 100) / 100);

/** What is measured, by name. The metric `offline` is a count for alarms and no reading. */
const valuesOf = (values: readonly CardValue[]) =>
  Object.fromEntries(
    values
      .filter(value => value.metric !== 'offline')
      .map(({ metric: name, value, measuredAt, state }) => [
        name,
        { value: rounded(value), unit: UNITS[name] ?? null, state, ageSeconds: ageOf(measuredAt) },
      ]),
  );

const targetsNow = (setpoints: readonly CardSetpoint[]) => Object.fromEntries(setpoints.map(({ metric: name, value }) => [name, value]));

const deviceLine = (device: Device, zone: string) => ({
  id: device.id,
  name: nameOf(device),
  type: device.type,
  spaceId: device.spaceId,
  online: isOnline(device),
  lastSeenAt: isoOf(device.state.lastSeenAt, zone),
  regulating: device.control ? device.control.running : null,
});

const cameraLine = (camera: Camera, zone: string) => ({
  id: camera.id,
  name: camera.name,
  spaceId: camera.spaceId,
  looksAt: camera.looksAt,
  lastPictureAt: isoOf(camera.state.lastStillAt, zone),
});

const entryLine = (entry: Entry, zone: string) => ({
  id: entry.id,
  at: localOf(entry.occurredAt, zone),
  kind: entry.kind,
  by: entry.source,
  text: entry.text,
  // A device's or the server's own line: a key and its figures, as `message-co2-low` and 380.
  ...(entry.message
    ? { message: entry.message.key, params: entry.message.params.map(said => (typeof said === 'string' ? lineRead(said, zone) : said)) }
    : {}),
  ...(entry.severity ? { severity: entry.severity } : {}),
  values: Object.fromEntries(
    Object.entries(entry.values).filter(([key, value]) => key !== 'kind' && value !== null && !(Array.isArray(value) && value.length === 0)),
  ),
  ...(entry.deviceId ? { deviceId: entry.deviceId } : {}),
  ...(entry.growId ? { growId: entry.growId } : {}),
  ...(entry.plantIds.length > 0 ? { plantIds: entry.plantIds } : {}),
  ...(entry.mediaIds.length > 0 ? { pictureIds: entry.mediaIds } : {}),
});

const alertLine = (alert: Alert, zone: string) => ({
  id: alert.id,
  rule: alert.watched?.name ?? alert.kind,
  ruleId: alert.ruleId,
  deviceId: alert.deviceId,
  severity: alert.severity,
  startedAt: isoOf(alert.startedAt, zone),
  resolvedAt: isoOf(alert.resolvedAt, zone),
  ...(alert.rested ? { rested: 'Its rule began to rest: the reading had not come back.' } : {}),
  value: rounded(alert.value),
  extremeValue: rounded(alert.extremeValue),
  watched: alert.watched?.watch ?? null,
});

const openAlertLine = (alert: HomeAnswer['spaces'][number]['openAlerts'][number], zone: string) => ({
  name: alert.name ?? alert.kind,
  severity: alert.severity,
  metric: alert.metric,
  value: rounded(alert.value),
  startedAt: isoOf(alert.startedAt, zone),
});

const growLine = (grow: GrowListItem, zone: string) => ({
  id: grow.id,
  name: grow.name,
  type: grow.type,
  startedAt: localOf(grow.startedAt, zone),
  endedAt: localOf(grow.endedAt, zone),
  day: grow.summary.dayNumber,
  stage: grow.summary.stage,
  preset: grow.summary.preset,
  dayOfPhase: grow.summary.phaseDay,
  spaceIds: grow.summary.locations.map(location => location.spaceId),
});

const planLine = (plan: Plan, zone: string) => ({
  name: plan.name,
  status: plan.state.status,
  activeStep: plan.steps[plan.state.activeStepIndex]?.name ?? null,
  activeStepIndex: plan.state.activeStepIndex,
  ...stepClockOf(plan, zone),
  pauseReason: plan.state.pauseReason,
  waitsForConfirmation: plan.state.confirmationNotifiedAt !== null || plan.state.confirmationAskedAt !== null,
});

/** The span two optional instants and a number of hours amount to, on the account's clock. */
const spanOf = (
  input: { from?: string; to?: string; hours?: number },
  zone: string,
  defaultHours: number,
): { startsAt: DateTime; endsAt: DateTime } => {
  const read = (text: string): DateTime => {
    const at = instantOf(text, zone);
    if (!at) throw new ToolRefusal(`"${text}" is no point in time. Write it like 2026-05-31T08:00.`);
    return at;
  };
  const endsAt = input.to ? read(input.to) : DateTime.utc();
  const startsAt = input.from ? read(input.from) : endsAt.minus({ hours: input.hours ?? defaultHours });
  if (startsAt >= endsAt) throw new ToolRefusal('The span ends before it starts.');
  return { startsAt, endsAt };
};

const spanInput = {
  from: z.string().optional().describe("Start, ISO 8601. Without an offset it is on the account's clock: 2026-05-31T08:00."),
  to: z.string().optional().describe('End, the same way. Default: now.'),
};

const inUtc = (at: DateTime): string => at.toUTC().toISO() as string;

export const READ_TOOLS: readonly Tool[] = [
  readTool({
    name: 'get_overview',
    title: 'Overview of the account',
    description:
      'Start here. Everything at a glance: the time and timezone, every space with the values now, the targets that hold now, what grows there and open alerts, and all devices and cameras with their ids.',
    input: z.object({}),
    run: async (_input, context) => {
      const zone = await context.zone();
      const [home, devices, cameras] = await Promise.all([
        context.routes.get<HomeAnswer>('/home'),
        allOf<Device>(context, '/devices'),
        allOf<Camera>(context, '/cameras'),
      ]);
      return {
        now: DateTime.now().setZone(zone).toISO({ suppressMilliseconds: true }),
        timezone: zone,
        spaces: home.spaces.map(space => ({
          id: space.spaceId,
          name: space.name,
          kind: space.kind,
          values: valuesOf(space.values),
          targetsNow: targetsNow(space.setpoints),
          grow: space.grow
            ? {
                id: space.grow.growId,
                name: space.grow.name,
                type: space.grow.type,
                stage: space.grow.stage,
                preset: space.grow.preset,
                day: space.grow.dayNumber,
                dayOfPhase: space.grow.phaseDay,
                strains: space.grow.strains,
                plants: space.grow.plantCount,
              }
            : null,
          openAlerts: space.openAlerts.map(alert => openAlertLine(alert, zone)),
        })),
        devices: devices.map(device => deviceLine(device, zone)),
        cameras: cameras.filter(camera => camera.removedAt === null).map(camera => cameraLine(camera, zone)),
      };
    },
  }),

  readTool({
    name: 'get_guide',
    title: 'How Terp Control works',
    description:
      `How the hardware regulates, what the settings do and what to look out for. Read the topic before you explain or change something. Topics: ` +
      TOPIC_NAMES.map(topic => `${topic} (${TOPICS[topic].about})`).join(' '),
    input: z.object({ topic: z.enum(TOPIC_NAMES) }),
    run: async ({ topic }) => new Answer([{ type: 'text', text: TOPICS[topic].text() }]),
  }),

  readTool({
    name: 'get_space',
    title: 'One space in detail',
    description:
      'A tent, fridge or other place: values now, day and night targets, how well the climate kept to them over the last 24 hours (time out of band, how long heater, light and others ran), what grows there, recent diary lines, light and maintenance events. "devices" are those that measure or regulate the climate; get_overview names the others in the space, such as lamps.',
    input: z.object({ spaceId: spaceId() }),
    run: async ({ spaceId: id }, context) => {
      const zone = await context.zone();
      const [space, view] = await Promise.all([
        context.routes.get<Space>(`/spaces/${segment(id)}`),
        context.routes.get<SpaceOverview>(`/spaces/${segment(id)}/overview`),
      ]);
      const { verdict } = view;
      return {
        id: view.spaceId,
        name: view.name,
        kind: view.kind,
        youMay: space.youMay,
        values: valuesOf(view.values),
        targetsNow: targetsNow(view.setpoints),
        targets: view.targets && { day: targetsNow(view.targets.day), night: targetsNow(view.targets.night) },
        last24Hours: {
          from: isoOf(verdict.startsAt, zone),
          rating: verdict.rating,
          inBandShare: rounded(verdict.inBandFraction),
          metrics: verdict.metrics.map(line => ({
            metric: line.metric,
            rating: line.rating,
            min: rounded(line.minValue),
            max: rounded(line.maxValue),
            mean: rounded(line.averageValue),
            dayBand: line.dayBand,
            nightBand: line.nightBand,
            minutesOutOfBand: Math.round(line.outOfBandSeconds / 60),
          })),
          outputs: verdict.actuators.map(run => ({ output: run.output, runs: run.runCount, minutes: Math.round(run.forSeconds / 60) })),
        },
        grows: view.grows.map(grow => ({
          id: grow.growId,
          name: grow.name,
          type: grow.type,
          stage: grow.stage,
          preset: grow.preset,
          day: grow.dayNumber,
          dayOfPhase: grow.phaseDay,
          strains: grow.strains,
          plants: grow.plantCount,
        })),
        plants: view.plants,
        devices: view.devices,
        cameras: view.cameras.map(camera => ({ id: camera.cameraId, name: camera.name, lastPictureAt: isoOf(camera.lastStillAt, zone) })),
        recentEntries: view.entries.map(entry => entryLine(entry, zone)),
        events: view.events.map(event => ({
          ...event,
          at: localOf(event.at, zone),
          ...('endedAt' in event ? { endedAt: localOf(event.endedAt, zone) } : {}),
        })),
        openAlerts: view.openAlerts.map(alert => openAlertLine(alert, zone)),
      };
    },
  }),

  readTool({
    name: 'get_device',
    title: 'One device: values, targets, settings',
    description:
      'Everything about one module: readings and outputs now, whether it is day or night for it, its targets with their VPD, work mode, every setting with its present value and allowed range, sockets, plan, and changes still waiting because it is offline. Call it before you change anything on the device.',
    input: z.object({ deviceId: deviceId() }),
    run: async ({ deviceId: id }, context) => {
      const zone = await context.zone();
      const path = `/devices/${segment(id)}`;
      const [device, live, plan, sockets] = await Promise.all([
        deviceOf(context, id),
        context.routes.get<DeviceLive>(`${path}/live`),
        context.routes.getOrNull<Plan>(`${path}/plan`),
        context.routes.getOrNull<SocketPage>(`${path}/sockets`, { limit: 100 }),
      ]);
      const targets = targetsOf(device, zone);
      const vpd = (temperature: number | null, humidity: number | null, offset: number): number | null =>
        temperature === null || humidity === null ? null : rounded(vapourPressureDeficit(temperature, temperature + offset, humidity));
      const reading = (values: DeviceLive['metrics'] | DeviceLive['outputs']) =>
        Object.fromEntries(
          Object.entries(values)
            .filter(([name]) => name !== 'offline')
            .map(([name, value]) => [
              name,
              { value: rounded(value.value), unit: UNITS[name] ?? null, state: value.state, ageSeconds: ageOf(value.measuredAt) },
            ]),
        );

      return {
        ...deviceLine(device, zone),
        maintenanceUntil:
          device.state.maintenanceUntil && Date.parse(device.state.maintenanceUntil) > Date.now() ? isoOf(device.state.maintenanceUntil, zone) : null,
        readings: reading(live.metrics),
        outputs: Object.fromEntries(
          Object.entries(reading(live.outputs)).map(([name, { value, state, ageSeconds }]) => [name, { value, state, ageSeconds }]),
        ),
        holdsNow: live.setpoints && {
          half: live.setpoints.period ?? live.setpoints.active,
          cycle: live.setpoints.cycle ?? null,
          until: isoOf(live.setpoints.until ?? null, zone),
        },
        targets,
        vpdOfTargets: targets && {
          day: vpd(targets.dayTemperature ?? null, targets.dayHumidity ?? null, device.settings.vpdLeafOffsetDay),
          night: vpd(targets.nightTemperature ?? null, targets.nightHumidity ?? null, device.settings.vpdLeafOffsetNight),
          unit: 'kPa',
        },
        climatePreset: device.control?.preset ?? null,
        settings: device.configuration ? settingsOf(device, zone) : null,
        waitingUntilOnline:
          live.pending &&
          live.pending.settings.map(({ field, held, savedAt }) => ({
            setting: nameOfPath(field, device.type),
            deviceStillHas: figureRead(field, held, zone),
            savedAt: isoOf(savedAt, zone),
          })),
        plan: plan && planLine(plan, zone),
        sockets: (sockets?.items ?? []).map(socket => ({
          slot: socket.slot,
          role: socket.role || 'unassigned',
          state: socket.state,
          held: socket.override && { state: socket.override.state, until: isoOf(socket.override.validUntil, zone) },
          timer: socket.timer,
        })),
        lightHeld: sockets?.lightHold?.override && {
          state: sockets.lightHold.override.state,
          until: isoOf(sockets.lightHold.override.validUntil, zone),
        },
      };
    },
  }),

  readTool({
    name: 'get_history',
    title: 'Readings over time',
    description:
      'Past readings and outputs of one device as a table. Each row is the average over one window, named by the time the window ends (a 6-hour row of 06:00 is the time from 00:00); windows are cut on UTC. The summary has the mean, and for readings the lowest and highest single sample, over the whole span. Ask for a shorter span to see more detail. An output column averages how much it ran. Days older than the account keeps in detail are one mean a day, without extremes.',
    input: z.object({
      deviceId: deviceId(),
      metrics: z
        .array(metric.exclude(['offline']))
        .default(['temperature', 'humidity'])
        .describe('Readings to fetch.'),
      outputs: z.array(outputMetric).default([]).describe('Outputs to fetch, for what the device did about it.'),
      hours: z
        .number()
        .positive()
        .max(24 * 366 * 3)
        .optional()
        .describe('How far back from "to", instead of "from". Default 24.'),
      ...spanInput,
      stepMinutes: z
        .number()
        .positive()
        .optional()
        .describe(`Length of the window each row averages. Made longer if it gave more than ${MOST_ROWS} rows.`),
    }),
    run: async (input, context) => {
      const zone = await context.zone();
      const { startsAt, endsAt } = spanOf(input, zone, 24);
      if (input.metrics.length + input.outputs.length === 0) throw new ToolRefusal('Name at least one metric or output.');
      const series = await context.routes.get<DeviceSeries>(`/devices/${segment(input.deviceId)}/series`, {
        metrics: input.metrics,
        outputs: input.outputs,
        extremes: true,
        startsAt: inUtc(startsAt),
        endsAt: inUtc(endsAt),
        stepSeconds: stepFor(endsAt.diff(startsAt).as('seconds'), input.stepMinutes === undefined ? undefined : input.stepMinutes * 60),
      });
      return {
        deviceId: input.deviceId,
        timezone: zone,
        from: isoOf(series.startsAt, zone),
        to: isoOf(series.endsAt, zone),
        ...tableOf(series, zone),
      };
    },
  }),

  readTool({
    name: 'get_events',
    title: 'Diary and device log',
    description:
      'What happened, newest first: what people wrote (watering, feeding, measurements, notes, training), alarms, phase changes, plan steps, changed settings and what devices logged. Name a space, a grow or a device.',
    input: z.object({
      spaceId: spaceId().optional(),
      growId: z.string().min(1).optional().describe('Grow id.'),
      deviceId: deviceId().optional(),
      kinds: z.array(entryKind).optional().describe('Only these kinds. "system" is what devices and settings log.'),
      ...spanInput,
      limit: z.number().int().min(1).max(100).default(40),
      cursor: z.string().optional().describe('nextCursor of the call before, for older lines.'),
    }),
    run: async (input, context) => {
      if (!input.spaceId && !input.growId && !input.deviceId) throw new ToolRefusal('Name a spaceId, a growId or a deviceId.');
      const zone = await context.zone();
      const span = input.from || input.to ? spanOf(input, zone, 24 * 30) : null;
      const page = await context.routes.get<EntryPage>('/entries', {
        spaceId: input.spaceId,
        growId: input.growId,
        deviceId: input.deviceId,
        kinds: input.kinds?.join(','),
        startsAt: span && inUtc(span.startsAt),
        endsAt: span && inUtc(span.endsAt),
        limit: input.limit,
        cursor: input.cursor,
      });
      return { timezone: zone, entries: page.items.map(entry => entryLine(entry, zone)), nextCursor: page.nextCursor };
    },
  }),

  readTool({
    name: 'get_alarms',
    title: 'Alarm rules and alerts',
    description: 'Open alerts, the latest past ones, and with a deviceId also the rules that watch that device.',
    input: z.object({
      deviceId: deviceId().optional(),
      spaceId: spaceId().optional(),
      pastAlerts: z.number().int().min(0).max(50).default(10).describe('How many alerts that are over to list as well.'),
    }),
    run: async ({ deviceId: device, spaceId: space, pastAlerts }, context) => {
      const zone = await context.zone();
      const about = { deviceId: device, spaceId: space };
      const alerts = (open: boolean, limit: number) => context.routes.get<{ items: Alert[] }>('/alerts', { ...about, open, limit });
      const [open, past, rules] = await Promise.all([
        alerts(true, 50),
        pastAlerts > 0 ? alerts(false, pastAlerts) : { items: [] },
        device ? context.routes.get<AlarmRulePage>(`/devices/${segment(device)}/alarm-rules`, { limit: 100 }) : null,
      ]);
      return {
        openAlerts: open.items.map(alert => alertLine(alert, zone)),
        pastAlerts: past.items.map(alert => alertLine(alert, zone)),
        rules:
          rules?.items.map(rule => ({
            id: rule.id,
            name: rule.name,
            watch: rule.watch,
            forSeconds: rule.forSeconds,
            severity: rule.severity,
            origin: rule.origin,
            enabled: rule.enabled,
            repeatSeconds: rule.repeatSeconds,
            silencedUntil: isoOf(rule.silencedUntil, zone),
            triggered: rule.state.triggered,
            ...(rule.enabled && restsWhileOff(rule, rules.regulationOff ? 'off' : null)
              ? { resting: 'Regulation is off here: the rule watches again once it is on.' }
              : rule.enabled && rules.regulationOff && watchNow(rule, 'off') !== rule.watch
                ? { resting: 'Regulation is off here: only the upper limit is watched until it is on.' }
                : {}),
          })) ?? null,
      };
    },
  }),

  readTool({
    name: 'get_grows',
    title: 'Grows, phases and plants',
    description:
      'All grows of the account with stage and day. With a growId one grow in full: its phases with the targets they set, plants, feeding scheme and the measurements it records.',
    input: z.object({ growId: z.string().min(1).optional() }),
    run: async ({ growId }, context) => {
      const zone = await context.zone();
      if (!growId) return { grows: (await allOf<GrowListItem>(context, '/grows')).map(grow => growLine(grow, zone)) };

      const path = `/grows/${segment(growId)}`;
      const [grow, plants] = await Promise.all([context.routes.get<Grow>(path), allOf<Plant>(context, `${path}/plants`)]);
      return {
        id: grow.id,
        name: grow.name,
        description: grow.description,
        type: grow.type,
        startedAt: localOf(grow.startedAt, zone),
        endedAt: localOf(grow.endedAt, zone),
        phases: grow.phases.map(phase => ({
          stage: phase.stage,
          preset: phase.preset,
          startedAt: localOf(phase.startedAt, zone),
          source: phase.source,
          plantIds: phase.plantIds,
          targets: phase.targets,
        })),
        placements: grow.placements.map(({ spaceId: place, startedAt, endedAt, plantIds }) => ({
          spaceId: place,
          startedAt: localOf(startedAt, zone),
          endedAt: localOf(endedAt, zone),
          plantIds,
        })),
        plants: plants.map(({ id, label, strain, status, harvest }) => ({ id, label, strain, status, harvest })),
        scheme: grow.scheme,
        measurements: grow.measurements,
      };
    },
  }),

  readTool({
    name: 'get_plan',
    title: "A device's plan",
    description:
      'The plan a device is run by: every step with duration, figures and stage, and where it stands. Without a deviceId the plan templates of the account, and with a templateId one of them in full.',
    input: z.object({
      deviceId: deviceId().optional(),
      templateId: z.string().min(1).optional().describe('A template with everything its steps set.'),
    }),
    run: async ({ deviceId: id, templateId }, context) => {
      const zone = await context.zone();
      if (templateId) {
        const { name, steps } = await context.routes.get<PlanTemplate>(`/plan-templates/${segment(templateId)}`);
        return { template: { id: templateId, name, steps: steps.map(step => stepRead(step, zone)) } };
      }
      if (!id) {
        const { items } = await context.routes.get<PlanTemplatePage>('/plan-templates', { limit: 50 });
        return {
          templates: items.map(({ id: template, name, steps }) => ({
            id: template,
            name,
            steps: steps.map(({ name: step, stage, duration }) => ({ name: step, stage, duration })),
          })),
        };
      }
      const plan = await context.routes.getOrNull<Plan>(`/devices/${segment(id)}/plan`);
      if (!plan) return { plan: null };
      // The address a plan mails to is the person's, and nothing an assistant needs to know.
      return { plan: { ...planLine(plan, zone), loop: plan.loop, templateId: plan.templateId, steps: plan.steps.map(step => stepRead(step, zone)) } };
    },
  }),

  readTool({
    name: 'get_tasks',
    title: 'What is due',
    description: 'Tasks that are due or coming up: watering, feeding, chores, plan steps waiting for confirmation.',
    input: z.object({
      spaceId: spaceId().optional(),
      growId: z.string().min(1).optional(),
      done: z.boolean().default(false).describe('The finished ones instead.'),
    }),
    run: async ({ spaceId: space, growId, done }, context) => {
      const zone = await context.zone();
      const { items } = await context.routes.get<{ items: Task[] }>('/tasks', { spaceId: space, growId, done, limit: 50 });
      return { tasks: items.map(({ id, kind, label, dueAt, subject, source }) => ({ id, kind, label, dueAt: isoOf(dueAt, zone), subject, source })) };
    },
  }),

  readTool({
    name: 'get_camera_image',
    title: 'Look at a camera picture',
    description: 'The latest picture of a camera, or the last one before a point in time. Also shows a diary picture by its id.',
    input: z.object({
      cameraId: z.string().min(1).optional().describe('Camera id from get_overview.'),
      at: z.string().optional().describe("Point in time, ISO 8601, on the account's clock. Default: now."),
      pictureId: z.string().min(1).optional().describe('Instead of a camera: one of the pictureIds of get_events.'),
    }),
    run: async ({ cameraId, at, pictureId }, context) => {
      if (!cameraId && !pictureId) throw new ToolRefusal('Name a cameraId or a pictureId.');
      const zone = await context.zone();
      const media = pictureId
        ? await context.routes.get<Media>(`/media/${segment(pictureId)}`)
        : await frameAt(context, cameraId as string, at, zone);
      if (!media.mime.startsWith('image/')) throw new ToolRefusal('That is a film, not a picture.');
      const { mime, data } = await context.routes.bytes(`/media/${segment(media.id)}/content`, { width: PICTURE_WIDTH });
      return new Answer([
        { type: 'text', text: JSON.stringify({ takenAt: isoOf(media.capturedAt, zone), pictureId: media.id }) },
        { type: 'image', data: data.toString('base64'), mimeType: mime },
      ]);
    },
  }),
];

/** Enough to see leaves, and well under what clients take as one picture. */
const PICTURE_WIDTH = 1024;

const frameAt = async (context: Parameters<Tool['register']>[1], cameraId: string, at: string | undefined, zone: string): Promise<Media> => {
  const until = at === undefined ? null : instantOf(at, zone);
  if (at !== undefined && !until) throw new ToolRefusal(`"${at}" is no point in time. Write it like 2026-05-31T08:00.`);
  const { items } = await context.routes.get<{ items: Media[] }>(`/cameras/${segment(cameraId)}/frames`, { endsAt: until && inUtc(until), limit: 1 });
  if (items.length === 0) throw new ToolRefusal('This camera has no picture from then.');
  return items[0];
};
