import { createHash } from 'node:crypto';
import { z } from 'zod';
import type {
  AlarmRule,
  AlarmRuleCreate,
  Device,
  DeviceCommandResult,
  DeviceConfigurationEnvelope,
  Entry,
  FeedbackPreview,
  FeedbackSent,
  Grow,
  GrowthStage,
  Phase,
  Plan,
  PlanStep,
  PlanTransition,
  PresetApplication,
  Space,
  SpaceOverview,
} from '@fg2/shared-types/v1';
import {
  PRESETS_OF_STAGE,
  STAGES_WITH_CLIMATE,
  TARGET_RANGES,
  alarmWatch,
  configurationFieldsOf,
  entryValuesDraft,
  feedbackCreate,
  growthStage,
  humanEntryKind,
  planStepInput,
  reminderKind,
  repeatSecondsOf,
  sectionOf,
  severity,
  stepDuration,
} from '@fg2/shared-types/v1-schemas';
import { RouteRefusal, segment } from './route-calls';
import { parseTaskId } from '../diary/task-ids';
import {
  settingToStore,
  settingsHeldBy,
  settingsOf,
  settingsTrouble,
  stepClockOf,
  stepRead,
  stepToStore,
  targetFiguresOf,
  targetsHeldBy,
  targetsOf,
  unreadBy,
  withTargets,
} from './settings';
import { instantOf, isoOf } from './times';
import { Tool, ToolContext, ToolRefusal, allOf, deviceId, deviceOf, isOnline, nameOf, spaceId, writeTool } from './tool-kit';

const target = (path: keyof typeof TARGET_RANGES, what: string) => {
  const { min, max } = TARGET_RANGES[path];
  return z.number().min(min).max(max).optional().describe(`${what}, ${min} to ${max}.`);
};

const presets = Object.entries(PRESETS_OF_STAGE)
  .map(([stage, names]) => `${stage}: ${(names ?? []).join(', ')}`)
  .join('; ');

const presetInput = z.string().nullable().default(null).describe(`Refines the stage, or null for the stage itself. ${presets}.`);

/** A preset the stage does not have would be taken for the stage itself, under the name that was made up. */
const checkPreset = (stage: GrowthStage | null | undefined, preset: string | null | undefined): void => {
  if (!preset) return;
  const names = (stage && PRESETS_OF_STAGE[stage]) ?? [];
  if (names.includes(preset)) return;
  throw new ToolRefusal(
    `Nothing was changed. ${stage ? `The stage "${stage}"` : 'A step without a stage'} has no preset "${preset}". ` +
      (names.length > 0 ? `It has: ${names.join(', ')}; or null for the stage itself.` : 'Leave it null.'),
  );
};

/** A command is sent once and kept nowhere, so a device that is away never hears of it. */
const checkHears = (device: Device): void => {
  if (!isOnline(device))
    throw new ToolRefusal('Nothing was sent. The device is offline and would never hear of it: this is not kept for when it is back.');
};

/** What to add to an answer about a device that will only hear of the change later. */
const reaches = (device: Device) =>
  isOnline(device) ? { deviceOnline: true } : { deviceOnline: false, note: 'The device is offline. It takes the change when it is back.' };

const instant = (text: string, zone: string): string => {
  const at = instantOf(text, zone);
  if (!at) throw new ToolRefusal(`"${text}" is no point in time. Write it like 2026-05-31T08:00.`);
  return at.toUTC().toISO() as string;
};

/** What went from what to what, and nothing of what stayed. */
const changesBetween = <T extends object>(before: T, after: T): Record<string, { from: unknown; to: unknown }> =>
  Object.fromEntries(
    Object.keys(after)
      .filter(key => JSON.stringify(before[key as keyof T]) !== JSON.stringify(after[key as keyof T]))
      .map(key => [key, { from: before[key as keyof T], to: after[key as keyof T] }]),
  );

type IfPlanRuns = 'refuse' | 'pause' | 'leave_running';
type PlanAfter = 'none' | 'at_rest_and_may_undo_this_once_resumed' | 'running_but_not_setting_this' | 'paused' | 'left_running';

/**
 * A running plan sends its step again every hour, so what is changed beside it
 * is gone by the next one where the step sets it (`heldBy`). Which of the two
 * gives way is the person's to say: the change is refused with that question
 * unless the assistant brings an answer. A change that is refused, or comes to
 * nothing, leaves the plan running as it was.
 */
const besidePlan = async <T extends { changed: object }>(
  { routes }: ToolContext,
  id: string,
  ifPlanRuns: IfPlanRuns,
  heldBy: (step: PlanStep) => string[],
  change: () => Promise<T>,
): Promise<T & { plan: PlanAfter }> => {
  const path = `/devices/${segment(id)}/plan`;
  const plan = await routes.getOrNull<Plan>(path);
  const step = plan?.steps[plan.state.activeStepIndex];
  const held = step ? heldBy(step) : [];
  if (plan?.state.status !== 'running' || !step) {
    return { ...(await change()), plan: plan?.state.status === 'paused' && held.length > 0 ? 'at_rest_and_may_undo_this_once_resumed' : 'none' };
  }

  if (held.length === 0) return { ...(await change()), plan: 'running_but_not_setting_this' };
  if (ifPlanRuns === 'refuse') {
    throw new ToolRefusal(
      `Nothing was changed. The plan "${plan.name}" is running on this device, and its present step would undo this within the hour: ${held.join(', ')}. ` +
        'Ask the person: pause the plan (ifPlanRuns: "pause"), or change the plan itself with set_plan or control_plan? "leave_running" sets it only until the plan sends its step again.',
    );
  }
  if (ifPlanRuns === 'leave_running') return { ...(await change()), plan: 'left_running' };

  const move = (transition: PlanTransition) => routes.post<Plan>(`${path}/transitions`, transition);
  const resume = () =>
    move({ kind: 'resume' }).catch(() => {
      throw new ToolRefusal('Nothing was changed, but the plan was paused for it and could not be resumed. Tell the person that the plan is paused.');
    });
  await move({ kind: 'pause', reason: 'Changed by an AI assistant' });
  const answer = await change().catch(async error => {
    await resume();
    throw error;
  });
  if (Object.keys(answer.changed).length > 0) return { ...answer, plan: 'paused' };
  await resume();
  return { ...answer, plan: 'left_running' };
};

const ifPlanRuns = z
  .enum(['refuse', 'pause', 'leave_running'])
  .default('refuse')
  .describe('What to do with a plan running on the device, which would undo the change. Ask the person before you choose anything but "refuse".');

const planAfter = (plan: Plan, zone: string, written = false) => ({
  name: plan.name,
  status: plan.state.status,
  loop: plan.loop,
  activeStepIndex: plan.state.activeStepIndex,
  ...stepClockOf(plan, zone),
  steps: plan.steps.map(step => ({
    id: step.id,
    name: step.name,
    stage: step.stage,
    duration: step.duration,
    // After writing it, what each step really sets: that is where a figure in the wrong place shows.
    ...(!written ? {} : { preset: step.preset, lightHours: step.lightHours, sets: stepRead(step, zone).settings }),
  })),
});

/** What a device does with targets its present mode or light has no use for, for the ones it did not take. */
const whyKept = (device: Device, names: readonly string[]): string => {
  const humidity = names.some(name => name.endsWith('Humidity'));
  if (device.control?.drying) return 'The device is drying and holds the night targets round the clock. It takes the others again once drying ends.';
  if (device.control?.mode === 'germination') {
    return 'The device is germinating in the dark and holds the night temperature round the clock. It takes the others again once germination ends.';
  }
  return [
    ...(device.control?.mode === 'greenhouse' && humidity
      ? [
          'In greenhouse mode the device does not dry the air, and keeps the humidity targets as they were. A humidifier socket still follows them: to change them, set mode "standard", then the targets, then "greenhouse" again.',
        ]
      : []),
    ...(device.control?.mode !== 'greenhouse' || names.some(name => !name.endsWith('Humidity'))
      ? ['With 24 hours of light there is no night and with 0 hours no day, and the targets of that half stay as they were.']
      : []),
  ].join(' ');
};

/** What an assistant may write by hand. A visit is left out because it puts every device there into maintenance, and a photo because it has none to give. */
const [waterEntry, feedEntry, measurementEntry, , noteEntry, trainingEntry] = entryValuesDraft.options;
export const writtenValues = z.discriminatedUnion('kind', [
  waterEntry.strict(),
  feedEntry.strict(),
  measurementEntry.strict(),
  noteEntry.strict(),
  trainingEntry.strict(),
]);

/** A step as an assistant writes it: the contract's, told in what the assistant knows. */
const writtenStep = planStepInput.strict().extend({
  id: z.string().min(1).optional().describe('Of a step that stays: its id from get_plan. Left out for a new step.'),
  settings: z
    .record(z.string(), z.unknown())
    .describe(
      'What the step sets, by the sections of the device, see the guide topic "plans". {} for nothing. {"daynight":{"day":"HH:MM"}} moves the hour the light comes on, and needs lightHours.',
    ),
  lightHours: z.number().min(0).max(24).nullable().optional().describe('Hours of light a day while the step runs. Null leaves them as they are.'),
  germinationChoices: z
    .object({
      warnTooHumid: z.boolean().describe('Whether the "too humid" alarm goes on warning.'),
      humidifierHolds: z.boolean().describe('Whether a humidifier socket holds the humidity.'),
    })
    .nullable()
    .optional()
    .describe('Only for a step of the stage germination: what it does about the humidity.'),
});

export const WRITE_TOOLS: readonly Tool[] = [
  writeTool({
    name: 'set_targets',
    title: 'Set climate targets',
    description:
      'Set the targets a controller or fridge holds: temperature and humidity by day and night, CO2, the light limit, when the light comes on and for how long. An AIR fan takes temperature and humidity. Only what you name changes. For the figures of a growth stage use apply_climate_preset instead. A device that is drying, germinating or in greenhouse mode takes only the targets it uses there; the answer names the others.',
    destructive: true,
    idempotent: true,
    input: z.object({
      deviceId: deviceId(),
      dayTemperature: target('day.temperature', '°C by day'),
      nightTemperature: target('night.temperature', '°C by night'),
      dayHumidity: target('day.humidity', '% relative humidity by day'),
      nightHumidity: target('night.humidity', '% relative humidity by night'),
      co2: target('co2.target', 'ppm, held only with a CO2 sensor; 400 is outdoor air, so no dosing'),
      lightLimit: target('lights.limit', '% of the lamp at most'),
      lightsOnAt: z.string().optional().describe("When the light comes on, HH:MM on the account's clock."),
      lightHours: z.number().min(0).max(24).optional().describe('Hours the light stays on. Decides whether photoperiod plants flower.'),
      switchOn: z
        .boolean()
        .default(false)
        .describe('Saving targets on a device whose regulation is off starts it: heater, lamp, CO2. Only true if the person wants that.'),
      ifPlanRuns,
    }),
    run: async ({ deviceId: id, ifPlanRuns: choice, switchOn, ...wanted }, context) => {
      const zone = await context.zone();
      const device = await deviceOf(context, id);
      if (targetFiguresOf(device.type).length === 0) {
        throw new ToolRefusal(
          `A ${device.type} holds no climate targets. Its switch points, times and brightness are settings: use change_settings.`,
        );
      }
      const names = Object.keys(wanted).filter(name => wanted[name as keyof typeof wanted] !== undefined);
      if (names.length === 0) throw new ToolRefusal('Name at least one target.');
      if (device.control?.running === false && !switchOn) {
        throw new ToolRefusal(
          'Nothing was changed. The regulation of this device is switched off, and saving targets starts it: heater, lamp and CO2 may come on. ' +
            'Ask the person whether it should start now, and call again with switchOn true if so.',
        );
      }

      // Worked out before the plan is touched, so that a figure that is refused pauses nothing.
      const configuration = asked(() => withTargets(device, wanted, zone));
      const before = targetsOf(device, zone);
      const planned = targetsOf({ ...device, configuration }, zone);
      if (!before || !planned) throw new ToolRefusal('This device has not sent its settings yet, so nothing can be changed.');
      const starts = device.control?.running === false;
      if (!starts && Object.keys(changesBetween(before, planned)).length === 0) return { changed: {}, note: 'It is set to exactly that already.' };

      return besidePlan(
        context,
        id,
        choice,
        step => targetsHeldBy(step, names),
        async () => {
          const stored = await context.routes.put<DeviceConfigurationEnvelope>(`/devices/${segment(id)}/configuration`, { configuration });
          // What is stored is not always what was sent: a mode keeps the figures it does not use as they were.
          const after = targetsOf({ ...device, configuration: stored.configuration }, zone) ?? before;
          const notTaken = Object.keys(changesBetween(after, planned));
          return {
            changed: changesBetween(before, after),
            ...(notTaken.length > 0 ? { notTaken, why: whyKept(device, notTaken) } : {}),
            ...(starts ? { regulating: 'The device was switched off and regulates again.' } : {}),
            ...(device.type === 'fan' && settingsOf(device, zone).fanMode?.now === 'fixed'
              ? {
                  note: 'fanMode is "fixed": the fan runs at fixedDay and fixedNight and follows no target until fanMode is changed with change_settings.',
                }
              : {}),
            ...reaches(device),
          };
        },
      );
    },
  }),

  writeTool({
    name: 'change_settings',
    title: 'Change device settings',
    description:
      "Change settings other than the targets by name, such as work mode, fan speeds, ramps, a plug's switch points or a lamp's times. get_device lists the names a device has, with the present value, what is allowed and what each does.",
    destructive: true,
    idempotent: true,
    input: z.object({
      deviceId: deviceId(),
      settings: z
        .record(
          z.string(),
          z.union([z.number(), z.boolean(), z.string(), z.array(z.strictObject({ at: z.string(), minutes: z.number().int().positive() }))]),
        )
        .describe('Setting name to its new value. Times of day are "HH:MM" on the account\'s clock.'),
      ifPlanRuns,
    }),
    run: async ({ deviceId: id, settings, ifPlanRuns: choice }, context) => {
      const zone = await context.zone();
      const device = await deviceOf(context, id);
      const offered = Object.keys(configurationFieldsOf(device.type));
      const unknown = Object.keys(settings).filter(name => !offered.includes(name));
      if (unknown.length > 0) throw new ToolRefusal(`This ${device.type} has no setting ${unknown.join(', ')}. It has: ${offered.join(', ')}.`);
      if (Object.keys(settings).length === 0) throw new ToolRefusal('Name at least one setting.');

      const set = asked(() => Object.fromEntries(Object.entries(settings).map(([name, value]) => [name, settingToStore(name, value, zone)])));
      const now = settingsOf(device, zone);
      const trouble = settingsTrouble(device, settings, zone);
      if (trouble) throw new ToolRefusal(`Nothing was changed. ${trouble}`);
      if (Object.entries(settings).every(([name, value]) => JSON.stringify(now[name].now) === JSON.stringify(value))) {
        return { changed: {}, note: 'It is set to exactly that already.' };
      }
      const plain = (of: Device) => Object.fromEntries(Object.entries(settingsOf(of, zone)).map(([name, { now }]) => [name, now]));
      return besidePlan(
        context,
        id,
        choice,
        step => settingsHeldBy(step, device.type, settings),
        async () => {
          const after = await context.routes.patch<Device>(`/devices/${segment(id)}/configuration`, { set });
          // A mode that begins or ends moves targets as well, which nobody named.
          const targets = (of: Device) => targetsOf(of, zone) ?? {};
          return {
            changed: { ...changesBetween(plain(device), plain(after)), ...changesBetween(targets(device), targets(after)) },
            ...reaches(after),
            ...(device.type === 'fan' &&
            settings.fanMode &&
            settings.fanMode !== 'fixed' &&
            settingsOf(after, zone).least.now === settingsOf(after, zone).mostDay.now
              ? {
                  speed:
                    'By day the fan stays at one speed all the same, as "least" and "mostDay" are equal. Lower "least" for it to follow anything.',
                }
              : {}),
            ...(settings.plugMode === 'timer' && ['overheatOff', 'coldOff', 'leastTimes'].some(name => settingsOf(after, zone)[name].now === true)
              ? { protections: 'The protections against heat, cold and short runs do not hold in plugMode "timer".' }
              : {}),
            ...(after.control && !after.control.running
              ? { regulating: 'The device is switched off and regulates nothing until "control" is true.' }
              : {}),
          };
        },
      );
    },
  }),

  writeTool({
    name: 'apply_climate_preset',
    title: 'Set a space to a growth stage',
    description:
      'Put a whole space on the climate of a growth stage: writes the figures to its devices, moves the alarm limits, and records the phase of the grow there. A device that is switched off starts, and drying or germination ends unless it is the stage. Lamp modules (type light) there go dark with drying and germination, and otherwise keep their own times: see lampModules in the answer and set lightsOn and lightsOff with change_settings. A running plan there moves on or is paused, see planEffect; only one plan is seen to, and plansRunning names what still runs and will write over the preset.',
    destructive: true,
    input: z.object({
      spaceId: spaceId(),
      stage: growthStage,
      preset: presetInput,
      withoutGrow: z
        .enum(['climate_only', 'move_grow'])
        .optional()
        .describe('Only where no grow stands in the space: set the climate alone, or move the grow growId here. Ask the person.'),
      growId: z.string().min(1).optional().describe('With "move_grow": the grow to move here.'),
    }),
    run: async ({ spaceId: id, stage, preset, withoutGrow, growId }, context) => {
      const { routes } = context;
      const zone = await context.zone();
      checkPreset(stage, preset);
      if (!STAGES_WITH_CLIMATE.includes(stage)) throw new ToolRefusal(`Nothing was changed. "${stage}" has no climate. record_phase records it.`);
      if (withoutGrow === 'move_grow') {
        // The route would find out about the grow only after it has written the climate and moved the plan on.
        const grow = growId ? await routes.getOrNull<Grow>(`/grows/${segment(growId)}`) : null;
        if (!grow || grow.endedAt !== null) {
          throw new ToolRefusal('Nothing was changed. "move_grow" needs the growId of a grow that has not ended; see get_grows.');
        }
      }
      const path = `/spaces/${segment(id)}`;
      const [space, view] = await Promise.all([routes.get<Space>(path), routes.get<SpaceOverview>(`${path}/overview`)]);
      // Asked before anything is written: applying it a second time with the answer would move a plan on a second time.
      if (view.grows.length === 0 && !withoutGrow && space.presetPrompt === 'ask') {
        throw new ToolRefusal(
          'Nothing was changed. No grow stands in this space, so no phase could be recorded. Ask the person and call again with withoutGrow: ' +
            '"climate_only" sets the climate alone, "move_grow" with a growId moves a grow here from elsewhere. A new grow is started in the app (Grows) first; no tool can.',
        );
      }

      const applied = await routes
        .post<PresetApplication>(`${path}/preset-applications`, {
          stage,
          preset,
          ...(withoutGrow ? { decision: withoutGrow } : {}),
          ...(growId ? { growId } : {}),
        })
        .catch(error => {
          if (!(error instanceof RouteRefusal) || withoutGrow !== 'move_grow') throw error;
          throw new ToolRefusal(`${error.message} The climate may be set all the same: look at the devices and their plans before you try again.`);
        });
      const standing = await allOf<Device>(context, '/devices', { spaceId: id });
      const here = standing.filter(device => targetFiguresOf(device.type).length > 0);
      const lamps = standing.filter(device => device.type === 'light');
      const plans = await Promise.all(here.map(device => routes.getOrNull<Plan>(`/devices/${segment(device.id)}/plan`)));
      return {
        stage: applied.stage,
        preset: applied.preset,
        phaseRecorded: applied.phaseId !== null,
        growId: applied.growId,
        planEffect: applied.planEffect,
        devices: here.map(device => ({
          id: device.id,
          name: nameOf(device),
          set: applied.deviceIds.includes(device.id),
          online: isOnline(device),
          ...(device.configuration ? {} : { note: 'It has not sent its settings yet and takes the climate when it does.' }),
        })),
        ...(lamps.length > 0
          ? {
              lampModules: lamps.map(lamp => {
                const { lightsOn, lightsOff, brightness, overheatAt } = settingsOf(lamp, zone);
                return {
                  id: lamp.id,
                  name: nameOf(lamp),
                  lightsOn: lightsOn.now,
                  lightsOff: lightsOff.now,
                  brightness: brightness.now,
                  overheatAt: overheatAt.now,
                };
              }),
              lampNote:
                stage === 'drying' || stage === 'germination'
                  ? 'These lamps are kept dark for this stage and keep their times for afterwards.'
                  : 'The preset does not change the times of these lamps. Do their hours suit the stage, and is overheatAt well over the day temperature? Set them with change_settings.',
            }
          : {}),
        plansRunning: here.flatMap((device, index) => {
          const plan = plans[index];
          return plan?.state.status === 'running'
            ? [{ deviceId: device.id, plan: plan.name, step: plan.steps[plan.state.activeStepIndex]?.name }]
            : [];
        }),
      };
    },
  }),

  writeTool({
    name: 'record_phase',
    title: 'Record a phase of a grow',
    description:
      'Record that a grow, or some of its plants, entered a stage - now or earlier - without touching any device. To set the climate as well, use apply_climate_preset.',
    destructive: false,
    input: z.object({
      growId: z.string().min(1),
      stage: growthStage,
      startedAt: z.string().optional().describe("ISO 8601 on the account's clock. Default: now."),
      plantIds: z.array(z.string()).optional().describe('Only these plants. Default: all.'),
    }),
    run: async ({ growId, stage, startedAt, plantIds }, context) => {
      const zone = await context.zone();
      const from = startedAt ? instant(startedAt, zone) : new Date().toISOString();
      if (Date.parse(from) > Date.now() + 60_000)
        throw new ToolRefusal(`Nothing was changed. ${startedAt} has not come yet, and a phase is recorded once it has begun.`);
      const phase = await context.routes.post<Phase>(`/grows/${segment(growId)}/phases`, {
        stage,
        climate: false,
        startedAt: from,
        ...(plantIds ? { plantIds } : {}),
      });
      // A grow that stands in the stage already is answered with the phase it stands in, its own start included.
      return Date.parse(phase.startedAt) === Date.parse(from)
        ? phase
        : { ...phase, note: 'Nothing was changed: the grow is in this stage already, from the time given here. Its start is corrected in the app.' };
    },
  }),

  writeTool({
    name: 'control_plan',
    title: 'Move a plan',
    description:
      'Confirm the waiting step, skip to the next, extend the present one, pause, resume (also starts a plan that is at rest), go to a step, or stop. Resuming a plan, and confirming, skipping or going to a step while it runs, sends that step to the device within a minute if it is online. "goto" also starts a plan that is paused or at rest; "skip" leaves a paused one paused. A step with a stage also records that phase on the grow as it begins, paused or not.',
    destructive: true,
    input: z.object({
      deviceId: deviceId(),
      move: z.enum(['confirm', 'skip', 'extend', 'pause', 'resume', 'goto', 'stop']),
      extendBy: stepDuration.optional().describe('With "extend".'),
      reason: z.string().max(200).optional().describe('With "pause": shown to the person.'),
      stepId: z.string().min(1).optional().describe('With "goto": from get_plan.'),
    }),
    run: async ({ deviceId: id, move, extendBy, reason, stepId }, { routes, zone }) => {
      const path = `/devices/${segment(id)}/plan`;
      if (move === 'stop') {
        await routes.delete(path, { steps: 'keep' });
        return planAfter(await routes.get<Plan>(path), await zone());
      }
      if (move === 'extend' && !extendBy) throw new ToolRefusal('"extend" needs extendBy.');
      if (move === 'goto' && !stepId) throw new ToolRefusal('"goto" needs a stepId.');
      const body =
        move === 'extend'
          ? { kind: move, by: extendBy }
          : move === 'pause'
            ? { kind: move, reason: reason ?? null }
            : move === 'goto'
              ? { kind: move, stepId }
              : { kind: move };
      return planAfter(await routes.post<Plan>(`${path}/transitions`, body), await zone());
    },
  }),

  writeTool({
    name: 'set_plan',
    title: 'Write a plan',
    description:
      'Set or replace the whole plan of a device. Read get_plan and the guide topic "plans" first: a stage alone brings no figures, they have to be in the settings of the step. Then keep the ids of steps that stay, and show the person the new plan before you write it. A plan at rest stays at rest until control_plan "resume". A running plan goes on with the new steps at once, and the device gets the figures within a minute: pause it first to prepare a draft.',
    destructive: true,
    idempotent: true,
    input: z.object({
      deviceId: deviceId(),
      name: z.string().min(1).max(100),
      loop: z.boolean().optional().describe('Start over after the last step. Default: as the plan before it, or false.'),
      steps: z.array(writtenStep).min(1).max(60),
    }),
    run: async ({ deviceId: id, name, loop, steps }, context) => {
      const { routes } = context;
      const zone = await context.zone();
      const device = await deviceOf(context, id);
      const path = `/devices/${segment(id)}/plan`;
      const before = await routes.getOrNull<Plan>(path);
      const stored = asked(() => steps.map(step => stepToStore(step, zone)));
      for (const step of stored) {
        const was = before?.steps.find(({ id: known }) => known === step.id);
        if (!was || was.stage !== (step.stage ?? null) || was.preset !== (step.preset ?? null)) checkPreset(step.stage, step.preset);
        const unread = unreadBy(device, step, was);
        const clock = sectionOf(step.settings, 'daynight') ?? {};
        const same =
          JSON.stringify(sectionOf(was?.settings ?? {}, 'daynight') ?? {}) === JSON.stringify(clock) &&
          (was?.lightHours ?? null) === (step.lightHours ?? null);
        if (('day' in clock || 'night' in clock) && (step.lightHours ?? null) === null && !same) {
          throw new ToolRefusal(
            `Nothing was changed. The step "${step.name}" moves the hour the light comes on without lightHours. The hour it goes off would stay, and the day get longer or shorter: give lightHours as well.`,
          );
        }
        if (unread.length > 0) {
          throw new ToolRefusal(
            `Nothing was changed. The step "${step.name}" sets what this ${device.type} does not have: ${unread.join(', ')}. ` +
              'Settings go by section, like {"day":{"temperature":25,"humidity":55},"co2":{"target":900}}; see the guide topic "plans".',
          );
        }
      }
      // Whom a plan tells is the person's and stays; a new one asks in the app and mails nobody.
      const notify = before?.notify ?? { mode: 'on_confirmation', email: null, writeEntries: true };
      const after = planAfter(
        await routes.put<Plan>(path, { templateId: before?.templateId ?? null, name, loop: loop ?? before?.loop ?? false, notify, steps: stored }),
        zone,
        true,
      );
      if (after.status !== 'running') return after;
      const active = before?.steps[before.state.activeStepIndex]?.id;
      const restarted = !stored.some(step => step.id === active);
      return {
        ...after,
        note:
          'The plan was running and goes on with these steps: the device gets them within a minute.' +
          (restarted ? ' The step it was in is not among them by its id, so the present step counts from now.' : ''),
      };
    },
  }),

  writeTool({
    name: 'set_socket',
    title: 'Hold a smart socket or the light',
    description:
      'Hold a smart socket of a controller or fridge, or its own light output, on or off for a while, against what the regulation wants. Afterwards it follows its role again; "auto" ends a hold at once. Read the guide topic "sockets" first.',
    destructive: true,
    input: z.object({
      deviceId: deviceId(),
      what: z
        .union([z.object({ slot: z.number().int().min(0) }), z.object({ output: z.literal('light') })])
        .describe('A slot from get_device, or the light output.'),
      state: z.enum(['on', 'off', 'auto']),
      minutes: z.number().min(1).max(1440).optional().describe('How long, at most a day. Needed with on and off.'),
    }),
    run: async ({ deviceId: id, what, state, minutes }, context) => {
      if (state !== 'auto' && minutes === undefined) throw new ToolRefusal('Say for how many minutes.');
      checkHears(await deviceOf(context, id));
      return context.routes.post<DeviceCommandResult>(`/devices/${segment(id)}/commands`, {
        kind: 'socket_override',
        subject: 'slot' in what ? { type: 'socket', id: String(what.slot) } : { type: 'output', id: what.output },
        state,
        forSeconds: state === 'auto' ? 0 : Math.round((minutes as number) * 60),
      });
    },
  }),

  writeTool({
    name: 'device_command',
    title: 'Maintenance or restart',
    description:
      'Start maintenance (heating, drying and CO2 pause, the light dims, alarms wait) for some minutes, end it, or restart the device. Every device restarts; only a controller or fridge knows maintenance.',
    destructive: true,
    input: z.object({
      deviceId: deviceId(),
      command: z.enum(['start_maintenance', 'end_maintenance', 'restart']),
      minutes: z.number().int().min(1).max(240).default(15).describe('With start_maintenance.'),
    }),
    run: async ({ deviceId: id, command, minutes }, context) => {
      const device = await deviceOf(context, id);
      const { type } = device;
      if (command === 'restart') checkHears(device);
      if (command !== 'restart' && type !== 'controller' && type !== 'fridge') throw new ToolRefusal(`A ${type} knows no maintenance.`);
      return context.routes.post<DeviceCommandResult>(
        `/devices/${segment(id)}/commands`,
        command === 'restart' ? { kind: 'reboot' } : { kind: 'maintenance', forSeconds: command === 'end_maintenance' ? 0 : minutes * 60 },
      );
    },
  }),

  writeTool({
    name: 'save_alarm_rule',
    title: 'Create or change an alarm rule',
    description:
      'With a ruleId change that rule (only what you name), without one create a rule for the device. Messages of warning and critical rules go where the person has set them to go; an info rule sends none and only shows in the app.',
    destructive: true,
    input: z.object({
      ruleId: z.string().min(1).optional(),
      deviceId: deviceId().optional().describe('For a new rule.'),
      name: z.string().min(1).max(100).optional(),
      watch: alarmWatch.optional().describe('What is watched: a reading over "upper" or under "lower", an output’s level, or an output running.'),
      forMinutes: z.number().min(0).max(1440).optional().describe('How long it has to last before it goes off. New rule: 10.'),
      severity: severity.optional().describe('New rule: warning.'),
      repeatMinutes: z.number().min(0).max(10080).optional().describe('Say it again after this long; 0 for once. New rule: 0, a critical one 30.'),
      enabled: z.boolean().optional(),
    }),
    run: async ({ ruleId, deviceId: id, forMinutes, repeatMinutes, ...given }, { routes }) => {
      if (given.watch?.kind === 'reading' && given.watch.upper === null && given.watch.lower === null) {
        throw new ToolRefusal('Nothing was changed. A rule without "upper" and "lower" never goes off.');
      }
      const times = {
        ...(forMinutes === undefined ? {} : { forSeconds: Math.round(forMinutes * 60) }),
        ...(repeatMinutes === undefined ? {} : { repeatSeconds: Math.round(repeatMinutes * 60) }),
      };
      if (ruleId) return ruleAfter(await routes.patch<AlarmRule>(`/alarm-rules/${segment(ruleId)}`, { ...given, ...times }));
      if (!id || !given.name || !given.watch) throw new ToolRefusal('A new rule needs a deviceId, a name and a watch.');
      const rule: AlarmRuleCreate = {
        name: given.name,
        watch: given.watch,
        severity: given.severity ?? 'warning',
        enabled: given.enabled ?? true,
        forSeconds: 600,
        repeatSeconds: repeatSecondsOf(given.severity ?? 'warning'),
        cooldownSeconds: 0,
        delivery: { mode: 'routing', custom: null },
        ...times,
      };
      return ruleAfter(await routes.post<AlarmRule>(`/devices/${segment(id)}/alarm-rules`, rule));
    },
  }),

  writeTool({
    name: 'silence_alarm',
    title: 'Silence an alarm rule',
    description: 'Send no messages for a rule for a while; 0 minutes ends a silence. Alerts are still recorded.',
    destructive: false,
    idempotent: true,
    input: z.object({ ruleId: z.string().min(1).describe('From get_alarms.'), minutes: z.number().min(0).max(10080) }),
    run: async ({ ruleId, minutes }, { routes }) => {
      const path = `/alarm-rules/${segment(ruleId)}/silence`;
      if (minutes === 0) {
        await routes.delete(path);
        return { silenced: false };
      }
      return ruleAfter(await routes.put<AlarmRule>(path, { forSeconds: Math.round(minutes * 60) }));
    },
  }),

  writeTool({
    name: 'delete_alarm_rule',
    title: 'Delete an alarm rule',
    description: 'Remove an alarm rule for good. To quiet one, use silence_alarm; to rest it, save_alarm_rule with enabled false.',
    destructive: true,
    idempotent: true,
    input: z.object({ ruleId: z.string().min(1) }),
    run: async ({ ruleId }, { routes }) => {
      await routes.delete(`/alarm-rules/${segment(ruleId)}`);
      return { deleted: true };
    },
  }),

  writeTool({
    name: 'write_diary_entry',
    title: 'Write into the diary',
    description:
      'Write down something the person did or measured: watering, feeding, a measurement, training or a note. Name the grow it belongs to; its diary and its watering reminder count only what names it. Name the space alone only where no grow stands.',
    destructive: false,
    input: z.object({
      growId: z.string().min(1).optional(),
      spaceId: spaceId().optional(),
      values: writtenValues.describe('What kind of entry, with its figures. A reading’s plantId is null when it is for all plants.'),
      text: z.string().max(5000).optional(),
      occurredAt: z.string().optional().describe("ISO 8601 on the account's clock. Default: now."),
      plantIds: z.array(z.string()).optional().describe('Only these plants.'),
    }),
    run: async ({ growId, spaceId: space, values, text, occurredAt, plantIds }, context) => {
      if (!growId && !space) throw new ToolRefusal('Name a growId or a spaceId.');
      const zone = await context.zone();
      const entry = await context.routes.post<Entry>('/entries', {
        kind: values.kind,
        values,
        ...(growId ? { growId } : {}),
        ...(space ? { spaceId: space } : {}),
        ...(text ? { text } : {}),
        ...(occurredAt ? { occurredAt: instant(occurredAt, zone) } : {}),
        ...(plantIds ? { plantIds } : {}),
      });
      return { id: entry.id, kind: entry.kind, at: isoOf(entry.occurredAt, zone), text: entry.text, values: entry.values };
    },
  }),

  writeTool({
    name: 'delete_diary_entry',
    title: 'Delete a diary entry',
    description:
      'Remove one entry a person or you wrote - watering, feeding, a measurement, training, a note, a visit, a photo entry with its pictures - for instance to take back a mistake. It cannot be brought back. Phases, moves and harvests are taken back in the app.',
    destructive: true,
    idempotent: true,
    input: z.object({ entryId: z.string().min(1).describe('From get_events or write_diary_entry.') }),
    run: async ({ entryId }, { routes }) => {
      // Taking back the line of a phase, a move or a harvest takes back the thing itself.
      const { kind } = await routes.get<Entry>(`/entries/${segment(entryId)}`);
      if (!humanEntryKind.safeParse(kind).success) {
        throw new ToolRefusal(`Nothing was deleted. An entry of the kind "${kind}" stands for something that happened and is taken back in the app.`);
      }
      await routes.delete(`/entries/${segment(entryId)}`);
      return { deleted: true };
    },
  }),

  writeTool({
    name: 'create_reminder',
    title: 'Create a reminder',
    description: 'Remind the person of something in a grow or a space: every so many days, or once at a point in time.',
    destructive: false,
    input: z.object({
      about: z.object({ type: z.enum(['grow', 'space']), id: z.string().min(1) }),
      label: z.string().min(1).max(200),
      kind: reminderKind.default('custom'),
      everyDays: z.number().int().min(1).max(365).optional(),
      onceAt: z.string().optional().describe("ISO 8601 on the account's clock."),
    }),
    run: async ({ about, label, kind, everyDays, onceAt }, context) => {
      if ((everyDays === undefined) === (onceAt === undefined)) throw new ToolRefusal('Give either everyDays or onceAt.');
      const zone = await context.zone();
      return context.routes.post('/reminders', {
        subject: about,
        kind,
        label,
        everyDays: everyDays ?? null,
        onceAt: onceAt ? instant(onceAt, zone) : null,
      });
    },
  }),

  writeTool({
    name: 'complete_task',
    title: 'Tick off a task',
    description:
      'Mark a task of get_tasks as done, which writes its line into the diary. Only for something the person says is done. A plan step that waits is confirmed with control_plan instead.',
    destructive: false,
    input: z.object({ taskId: z.string().min(1), text: z.string().max(5000).optional() }),
    run: async ({ taskId, text }, { routes }) => {
      // The tick would confirm the step and send the next one's climate to the device, which is control_plan's to ask about.
      if (asked(() => parseTaskId(taskId)).source === 'plan_step') {
        throw new ToolRefusal(
          'Nothing was changed. This is a plan step that waits: confirming it starts the next step on the device. Use control_plan "confirm".',
        );
      }
      const entry = await routes.post<Entry>(`/tasks/${segment(taskId)}/completions`, text ? { text } : {});
      return { done: true, entryId: entry.id };
    },
  }),

  writeTool({
    name: 'report_problem',
    title: 'Report a problem with Terp Control',
    description:
      'Report a bug, a wish or a question about Terp Control itself (app, device, firmware, these tools) to its developers. It becomes a public issue on GitHub that nobody can take back here. ' +
      'Call it without "agreed" first: it sends nothing and answers the exact text. Show the person all of it and send it with the "agreed" code only after their yes. ' +
      'Look for a cause in the climate first (guide topic "troubleshooting"). No names, contact data, addresses or passwords; withAccount false leaves out the account. Write what happened, what was expected, when, and how to repeat it.',
    destructive: true,
    reachesOut: true,
    input: feedbackCreate.extend({
      agreed: z.string().optional().describe('The code of the preview the person has agreed to. A changed text needs a new preview.'),
    }),
    run: async ({ agreed, ...report }, { routes }) => {
      const preview = await routes.post<FeedbackPreview>('/feedback/previews', report);
      // Of what was asked, not of what is published: a device's last sign of life moves on while the person reads.
      const code = createHash('sha256').update(JSON.stringify(report)).digest('hex').slice(0, 8);
      if (agreed !== code) {
        return {
          sent: false,
          willBePublic: preview,
          next: `${agreed ? 'Nothing was sent: the text is not the one the code is for. ' : ''}Show the person the title and the whole text and say that it will be public. After their yes call again with the same values and agreed: "${code}".`,
        };
      }
      const { url } = await routes.post<FeedbackSent>('/feedback', report).catch(error => {
        // The route's own words: whether it may have arrived all the same decides about trying again.
        if (error instanceof RouteRefusal && error.status === 503) throw new ToolRefusal(error.message);
        throw error;
      });
      return { sent: true, url };
    },
  }),
];

const ruleAfter = ({ id, name, watch, forSeconds, severity: level, enabled, repeatSeconds, silencedUntil }: AlarmRule) => ({
  id,
  name,
  watch,
  forSeconds,
  severity: level,
  enabled,
  repeatSeconds,
  silencedUntil,
});

/** What is wrong with what was asked is for the assistant to read; anything thrown elsewhere is ours. */
const asked = <T>(work: () => T): T => {
  try {
    return work();
  } catch (error) {
    throw new ToolRefusal((error as Error).message);
  }
};
