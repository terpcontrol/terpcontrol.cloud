import { describe, expect, it } from 'vitest';
import type { GrowListItem, GrowthStage } from '@fg2/shared-types/v1';
import { schemeDayOf, schemePlaceOf, schemeWeekAt, type FedGrow } from '@fg2/shared-types/v1-schemas/feeding.js';
import { schemeStep } from '@/log/defaults';

/**
 * Which week of its feeding scheme a grow is on. The scheme here flips in week 4, on the grow's day 22, and its
 * flowering weeks begin with the grow's own, whenever that is.
 */
const onDay = (day: number, hour = 9): string => new Date(Date.UTC(2026, 7, day, hour)).toISOString();
const phase = (stage: GrowthStage, day: number, plantIds: string[] | null = null) => ({ stage, startedAt: onDay(day), plantIds });
const grow = (phases: FedGrow['phases'], over: Partial<FedGrow> = {}): FedGrow => ({
  type: 'photoperiod',
  startedAt: onDay(1),
  phases,
  scheme: { flipWeek: 4 },
  ...over,
});
const weekOn = (fed: FedGrow, day: number, plantIds?: string[]) => schemeWeekAt(fed, onDay(day, 12), 'UTC', plantIds);

describe('the week of a scheme a grow is on', () => {
  it('is the grow´s own week where the flip comes when the scheme has it', () => {
    const fed = grow([phase('seedling', 1), phase('vegetative', 8), phase('flowering', 22)]);
    expect([1, 8, 21, 22, 29].map(day => weekOn(fed, day))).toEqual([1, 2, 3, 4, 5]);
  });

  it('skips the weeks left before the flip where it comes earlier', () => {
    const fed = grow([phase('vegetative', 1), phase('flowering', 10)]);
    expect([9, 10, 16, 17].map(day => weekOn(fed, day))).toEqual([2, 4, 4, 5]);
  });

  it('holds the last week before the flip where it comes later, and goes on from the flip', () => {
    const fed = grow([phase('vegetative', 1), phase('flowering', 50)]);
    expect([21, 22, 49, 50, 57].map(day => weekOn(fed, day))).toEqual([3, 3, 3, 4, 5]);
  });

  /** The day of the flip is flower from its midnight on, as every day of the grow is one date. */
  it('counts the whole day of the flip as flower', () => {
    const fed = grow([phase('vegetative', 1), { ...phase('flowering', 10), startedAt: onDay(10, 18) }]);
    expect(schemeWeekAt(fed, onDay(10, 8), 'UTC')).toBe(4);
  });

  it('begins on the flowering weeks where the grow began in flower', () => {
    expect(weekOn(grow([phase('flowering', 1)]), 1)).toBe(4);
  });

  it('goes back before the flip where the grow is put back into veg, and starts its flower again', () => {
    const fed = grow([phase('vegetative', 1), phase('flowering', 22), phase('vegetative', 36), phase('flowering', 60)]);
    expect([35, 36, 59, 60].map(day => weekOn(fed, day))).toEqual([5, 3, 3, 4]);
  });

  it('stays in the flower weeks through a second phase of it and while the grow dries', () => {
    const fed = grow([phase('vegetative', 1), phase('flowering', 22), phase('flowering', 40), phase('drying', 50)]);
    expect([43, 50].map(day => weekOn(fed, day))).toEqual([7, 8]);
  });

  it('is the grow´s own week for an autoflower, a scheme without a flip and a grow without a phase', () => {
    const early = [phase('vegetative', 1), phase('flowering', 10)];
    expect(weekOn(grow(early, { type: 'autoflower' }), 12)).toBe(2);
    expect(weekOn(grow(early, { scheme: { flipWeek: null } }), 12)).toBe(2);
    expect(weekOn(grow([]), 43)).toBe(7);
  });

  it('never falls before the first week, also where a scheme begins with its flower', () => {
    expect(weekOn(grow([phase('vegetative', 1)], { scheme: { flipWeek: 1 } }), 20)).toBe(1);
  });

  it('follows the plants the can is for, and the least far along of several', () => {
    const fed = grow([phase('vegetative', 1), phase('flowering', 10, ['a']), phase('flowering', 17, ['b'])]);
    expect(weekOn(fed, 17, ['a'])).toBe(5);
    expect(weekOn(fed, 17, ['a', 'b'])).toBe(4);
    expect(weekOn(fed, 17, ['a', 'c'])).toBe(3);
    // Nobody named is what the whole grow went through.
    expect(weekOn(fed, 17)).toBe(3);
  });

  /** Two of three went ahead and a later phase then took in every plant: read by the grow's own phases alone they began flower again. */
  it('keeps the flip a plant had where a later phase of flower is the whole grow´s', () => {
    const fed = grow([phase('vegetative', 1), phase('flowering', 10, ['a']), phase('flowering', 31)]);
    expect(weekOn(fed, 31, ['a'])).toBe(7);
  });

  it('says that the scheme waits from the day its flowering would begin until the flip', () => {
    const waits = (fed: FedGrow, day: number) => schemePlaceOf(fed, day, 'UTC').held;
    const late = grow([phase('vegetative', 1), phase('flowering', 50)]);
    expect([21, 22, 49, 50].map(day => waits(late, day))).toEqual([false, true, true, false]);
    expect(waits(grow([phase('vegetative', 1)], { scheme: { flipWeek: 1 } }), 3)).toBe(true);
    expect(waits(grow([phase('vegetative', 1)], { type: 'autoflower' }), 40)).toBe(false);
  });

  it('counts days as well, for what is left of the scheme', () => {
    expect(schemeDayOf(grow([phase('vegetative', 1), phase('flowering', 10)]), 12, 'UTC')).toBe(24);
  });
});

describe('the row the feed sheet is dosed from', () => {
  const split = {
    ...grow([phase('vegetative', 1), phase('flowering', 10, ['b', 'c'])]),
    scheme: { flipWeek: 4, grid: [2, 3, 4, 5].map(week => ({ week, stage: null, amounts: [] })) },
    summary: {
      zone: 'UTC',
      headPlantIds: ['b', 'c'],
    },
  } as unknown as GrowListItem;

  it('is that of the plants the line names, and of those the grow is headed by where it names none', () => {
    const at = new Date(onDay(12));
    expect(schemeStep(split, at, ['a'])?.week).toBe(2);
    expect(schemeStep(split, at, ['b'])?.week).toBe(4);
    expect(schemeStep(split, at, [])?.week).toBe(4);
  });
});
