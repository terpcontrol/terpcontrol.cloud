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

/** "Schritt 2 „Blüte“", and the number alone for a step nobody named: the editor calls a new one "Schritt 2" or "Step 2" itself. */
const stepWords = (number: number, step: PlanStep, language: Language): string => {
  const name = step.name.trim();
  const own = name && !/^(Schritt|Step) \d+$/.test(name) ? name : null;

  return language === 'de' ? `Schritt ${number}${own ? ` „${own}“` : ''}` : `step ${number}${own ? ` “${own}”` : ''}`;
};

export const planWords = (
  news: PlanNews,
  plan: StoredPlan,
  step: PlanStep | null,
  place: string,
  language: Language,
): { title: string; body: string } => {
  const at = step ? stepWords(plan.state.activeStepIndex + 1, step, language) : '';
  const asked = step?.confirmationMessage?.trim() ?? '';
  const name = plan.name.trim();
  const de = language === 'de';
  const called = de ? (name ? `Der Plan „${name}“` : 'Der Plan') : name ? `The plan “${name}”` : 'The plan';

  switch (news) {
    case 'completed':
      return de
        ? { title: `${place}: Plan abgeschlossen`, body: `${called} hat alle Schritte durchlaufen.` }
        : { title: `${place}: plan completed`, body: `${called} has gone through all its steps.` };
    case 'looped':
      return de
        ? { title: `${place}: Plan wieder bei ${at}`, body: `${called} beginnt von vorn.` }
        : { title: `${place}: plan back at ${at}`, body: `${called} starts over.` };
    case 'advanced':
      return de
        ? { title: `${place}: Plan jetzt bei ${at}`, body: `${called} ist zum nächsten Schritt gewechselt.` }
        : { title: `${place}: plan now at ${at}`, body: `${called} has moved on to its next step.` };
    case 'waiting':
      return de
        ? {
            title: `${place}: ${at} wartet auf dich`,
            body: [`${called} steht still, bis du diesen Schritt bestätigst.`, asked].filter(Boolean).join(' '),
          }
        : {
            title: `${place}: ${at} is waiting for you`,
            body: [`${called} stands still until you confirm this step.`, asked].filter(Boolean).join(' '),
          };
  }
};
