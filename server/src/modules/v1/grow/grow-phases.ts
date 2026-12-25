import { type StageSpan, growDayAt, growDayUpTo, growOriginOf, stageSpansOf } from '@fg2/shared-types/v1-schemas';
import { livedStays, spellsOf } from '@common/v1/grow-sight';
import { GrowDocument, PhaseDocument } from '@database/schemas/v1/grows.schema';

/**
 * The phases of a grow as stretches of time: what its chapters are told by and what its phase films are cut by, so that
 * a film the builder made of a phase is of the very stretch the chapter tells.
 */

/** One stretch of the grow at one stage: the shared span with its phase. */
export type Chapter = StageSpan<PhaseDocument>;

/** Every stretch of the grow at one stage, a split's too, oldest first. */
export const chaptersOf = (grow: GrowDocument, horizon: Date, zone: string | null): Chapter[] =>
  [...stageSpansOf(grow, horizon, zone), ...splitSpansOf(grow, horizon, zone)].sort(
    (one, other) => one.startsAt.getTime() - other.startsAt.getTime(),
  );

/** Where the plants of a chapter stood: a split's own, everybody's otherwise. */
export const placementsOf = (chapter: Pick<Chapter, 'phase'>, grow: Pick<GrowDocument, 'placements'>): GrowDocument['placements'] => {
  const split = chapter.phase.plantIds;
  return split ? grow.placements.filter(one => one.plantIds === null || one.plantIds.some(id => split.includes(id))) : grow.placements;
};

/** A phase as far as the plants in it stood in one place; one still going there has no end. */
export interface PhaseStay {
  spaceId: string;
  startsAt: Date;
  endsAt: Date | null;
}

/** The phases of a grow stay by stay: one the grow moved in is a stretch in each place. */
export const phaseStaysOf = (grow: GrowDocument, now: Date): PhaseStay[] =>
  chaptersOf(grow, grow.endedAt ?? now, null).flatMap(chapter =>
    livedStays({ placements: placementsOf(chapter, grow), endedAt: grow.endedAt }).flatMap(({ spaceId, startedAt, endedAt }) => {
      const startsAt = startedAt > chapter.startsAt ? startedAt : chapter.startsAt;
      const endsAt = endedAt && chapter.endsAt ? (endedAt < chapter.endsAt ? endedAt : chapter.endsAt) : (endedAt ?? chapter.endsAt);
      return spaceId !== null && (endsAt === null || endsAt > startsAt) ? [{ spaceId, startsAt, endsAt }] : [];
    }),
  );

/** A grow as far as it stood in one place, and what a film of that is cut by. */
export interface GrowStay extends PhaseStay {
  /** When the phases of the whole grow began, oldest first. */
  phasesFrom: Date[];
  /** Every stay of the grow, this one too: whichever camera and place its films are of, they go through its days at one pace. */
  stays: PhaseStay[];
  /** Whether the grow is over, and lasts no longer. */
  over: boolean;
}

/** The stays of all the plants of a grow, and those of the ones that remained there as others were moved away. */
export const wholeStaysOf = (stays: GrowDocument['placements']): GrowDocument['placements'] => {
  const spells = spellsOf(stays);
  const spellOf = (stay: GrowDocument['placements'][number]) =>
    spells.find(
      ({ spaceId, startedAt, endedAt }) => spaceId === stay.spaceId && startedAt <= stay.startedAt && (endedAt === null || stay.startedAt <= endedAt),
    );
  const whole = stays.filter(stay => stay.plantIds === null);
  return stays.filter(stay => whole.some(one => one.startedAt <= stay.startedAt && spellOf(one) === spellOf(stay)));
};

/**
 * The stays of a whole grow, as long as any of its plants remained in the place; where plants of a split went is left out.
 * None where it went through one phase in one place: the film of that phase is the grow's then.
 */
export const growStaysOf = (grow: GrowDocument, now: Date): GrowStay[] => {
  const origin = growOriginOf(grow);
  const stays = spellsOf(wholeStaysOf(livedStays(grow))).flatMap(({ spaceId, startedAt, endedAt }) => {
    const startsAt = startedAt > origin ? startedAt : origin;
    return spaceId !== null && (endedAt === null || endedAt > startsAt) ? [{ spaceId, startsAt, endsAt: endedAt }] : [];
  });
  const phases = phaseStaysOf(grow, now);
  const isAPhases = (stay: PhaseStay): boolean =>
    phases.some(one => one.spaceId === stay.spaceId && +one.startsAt === +stay.startsAt && one.endsAt?.getTime() === stay.endsAt?.getTime());
  if (stays.length === 0 || (stays.length === 1 && isAPhases(stays[0]))) return [];

  const phasesFrom = stageSpansOf(grow, grow.endedAt ?? now, null).map(phase => phase.startsAt);
  return stays.map(stay => ({ ...stay, phasesFrom, stays, over: grow.endedAt !== null }));
};

/**
 * The chapters of a split: a phase only some of the plants entered - two of four
 * gone into flowering while the rest stays in veg - is a chapter of its own, from
 * its start to the next phase any of its plants entered or the grow's end. The
 * grow's own chapters (`stageSpansOf`) leave it out, as a span of half the plants
 * would say the grow flowered; told nowhere, the Bericht of a grow split into
 * flowering said only "Veg". It lies over the grow's chapters rather than in
 * their partition.
 */
const splitSpansOf = (grow: GrowDocument, horizon: Date, zone: string | null): Chapter[] => {
  const origin = growOriginOf(grow);
  const lastDay = growDayUpTo(origin, horizon, zone);
  const phases = grow.phases.filter(phase => phase.startedAt.getTime() <= horizon.getTime());

  return phases.flatMap(phase => {
    const plantIds = phase.plantIds;
    if (plantIds === null) return [];
    const next = phases
      .filter(other => other.startedAt > phase.startedAt && (other.plantIds === null || other.plantIds.some(id => plantIds.includes(id))))
      .sort((one, other) => one.startedAt.getTime() - other.startedAt.getTime())[0];
    const dayFrom = growDayAt(origin, phase.startedAt, zone);
    const dayTo = next ? Math.max(dayFrom, growDayAt(origin, next.startedAt, zone) - 1) : Math.max(dayFrom, lastDay);

    return [
      {
        phase,
        stage: phase.stage,
        startsAt: phase.startedAt,
        endsAt: next?.startedAt ?? grow.endedAt,
        dayFrom,
        dayTo,
        dayCount: dayTo - dayFrom + 1,
      },
    ];
  });
};
