import { z } from 'zod';
import type {
  AlarmRule,
  AlarmRuleCreate,
  Device,
  DeviceCommandResult,
  DeviceConfigurationEnvelope,
  Entry,
  Plan,
  PlanTransition,
  PresetApplication,
} from '@fg2/shared-types/v1';
import {
  PRESETS_OF_STAGE,
  TARGET_RANGES,
  alarmWatch,
  configurationFieldsOf,
  entryValuesDraft,
  growDecision,
  growthStage,
  planStepInput,
  reminderKind,
  severity,
  stepDuration,
} from '@fg2/shared-types/v1-schemas';
import { segment } from './route-calls';
import { settingToStore, settingsOf, targetFiguresOf, targetsOf, withTargets } from './settings';
import { instantOf, isoOf } from './times';
import { Tool, ToolContext, ToolRefusal, deviceId, deviceOf, isOnline, spaceId, writeTool } from './tool-kit';

const target = (path: keyof typeof TARGET_RANGES, what: string) => {
  const { min, max } = TARGET_RANGES[path];
  return z.number().min(min).max(max).optional().describe(`${what}, ${min} to ${max}.`);
};

const presets = Object.entries(PRESETS_OF_STAGE)
  .map(([stage, names]) => `${stage}: ${(names ?? []).join(', ')}`)
  .join('; ');

const presetInput = z.string().nullable().default(null).describe(`Refines the stage, or null for the stage itself. ${presets}.`);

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

/**
 * A running plan sends its step again every hour, so a target set beside it is
 * gone by the next one. Which of the two gives way is the person's to say: the
 * change is refused with that question unless the assistant brings an answer.
 */
const heedPlan = async ({ routes }: ToolContext, id: string, ifPlanRuns: IfPlanRuns): Promise<'none' | 'paused' | 'left_running'> => {
  const path = `/devices/${segment(id)}/plan`;
  const plan = await routes.getOrNull<Plan>(path);
  if (plan?.state.status !== 'running') return 'none';
  if (ifPlanRuns === 'refuse') {
    throw new ToolRefusal(
      `Nothing was changed. The plan "${plan.name}" is running on this device and would undo the change within the hour. ` +
        'Ask the person: pause the plan (ifPlanRuns: "pause"), or change the step itself with set_plan? "leave_running" sets it only until the plan sends its step again.',
    );
  }
  if (ifPlanRuns === 'leave_running') return 'left_running';
  const pause: PlanTransition = { kind: 'pause', reason: 'Changed by an AI assistant' };
  await routes.post<Plan>(`${path}/transitions`, pause);
  return 'paused';
};

const ifPlanRuns = z
  .enum(['refuse', 'pause', 'leave_running'])
  .default('refuse')
  .describe('What to do with a plan running on the device, which would undo the change. Ask the person before you choose anything but "refuse".');

const planAfter = (plan: Plan) => ({
  name: plan.name,
  status: plan.state.status,
  activeStepIndex: plan.state.activeStepIndex,
  steps: plan.steps.map(({ id, name, duration }) => ({ id, name, duration })),
});

export const WRITE_TOOLS: readonly Tool[] = [
  writeTool({
    name: 'set_targets',
    title: 'Set climate targets',
    description:
      'Set the targets a controller or fridge holds: temperature and humidity by day and night, CO2, the light limit, when the light comes on and for how long. An AIR fan takes temperature and humidity. Only what you name changes. For the figures of a growth stage use apply_climate_preset instead.',
    destructive: true,
    idempotent: true,
    input: z.object({
      deviceId: deviceId(),
      dayTemperature: target('day.temperature', '°C by day'),
      nightTemperature: target('night.temperature', '°C by night'),
      dayHumidity: target('day.humidity', '% relative humidity by day'),
      nightHumidity: target('night.humidity', '% relative humidity by night'),
      co2: target('co2.target', 'ppm; 400 is outdoor air, so no dosing'),
      lightLimit: target('lights.limit', '% of the lamp at most'),
      lightsOnAt: z.string().optional().describe("When the light comes on, HH:MM on the account's clock."),
      lightHours: z.number().min(0).max(24).optional().describe('Hours the light stays on. Decides whether photoperiod plants flower.'),
      ifPlanRuns,
    }),
    run: async ({ deviceId: id, ifPlanRuns: choice, ...wanted }, context) => {
      const zone = await context.zone();
      const device = await deviceOf(context, id);
      if (targetFiguresOf(device.type).length === 0) {
        throw new ToolRefusal(
          `A ${device.type} holds no climate targets. Its switch points, times and brightness are settings: use change_settings.`,
        );
      }
      if (Object.values(wanted).every(value => value === undefined)) throw new ToolRefusal('Name at least one target.');

      // Worked out before the plan is touched, so that a figure that is refused pauses nothing.
      const configuration = asked(() => withTargets(device, wanted, zone));
      const before = targetsOf(device, zone);
      const after = targetsOf({ ...device, configuration }, zone);
      const changed = before && after ? changesBetween(before, after) : {};
      if (Object.keys(changed).length === 0) return { changed, note: 'It is set to exactly that already.' };

      const plan = await heedPlan(context, id, choice);
      try {
        await context.routes.put<DeviceConfigurationEnvelope>(`/devices/${segment(id)}/configuration`, { configuration });
      } catch (error) {
        // A change that did not happen leaves the plan as it was, too.
        if (plan === 'paused') await context.routes.post<Plan>(`/devices/${segment(id)}/plan/transitions`, { kind: 'resume' });
        throw error;
      }
      return {
        changed,
        plan,
        ...(device.control?.running === false ? { regulating: 'The device does not regulate at the moment (setting "control" is off).' } : {}),
        ...(device.control?.drying
          ? { drying: 'The device is drying: it holds the night targets round the clock and keeps the day for later.' }
          : {}),
        ...reaches(device),
      };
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
          z.union([z.number(), z.boolean(), z.string(), z.array(z.object({ at: z.string(), minutes: z.number().int().positive() }))]),
        )
        .describe('Setting name to its new value. Times of day are "HH:MM" on the account\'s clock.'),
    }),
    run: async ({ deviceId: id, settings }, context) => {
      const zone = await context.zone();
      const device = await deviceOf(context, id);
      const offered = Object.keys(configurationFieldsOf(device.type));
      const unknown = Object.keys(settings).filter(name => !offered.includes(name));
      if (unknown.length > 0) throw new ToolRefusal(`This ${device.type} has no setting ${unknown.join(', ')}. It has: ${offered.join(', ')}.`);
      if (Object.keys(settings).length === 0) throw new ToolRefusal('Name at least one setting.');

      const set = asked(() => Object.fromEntries(Object.entries(settings).map(([name, value]) => [name, settingToStore(name, value, zone)])));
      const after = await context.routes.patch<Device>(`/devices/${segment(id)}/configuration`, { set });
      const plain = (of: Device) => Object.fromEntries(Object.entries(settingsOf(of, zone)).map(([name, { now }]) => [name, now]));
      return { changed: changesBetween(plain(device), plain(after)), ...reaches(after) };
    },
  }),

  writeTool({
    name: 'apply_climate_preset',
    title: 'Set a space to a growth stage',
    description:
      'Put a whole space on the climate of a growth stage: writes the figures to its devices, moves the alarm limits, and records the phase of the grow there. A running plan moves on or is paused, see planEffect. If the answer says growDecisionNeeded, the climate is set but nothing is recorded yet: ask the person which of the decisions applies and call again with it.',
    destructive: true,
    input: z.object({
      spaceId: spaceId(),
      stage: growthStage,
      preset: presetInput,
      decision: growDecision.optional().describe('Only after growDecisionNeeded.'),
      growId: z.string().min(1).optional().describe('With decision "move_grow": the grow to move here.'),
    }),
    run: ({ spaceId: id, ...body }, { routes }) => routes.post<PresetApplication>(`/spaces/${segment(id)}/preset-applications`, body),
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
      return context.routes.post(`/grows/${segment(growId)}/phases`, {
        stage,
        climate: false,
        ...(startedAt ? { startedAt: instant(startedAt, zone) } : {}),
        ...(plantIds ? { plantIds } : {}),
      });
    },
  }),

  writeTool({
    name: 'control_plan',
    title: 'Move a plan',
    description:
      'Confirm the waiting step, skip to the next, extend the present one, pause, resume (also starts a plan that is at rest), go to a step, or stop. Resuming, skipping and going to a step send that step to the device within a minute.',
    destructive: true,
    input: z.object({
      deviceId: deviceId(),
      move: z.enum(['confirm', 'skip', 'extend', 'pause', 'resume', 'goto', 'stop']),
      extendBy: stepDuration.optional().describe('With "extend".'),
      reason: z.string().max(200).optional().describe('With "pause": shown to the person.'),
      stepId: z.string().min(1).optional().describe('With "goto": from get_plan.'),
    }),
    run: async ({ deviceId: id, move, extendBy, reason, stepId }, { routes }) => {
      const path = `/devices/${segment(id)}/plan`;
      if (move === 'stop') {
        await routes.delete(path, { steps: 'keep' });
        return planAfter(await routes.get<Plan>(path));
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
      return planAfter(await routes.post<Plan>(`${path}/transitions`, body));
    },
  }),

  writeTool({
    name: 'set_plan',
    title: 'Write a plan',
    description:
      'Set or replace the whole plan of a device. Read get_plan and the guide topic "plans" first, keep the ids of steps that stay, and show the person the new plan before you write it. It does not start the plan; control_plan "resume" does.',
    destructive: true,
    idempotent: true,
    input: z.object({
      deviceId: deviceId(),
      name: z.string().min(1).max(100),
      loop: z.boolean().default(false).describe('Start over after the last step.'),
      steps: z.array(planStepInput).min(1).max(60),
    }),
    run: async ({ deviceId: id, name, loop, steps }, { routes }) => {
      const path = `/devices/${segment(id)}/plan`;
      const before = await routes.getOrNull<Plan>(path);
      // Whom a plan tells is the person's and stays; a new one asks in the app and mails nobody.
      const notify = before?.notify ?? { mode: 'on_confirmation', email: null, writeEntries: true };
      return planAfter(await routes.put<Plan>(path, { templateId: before?.templateId ?? null, name, loop, notify, steps }));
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
    run: async ({ deviceId: id, what, state, minutes }, { routes }) => {
      if (state !== 'auto' && minutes === undefined) throw new ToolRefusal('Say for how many minutes.');
      return routes.post<DeviceCommandResult>(`/devices/${segment(id)}/commands`, {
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
      'Start maintenance (heating, drying and CO2 pause, the light dims, alarms wait) for some minutes, end it, or restart the device. A controller or fridge only takes maintenance.',
    destructive: true,
    input: z.object({
      deviceId: deviceId(),
      command: z.enum(['start_maintenance', 'end_maintenance', 'restart']),
      minutes: z.number().int().min(1).max(240).default(15).describe('With start_maintenance.'),
    }),
    run: ({ deviceId: id, command, minutes }, { routes }) =>
      routes.post<DeviceCommandResult>(
        `/devices/${segment(id)}/commands`,
        command === 'restart' ? { kind: 'reboot' } : { kind: 'maintenance', forSeconds: command === 'end_maintenance' ? 0 : minutes * 60 },
      ),
  }),

  writeTool({
    name: 'save_alarm_rule',
    title: 'Create or change an alarm rule',
    description:
      'With a ruleId change that rule (only what you name), without one create a rule for the device. Messages go where the person has set them to go.',
    destructive: true,
    input: z.object({
      ruleId: z.string().min(1).optional(),
      deviceId: deviceId().optional().describe('For a new rule.'),
      name: z.string().min(1).max(100).optional(),
      watch: alarmWatch.optional().describe('What is watched: a reading over "upper" or under "lower", an output’s level, or an output running.'),
      forMinutes: z.number().min(0).max(1440).optional().describe('How long it has to last before it goes off. New rule: 10.'),
      severity: severity.optional().describe('New rule: warning.'),
      repeatMinutes: z.number().min(0).max(10080).optional().describe('Say it again after this long; 0 for once. New rule: 0.'),
      enabled: z.boolean().optional(),
    }),
    run: async ({ ruleId, deviceId: id, forMinutes, repeatMinutes, ...given }, { routes }) => {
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
        repeatSeconds: 0,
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
      'Write down something the person did or measured: watering, feeding, a measurement, training or a note. Name the grow or the space it belongs to.',
    destructive: false,
    input: z.object({
      growId: z.string().min(1).optional(),
      spaceId: spaceId().optional(),
      values: entryValuesDraft.describe('What kind of entry, with its figures. A reading’s plantId is null when it is for all plants.'),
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
    description: 'Remove one entry a person or you wrote, for instance to take back a mistake. It cannot be brought back.',
    destructive: true,
    idempotent: true,
    input: z.object({ entryId: z.string().min(1).describe('From get_events or write_diary_entry.') }),
    run: async ({ entryId }, { routes }) => {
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
    description: 'Mark a task of get_tasks as done, which writes its line into the diary. Only for something the person says is done.',
    destructive: false,
    input: z.object({ taskId: z.string().min(1), text: z.string().max(5000).optional() }),
    run: async ({ taskId, text }, { routes }) => {
      const entry = await routes.post<Entry>(`/tasks/${segment(taskId)}/completions`, text ? { text } : {});
      return { done: true, entryId: entry.id };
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
