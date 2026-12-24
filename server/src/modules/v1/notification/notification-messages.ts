import type { PlanStep, Task } from '@fg2/shared-types/v1';
import { alertCategory } from '@fg2/shared-types/v1-schemas/alert-routing.js';
import { localOf } from '@common/v1/local-time';
import { Named, placeCalled } from '@common/v1/names.service';
import { clockWords, type Language } from '@common/v1/words';
import { StoredAlarmRule } from '@database/schemas/v1/alarm-rules.schema';
import { StoredAlert } from '@database/schemas/v1/alerts.schema';
import { MediaDocument } from '@database/schemas/v1/media.schema';
import { StoredPlan } from '@database/schemas/v1/plans.schema';
import { AlarmEvent } from '@modules/alarm/alarm.types';
import { alarmWords } from '@modules/alarm/alarm-words';
import { planWords } from '@modules/v1/plan/plan-words';
import { News } from './notification.types';

/**
 * What a notification says, in one place for every channel.
 *
 * A push notification, a mail, a chat message and a webhook payload all carry
 * the same two lines, because they are the same message: somebody reading a
 * tent's alarm in a chat and the same person reading it in their inbox an hour
 * later should not have to work out that it was one event.
 *
 * These are sentences rather than message keys. The diary's own lines carry
 * `message { key, params }` and the app translates them, but a notification
 * leaves the app - a mail and a chat message are read where no translator is -
 * so it is written out here, in the language of the account it goes to, with
 * the names the app has for a place, a device and a rule (Chris, 2026-12-22).
 */

/**
 * Null for an alarm that is not announced at all. The row is the contract's
 * `alertCategory`, read off the alert rather than the rule so that a resolution
 * lands in the row the alarm was announced in however the rule has been edited
 * since.
 */
export const alertAnnouncement = (
  event: AlarmEvent,
  alert: StoredAlert,
  rule: StoredAlarmRule | null,
  value: number | null,
  named: Named,
): News | null => {
  const category = alertCategory(alert.severity);
  if (!category) return null;

  return {
    category,
    subject: { type: 'alert', id: alert.id },
    // That something is over is worth knowing and never worth waking up for,
    // which is the same rule the diary line follows: the all-clear of a
    // critical alarm goes out on the same row of the grid, and quiet hours
    // hold it back as they hold back any other news.
    severity: event === 'resolved' ? 'info' : alert.severity,
    words: reader => alarmWords(event, alert, rule, value, named, reader),
  };
};

const SAID = {
  de: {
    due: 'Fällig seit',
    week: (day: string) => `die Woche bis ${day}`,
    film: 'Eine Woche Bilder als Film.',
    watch: (link: string) => ` Ansehen: ${link}`,
    day: 'd. LLLL yyyy',
  },
  en: {
    due: 'Due since',
    week: (day: string) => `the week to ${day}`,
    film: 'A week of pictures, rolled up into one film.',
    watch: (link: string) => ` Watch it: ${link}`,
    day: 'd LLLL yyyy',
  },
  es: {
    due: 'Pendiente desde',
    week: (day: string) => `la semana hasta el ${day}`,
    film: 'Una semana de imágenes en un solo vídeo.',
    watch: (link: string) => ` Ver: ${link}`,
    day: "d 'de' LLLL 'de' yyyy",
  },
};

/** A task by what a message needs of it: what it is called, of which grow or place it is and since when it is wanted. */
export const taskAnnouncement = (task: Pick<Task, 'id' | 'label' | 'dueAt'>, of: string | null): News => ({
  category: 'tasks',
  subject: { type: 'task', id: task.id },
  severity: 'info',
  words: reader => ({
    title: of ? `${of}: ${task.label}` : task.label,
    body: `${SAID[reader.language].due} ${clockWords(new Date(task.dueAt), reader)}`,
  }),
});

/** A plan standing still until somebody answers it. The step's own message is the whole of what they were asked, where it has one. */
export const planAnnouncement = (plan: StoredPlan, step: PlanStep, named: Named): News => ({
  category: 'plan',
  subject: { type: 'plan', id: askOf(plan) },
  severity: 'info',
  words: ({ language }) => planWords('waiting', plan, step, placeCalled(named, language), language),
});

/**
 * Which ask this is, which is what the log remembers so that a step waiting for
 * a week is not announced every twenty seconds.
 *
 * The plan alone would be too coarse - a plan asks about each of its steps in
 * turn, and the second question would be swallowed by the answer to the first -
 * and the step index alone too coarse again, because a looping plan comes back
 * to the same step and has to be able to ask about it a second time. What makes
 * one ask is therefore the step *and* the moment that step started running,
 * which is set once when the plan reaches it and is the same instant for every
 * reader of the plan.
 */
const askOf = (plan: StoredPlan): string => `${plan.id}:${plan.state.activeStepIndex}:${plan.state.stepStartedAt?.getTime() ?? 0}`;

/**
 * The week, as a film. The link is the app's own address for it and is absent
 * where this install has not been told where its app is served; the message
 * then says what there is to watch and leaves it to be found, which is better
 * than sending anybody to an address nobody has stated.
 *
 * The day named is the last frame's on the clock of the camera's owner (`zone`),
 * which is the one the week was cut by, whoever reads.
 */
export const weeklyTimelapseAnnouncement = (
  film: Pick<MediaDocument, 'id' | 'capturedAt' | 'endsAt'>,
  camera: { id: string; name: string },
  link: string | null,
  zone: string | null = null,
): News => ({
  category: 'weekly_timelapse',
  subject: { type: 'media', id: film.id },
  // The film is watched on the page of the camera that shot it, which is why
  // the camera is named beside the subject: a tap on the push has nowhere else
  // to go from a film's id alone.
  cameraId: camera.id,
  severity: 'info',
  words: ({ language }) => {
    const said = SAID[language];
    return {
      title: `${camera.name}: ${said.week(dayOf(film.endsAt ?? film.capturedAt, zone, language))}`,
      body: `${said.film}${link ? said.watch(link) : ''}`,
    };
  },
});

/** The day in the owner's zone, where the week was cut; UTC where the account names none. */
const dayOf = (at: Date, zone: string | null, language: Language): string => localOf(at, zone).setLocale(language).toFormat(SAID[language].day);
