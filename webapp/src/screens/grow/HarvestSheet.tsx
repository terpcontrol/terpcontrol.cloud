import { DateTime } from 'luxon';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import type { GrowListItem, Plant } from '@fg2/shared-types/v1';
import { growOriginOf } from '@fg2/shared-types/v1-schemas/feeding.js';
import { serverNow } from '@/api/clock';
import { useUpdateGrow } from '@/api/grows';
import { useHarvest, useHarvests, useTakeHarvestBack } from '@/api/lifecycle';
import { useLog } from '@/log/log-context';
import { Sheet } from '@/ui/Sheet';
import { instantOf } from '@/ui/age';
import { typedFigure } from '@/ui/figures';
import { Help } from '@/ui/Help';
import { Refused } from '@/ui/PageState';
import { Block, WhenField } from '@/ui/SheetParts';
import ui from '@/ui/ui.module.css';
import { calendarDay, DAY, useZone, zonedAt } from '@/ui/zone';
import { namesOf, shareNote, weightDoubt, weightLine, weightRefusal, weightsOf } from './harvest';
import { PlantPicker } from './PlantPicker';
import styles from './Lifecycle.module.css';

/**
 * Cutting plants down, all at once or a few at a time.
 *
 * The two weights are totals for what came down together, because that is what
 * a scale says; the model keeps a weight per plant so that a staggered harvest
 * adds up instead of being counted twice, so the server shares the total out
 * over the plants named. The sheet says so beforehand; once it is opened again
 * it lists what came down as the diary does - each harvest with its plants and
 * the amounts typed in -, the one yield every page states.
 *
 * The last plant to come down ends the grow, on the day of the harvest rather
 * than the day it was typed in. That is the one thing here that cannot be taken
 * back with another tap, so the sheet says it in the note and again on the
 * button before either is pressed.
 *
 * A grow whose record carries no plants is the third case and not the second.
 * "Every plant has already come down" is drawn from an empty list of standing
 * plants, and a migrated grow has an empty list because it never had plants at
 * all - so a grow in its fourth week of flower was being told its harvest was
 * over. It is also the one sheet that can end a grow, because the server ends
 * one when its last plant is cut, so saying the false thing here left those
 * grows with no way to be finished anywhere in the app. Such a grow therefore
 * says what its Plants tab says, and is offered the end itself: a date and the
 * grow's `endedAt`, which is what a harvest would have written anyway.
 *
 * A running grow whose plants have all come down is offered the same end: one
 * reopened after its last harvest has nothing left to cut, and without it the
 * reopening was a door that only opened one way.
 */
/** Which plants the sheet opens on, for a caller that is already about one of them; the grow page names none and the scope is the grow's. */
export function HarvestSheet({
  grow,
  plants,
  preselect,
  onClose,
}: {
  grow: GrowListItem;
  plants: Plant[];
  preselect?: string[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const zone = useZone();
  const harvest = useHarvest(grow.id);
  const takeBack = useTakeHarvestBack();
  const { tell } = useLog();

  const [chosen, setChosen] = useState<string[] | null>(preselect ?? null);
  // Now as the server reckons it, which is the clock the day field's cap is on.
  const [at, setAt] = useState(() => serverNow().toJSDate());
  const [wet, setWet] = useState('');
  const [dry, setDry] = useState('');

  const standing = plants.filter(plant => plant.status === 'active' && plant.harvest === null);
  const alreadyDown = plants.filter(plant => plant.harvest !== null);
  const harvests = useHarvests(grow.id).data?.items ?? [];
  const cut = chosen === null ? standing : standing.filter(plant => chosen.includes(plant.id));
  // The server's own rule for the grow ending, read the same way round: every
  // plant is either coming down now or was never standing.
  const endsTheGrow =
    grow.endedAt === null && cut.length > 0 && plants.every(plant => cut.some(one => one.id === plant.id) || plant.status !== 'active');

  const ended = useGrowEnded(grow, onClose);

  const body = {
    plantIds: chosen,
    harvestedAt: instantOf(DateTime.fromJSDate(at)),
    wetWeightG: typedFigure(wet),
    dryWeightG: typedFigure(dry),
  };

  const share = shareNote(t, cut.length, body.wetWeightG, body.dryWeightG);
  const doubt = weightDoubt(t, body);
  // A weight the sheet cannot read is said by its field's name and holds the harvest back: sent as nothing, "abc" was a
  // weight lost without a word.
  const refusals = [
    { label: t('grow.lifecycle.harvest.wet'), why: weightRefusal(wet) },
    { label: t('grow.lifecycle.harvest.dry'), why: weightRefusal(dry) },
  ];
  const refused = refusals.find(one => one.why !== null) ?? null;
  const refusal = useId();

  return (
    <Sheet title={t('grow.lifecycle.harvest.title', { name: grow.name })} onClose={onClose}>
      <div className={ui.sheetBody}>
        {standing.length === 0 ? (
          <EndByHand
            grow={grow}
            note={t(plants.length === 0 ? 'grow.lifecycle.harvest.noPlantsRecorded' : 'grow.lifecycle.harvest.nothingStanding')}
            onClose={onClose}
          />
        ) : (
          <Block label={t('grow.lifecycle.harvest.whatComesDown')} aside={t('grow.lifecycle.harvest.standing', { count: standing.length })}>
            <PlantPicker
              plants={plants}
              chosen={chosen}
              everyLabel={t('grow.lifecycle.harvest.everythingStanding')}
              label={t('grow.lifecycle.whichPlants')}
              unavailable={alreadyDown.map(plant => plant.id)}
              onChange={setChosen}
            />
            <WhenField label={t('grow.lifecycle.when')} at={at} onChange={setAt} since={growOriginOf(grow)} />
          </Block>
        )}

        {standing.length === 0 ? null : (
          <Block label={t('grow.lifecycle.harvest.weights')} help="harvestWeights" aside={t('grow.lifecycle.harvest.grams')}>
            <div className={ui.halves}>
              <Weight label={refusals[0].label} value={wet} onChange={setWet} refusal={refusals[0].why ? refusal : null} />
              <Weight label={refusals[1].label} value={dry} onChange={setDry} refusal={refusals[1].why ? refusal : null} />
            </div>
            {refused ? (
              <p id={refusal} className={ui.problem} role="alert">
                {t(refused.why === 'number' ? 'log.readingNoNumber' : 'grow.lifecycle.harvest.belowZero', { name: refused.label })}
              </p>
            ) : null}
            {doubt && !refused ? (
              <p className={ui.note} role="status">
                {doubt}
              </p>
            ) : null}
            {/* What a typed weight comes to per plant; that both may stay empty is behind the help. */}
            {share ? <p className={ui.note}>{share}</p> : null}
          </Block>
        )}

        {endsTheGrow ? (
          <p className={`${ui.cardDashed} ${styles.warning}`}>
            {t('grow.lifecycle.harvest.endsTheGrow', { date: zonedAt(at.getTime(), zone).toFormat(DAY) })}
            <Help topic="growEnds" />
          </p>
        ) : null}

        <Refused error={harvest.error} />

        {standing.length === 0 ? null : (
          <button
            type="button"
            className={`${ui.button} ${ui.primary} ${styles.submit}`}
            disabled={harvest.isPending || cut.length === 0 || refused !== null}
            aria-describedby={refused ? refusal : undefined}
            onClick={() =>
              harvest.mutate(body, {
                onSuccess: result => {
                  // The last plants down end the grow: its page is its report now, and the toast says why it moved.
                  if (endsTheGrow) return ended();
                  // A part down closes the sheet: left open, it rearmed on what still stands, and the green button
                  // under the finger that had just pressed it read "… und Grow beenden", which nothing takes back.
                  const named = { plants: result.plants.map(plant => plant.label).join(', '), count: result.plants.length };
                  onClose();
                  tell({
                    label: t('grow.lifecycle.harvest.told', named),
                    undo: () => takeBack.mutateAsync(result),
                    undone: t('grow.lifecycle.harvest.standingAgain', named),
                  });
                },
              })
            }
          >
            {harvest.isPending
              ? t('grow.lifecycle.saving')
              : endsTheGrow
                ? t('grow.lifecycle.harvest.submitAndEnd', { count: cut.length })
                : t('grow.lifecycle.harvest.submit', { count: cut.length })}
          </button>
        )}

        {harvests.length === 0 ? null : (
          <Block label={t('grow.lifecycle.harvest.alreadyDown')}>
            <ul className={ui.list}>
              {[...harvests].reverse().map(line => (
                <li key={line.id} className={styles.row} data-dim>
                  <div className={ui.headRow}>
                    <span className={styles.rowTitle}>{namesOf(line, plants)}</span>
                    <span className={styles.rowMeta}>
                      {calendarDay(line.occurredAt, zone)} · {weightLine(t, weightsOf(line))}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          </Block>
        )}
      </div>
    </Sheet>
  );
}

/**
 * The sheet over a grow with nothing standing: one whose record holds no plants
 * - everything brought over from the old app, which kept no plant list, and
 * anything started without one -, and one whose plants have all come down.
 *
 * There is nothing to cut down and nothing to weigh, so the sheet offers the
 * only thing that is left of a harvest for such a grow - the day it ends.
 * That goes through the grow itself rather than through a harvest, because the
 * server refuses a harvest of nothing and would only answer 409; `endedAt` is
 * the same field the last plant's harvest would have set, and the day counter
 * stops on it either way.
 *
 * A grow that has already been ended is told when, rather than offered the
 * button a second time; it is opened again from its ⋯, which is also the way
 * back from an end set here.
 */
function EndByHand({ grow, note, onClose }: { grow: GrowListItem; note: string; onClose: () => void }) {
  const { t } = useTranslation();
  const ended = useGrowEnded(grow, onClose);
  const zone = useZone();
  const update = useUpdateGrow(grow.id);
  const [at, setAt] = useState(() => serverNow().toJSDate());

  return (
    <>
      <p className={ui.note}>{note}</p>

      {grow.endedAt !== null ? (
        <p className={ui.note}>{t('grow.lifecycle.harvest.alreadyEnded', { date: calendarDay(grow.endedAt, zone) })}</p>
      ) : (
        <Block label={t('grow.lifecycle.harvest.endInstead')} help="growEnds">
          <WhenField label={t('grow.lifecycle.when')} at={at} onChange={setAt} since={new Date(grow.startedAt)} />
          <Refused error={update.error} />
          <button
            type="button"
            className={`${ui.button} ${ui.primary} ${styles.submit}`}
            disabled={update.isPending}
            onClick={() => update.mutate({ endedAt: instantOf(DateTime.fromJSDate(at)) }, { onSuccess: ended })}
          >
            {update.isPending ? t('grow.lifecycle.saving') : t('grow.lifecycle.harvest.endTheGrow')}
          </button>
        </Block>
      )}
    </>
  );
}

export function Weight({
  label,
  value,
  onChange,
  refusal,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** The sentence that refuses what was typed here, where there is one. */
  refusal: string | null;
}) {
  return (
    <label className={`${ui.card} ${styles.weight}`}>
      <span className={styles.weightLabel}>{label}</span>
      <input
        className={`figure ${styles.weightInput}`}
        inputMode="decimal"
        placeholder="—"
        aria-invalid={refusal !== null || undefined}
        aria-describedby={refusal ?? undefined}
        value={value}
        onChange={event => onChange(event.target.value)}
      />
    </label>
  );
}

/**
 * What ending a grow leads to: the sheet closes onto the grow's report - Grow
 * shows what runs, and this one no longer does - and a toast says that it has
 * ended. An end is taken back by reopening the grow from its ⋯, not by an undo, so the toast offers none.
 */
const useGrowEnded = (grow: GrowListItem, onClose: () => void) => {
  const { t } = useTranslation();
  const { tell } = useLog();
  const navigate = useNavigate();

  return () => {
    onClose();
    void navigate(`/grows/${grow.id}/report`);
    tell({ label: t('grow.lifecycle.harvest.ended', { name: grow.name }), undo: null });
  };
};
