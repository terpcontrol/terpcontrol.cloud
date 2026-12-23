import { growWeekOfDay, schemeDayOf } from '@fg2/shared-types/v1-schemas/feeding.js';
import { useTranslation } from 'react-i18next';
import type { GrowCard, GrowListItem, GrowthStage, SpaceOverview } from '@fg2/shared-types/v1';
import { useGrow } from '@/api/grows';
import type { Translate } from '@/i18n/i18n';
import { STAGES } from '@/ui/stages';

/** The stages a grow is harvested after: once it dries, nothing is left to wait for. */
const GROWING = STAGES.indexOf('drying');

/**
 * How far along a grow is. Where it is fed by a scheme, what is left of the
 * scheme from the week the grow is on in it is the length it is planned at:
 * `fill` is the days gone of the days planned, and what is left to the
 * scheme's last week is said. Without one nothing
 * states a length and no harvest is promised: `fill` is null, and `reached` -
 * how many of the stages the grow has entered - is all there is to draw
 * (`GrowBar`).
 */
export const useProgress = (grow: {
  growId: string;
  stage: GrowthStage | null;
  dayNumber: number | null;
}): { fill: number | null; reached: number; weeksLeft: number | null } => {
  const fed = useGrow(grow.growId).data;
  const weeks = fed?.scheme?.grid.length;
  const reached = grow.stage ? STAGES.indexOf(grow.stage) + 1 : 0;
  if (fed && weeks && grow.dayNumber !== null && reached <= GROWING) {
    const schemeDay = schemeDayOf(fed, grow.dayNumber, fed.summary.zone, fed.summary.headPlantIds);
    const daysLeft = Math.max(0, weeks * 7 - schemeDay);
    return { fill: grow.dayNumber / (grow.dayNumber + daysLeft), reached, weeksLeft: Math.max(0, weeks - growWeekOfDay(schemeDay)) };
  }
  return { fill: null, reached, weeksLeft: null };
};

/** "Tag 29" of a grow, wherever it stands beside the grow's name or stage; nothing for one that has not begun. */
export const growDay = (t: Translate, grow: { dayNumber: number | null }): string | null =>
  grow.dayNumber !== null ? t('home.card.dayN', { day: grow.dayNumber }) : null;

/**
 * "Blüte · 1 von 2 Pflanzen": a grow whose plants went their own ways, named by the stage at its head with how many
 * of its plants stand in it - the stage's week and a list of counts read as if the whole grow flowered ("Blüte,
 * Woche 1 · 1 Blüte, 1 Veg"). `said` is the stage as the caller names it. Null for a grow whose plants are all in one
 * stage, or whose counts are hidden.
 */
export const splitWords = (
  t: Translate,
  said: string,
  headline: GrowthStage | null,
  groups: readonly { stage: GrowthStage; count: number | null }[],
): string | null => {
  const counted = groups.filter(group => group.count !== 0);
  if (headline === null || counted.length < 2 || counted.some(group => group.count === null)) return null;
  const total = counted.reduce((sum, group) => sum + group.count!, 0);
  const part = counted.filter(group => group.stage === headline).reduce((sum, group) => sum + group.count!, 0);

  return part > 0 && part < total ? t('grow.splitOf', { stage: said, part, count: total }) : null;
};

/**
 * The stage a grow's plants in one place are in, as that place's own card heads them (`SpaceOverview.grows`): of a
 * split grow the plants there, whatever the rest of it does. Null where every plant there is cut.
 */
export const stageThere = (grow: GrowListItem, place: SpaceOverview | undefined): GrowthStage | null => {
  const card = place?.grows.find(one => one.growId === grow.id);
  if (!card) return grow.summary.stage;
  return card.allCut ? null : card.stage;
};

/**
 * What a running grow says in place of its phase, where the phase alone would mislead: that every plant is cut -
 * whichever stage they were cut in -, or a split's stage by its plants, "Blüte · 1 von 2 Pflanzen". Null for a grow
 * whose phase says it all. Every card and row of a grow asks here, a shared page's too; `said` is the stage where the
 * caller names it its own way.
 */
export const insteadOfPhase = (
  t: Translate,
  grow: Pick<GrowCard, 'stage' | 'allCut' | 'stageGroups'>,
  said = grow.stage ? t(`home.stage.${grow.stage}`) : '',
): string | null =>
  grow.allCut
    ? t('start.allCut')
    : splitWords(
        t,
        said,
        grow.stage,
        grow.stageGroups.map(group => ({ stage: group.stage, count: group.plantCount })),
      );

/**
 * What a grow's row and the picture card say of where it stands: its phase and
 * week, or what is said in their place (`insteadOfPhase`), and what is left
 * where a feeding scheme says how long it runs.
 * `whose` names its owner where that is somebody else.
 */
export const useGrowWords = (grow: GrowCard): { phase: string; left: string | null; whose: string | null } => {
  const { t } = useTranslation();
  const owner = useGrow(grow.growId).data?.owner;
  const { weeksLeft } = useProgress(grow);
  const said = grow.stage ? t(`home.stage.${grow.stage}`) : t('home.card.noPhase');
  return {
    phase: insteadOfPhase(t, grow) ?? (grow.stage && grow.stageWeek !== null ? [said, t('start.week', { week: grow.stageWeek })].join(' · ') : said),
    left: weeksLeft && !grow.allCut ? t('start.harvestIn', { count: weeksLeft }) : null,
    whose: owner ? t('grow.all.sharedBy', { handle: owner.handle }) : null,
  };
};
