import type { PlanStep } from '@fg2/shared-types/v1';
import { StoredPlan } from '@database/schemas/v1/plans.schema';
import type { Language } from '@common/v1/words';

/**
 * What a plan says to a person: in the mail its author asked of it, and to
 * whoever keeps the place on the channels they chose. `place` is what the place
 * its device stands in is called, which is how somebody knows which of their
 * tents is meant.
 */

export type PlanNews = 'completed' | 'looped' | 'advanced' | 'waiting';

const SAID = {
  de: {
    step: (number: number, name: string | null) => `Schritt ${number}${name ? ` „${name}“` : ''}`,
    plan: (name: string) => (name ? `Der Plan „${name}“` : 'Der Plan'),
    completed: 'Plan abgeschlossen',
    completedText: 'hat alle Schritte durchlaufen.',
    looped: (at: string) => `Plan wieder bei ${at}`,
    loopedText: 'beginnt von vorn.',
    advanced: (at: string) => `Plan jetzt bei ${at}`,
    advancedText: 'ist zum nächsten Schritt gewechselt.',
    waiting: (at: string) => `${at} wartet auf dich`,
    waitingText: 'steht still, bis du diesen Schritt bestätigst.',
  },
  en: {
    step: (number: number, name: string | null) => `step ${number}${name ? ` “${name}”` : ''}`,
    plan: (name: string) => (name ? `The plan “${name}”` : 'The plan'),
    completed: 'plan completed',
    completedText: 'has gone through all its steps.',
    looped: (at: string) => `plan back at ${at}`,
    loopedText: 'starts over.',
    advanced: (at: string) => `plan now at ${at}`,
    advancedText: 'has moved on to its next step.',
    waiting: (at: string) => `${at} is waiting for you`,
    waitingText: 'stands still until you confirm this step.',
  },
  es: {
    step: (number: number, name: string | null) => `paso ${number}${name ? ` «${name}»` : ''}`,
    plan: (name: string) => (name ? `El plan «${name}»` : 'El plan'),
    completed: 'plan completado',
    completedText: 'ha pasado por todos sus pasos.',
    looped: (at: string) => `plan de nuevo en el ${at}`,
    loopedText: 'vuelve a empezar.',
    advanced: (at: string) => `plan ahora en el ${at}`,
    advancedText: 'ha pasado al siguiente paso.',
    waiting: (at: string) => `el ${at} te está esperando`,
    waitingText: 'está parado hasta que confirmes este paso.',
  },
};

/** "Schritt 2 „Blüte“", and the number alone for a step nobody named: the editor calls a new one "Schritt 2", "Step 2" or "Paso 2" itself. */
const stepWords = (number: number, step: PlanStep, language: Language): string => {
  const name = step.name.trim();
  const own = name && !/^(Schritt|Step|Paso) \d+$/.test(name) ? name : null;

  return SAID[language].step(number, own);
};

export const planWords = (
  news: PlanNews,
  plan: StoredPlan,
  step: PlanStep | null,
  place: string,
  language: Language,
): { title: string; body: string } => {
  const said = SAID[language];
  const at = step ? stepWords(plan.state.activeStepIndex + 1, step, language) : '';
  const asked = news === 'waiting' ? step?.confirmationMessage?.trim() : null;
  const headline = news === 'completed' ? said.completed : said[news](at);

  return {
    title: `${place}: ${headline}`,
    body: [said.plan(plan.name.trim()), said[`${news}Text`], asked].filter(Boolean).join(' '),
  };
};
