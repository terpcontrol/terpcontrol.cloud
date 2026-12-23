import { DateTime } from 'luxon';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { GrowListItem, Placement, Plant, Space } from '@fg2/shared-types/v1';
import { growOriginOf } from '@fg2/shared-types/v1-schemas/feeding.js';
import { serverNow } from '@/api/clock';
import { placesFor } from '@/app/places';
import { useLog } from '@/log/log-context';
import { refusalCode } from '@/api/problem';
import { useCorrectPlacement, useMovePlants, useWithdrawPlacement } from '@/api/lifecycle';
import { PlaceChoices } from '@/ui/PlaceChoices';
import { Sheet } from '@/ui/Sheet';
import { instantOf } from '@/ui/age';
import { Refused } from '@/ui/PageState';
import { Block, Choice, Choices, WhenField } from '@/ui/SheetParts';
import ui from '@/ui/ui.module.css';
import { calendarDay, useZone } from '@/ui/zone';
import { lastPlaceOf, placeName, standsSince } from './placement';
import { RepairAnswer } from './RepairAnswer';
import { PlantPicker } from './PlantPicker';
import styles from './Lifecycle.module.css';

/**
 * Where the plants stand: moving them, taking them out of every tent, and
 * repairing a move that was recorded wrongly.
 *
 * "No fixed place" is a place a grow can be in rather than the absence of one,
 * which is why it sits in the same row as the tents. It is also what the server
 * insists on: a grow always answers where it is, so the last open placement
 * cannot be withdrawn - and that refusal is offered here as the move it really
 * asks for rather than as a sentence about a rule.
 */
/** Which plants the sheet opens on, for a caller that is already about one of them; the grow page names none and the scope is the grow's. */
export function MoveSheet({
  grow,
  plants,
  spaces,
  preselect,
  onClose,
}: {
  grow: GrowListItem;
  plants: Plant[];
  spaces: Space[];
  preselect?: string[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const move = useMovePlants(grow.id);
  const { tell } = useLog();

  // The place the whole grow stands in is no destination, nor "no fixed place" for a grow that stands nowhere.
  const here = grow.summary.locations.length === 1 ? grow.summary.locations[0].spaceId : null;
  const open = placesFor(spaces).filter(space => space.id !== here);
  const nowhere = grow.summary.locations.length > 0;
  const [picked, setSpaceId] = useState<string | null | undefined>(undefined);
  // A destination is one still offered: a move taken back below makes the place picked the one the grow stands in, and
  // the button then named a move to where it already was.
  const offered = (id: string | null | undefined) => (id === null ? nowhere : open.some(space => space.id === id));
  const first = open.find(space => !standsIn(grow, space.id))?.id ?? (nowhere ? null : undefined);
  const spaceId = offered(picked) ? picked : first;
  const [chosen, setChosen] = useState<string[] | null>(preselect ?? null);
  // Now as the server reckons it. The day field below caps at the server's
  // today, so a browser running fast would open this sheet on a day its own
  // control already refuses.
  const [at, setAt] = useState(() => serverNow().toJSDate());
  const [row, setRow] = useState<{ placementId: string; as: 'correct' | 'withdraw' } | null>(null);

  // The answer says where they stand now. No one call takes a move back - the place they left is closed - so the
  // way back is the row below, which the sheet keeps.
  const moved = () => {
    onClose();
    const name = chosen === null ? grow.name : t('grow.lifecycle.somePlants', { count: chosen.length });
    const label = spaceId == null ? t('grow.told.movedNowhere', { name }) : t('grow.told.moved', { place: placeName(t, spaces, spaceId), name });
    tell({ label, undo: null });
  };

  const placements = [...grow.placements].sort((one, other) => other.startedAt.localeCompare(one.startedAt));
  // A grow whose last placement is closed stands nowhere, and the header of the
  // screen behind this sheet says so in the past tense. Said as a present fact
  // it read "Standing in No fixed place" of a grow that spent seven months in a
  // fridge and is named after it three lines further down.
  const stood = grow.summary.locations.length === 0 && grow.endedAt !== null ? lastPlaceOf(grow) : null;

  return (
    <Sheet title={t('grow.lifecycle.move.title', { name: grow.name })} onClose={onClose}>
      <div className={ui.sheetBody}>
        <p className={styles.now}>
          {stood
            ? t('grow.stoodIn', { name: placeName(t, spaces, stood.spaceId) })
            : t('grow.lifecycle.move.standsIn', {
                places: grow.summary.locations.map(location => placeName(t, spaces, location.spaceId)).join(' · ') || t('grow.noFixedPlace'),
              })}
        </p>

        {/* A grow that has ended does not move any more - the server refuses a
            move dated after its end - so the sheet is left with what it is for
            on such a grow: the rows of where it stood, which can still be put
            right. */}
        {grow.endedAt ? (
          <p className={ui.note}>{t('grow.lifecycle.move.endedNote')}</p>
        ) : (
          <Block label={t('grow.lifecycle.move.moveTo')}>
            <PlaceChoices<null | undefined>
              label={t('grow.lifecycle.move.moveTo')}
              places={open}
              nowhere={nowhere}
              chosen={spaceId}
              onChoose={setSpaceId}
            />

            <PlantPicker
              plants={plants}
              chosen={chosen}
              everyLabel={t('grow.lifecycle.everyPlant')}
              label={t('grow.lifecycle.whichPlants')}
              onChange={setChosen}
            />
            <WhenField label={t('grow.lifecycle.when')} at={at} onChange={setAt} since={standsSince(grow, chosen)} />

            <p className={ui.note}>{t(spaceId === null ? 'grow.lifecycle.move.nowhereNote' : 'grow.lifecycle.move.note')}</p>
            <Refused error={move.error} />

            <button
              type="button"
              className={`${ui.button} ${ui.primary} ${styles.submit}`}
              disabled={move.isPending || spaceId === undefined}
              onClick={() =>
                spaceId !== undefined &&
                move.mutate({ spaceId, plantIds: chosen, startedAt: instantOf(DateTime.fromJSDate(at)) }, { onSuccess: moved })
              }
            >
              {move.isPending
                ? t('grow.lifecycle.saving')
                : spaceId === undefined
                  ? t('grow.lifecycle.actions.move')
                  : t('grow.lifecycle.move.submit', { place: placeName(t, spaces, spaceId) })}
            </button>
          </Block>
        )}

        <Block label={t('grow.lifecycle.move.history')} aside={t('grow.lifecycle.move.newestFirst')}>
          <ul className={ui.list}>
            {placements.map(placement => (
              <PlacementRow
                key={placement.id}
                grow={grow}
                placement={placement}
                spaces={spaces}
                open={row?.placementId === placement.id ? row.as : null}
                onOpen={as => setRow(as === null ? null : { placementId: placement.id, as })}
              />
            ))}
          </ul>
        </Block>
      </div>
    </Sheet>
  );
}

/** The last day a row of this grow can be dated to: the day it ended, or none while it runs. */
const endOf = (grow: GrowListItem): Date | null => (grow.endedAt ? new Date(grow.endedAt) : null);

const standsIn = (grow: GrowListItem, spaceId: string): boolean => grow.summary.locations.some(location => location.spaceId === spaceId);

/** One row of where the plants have been: the place, the stretch, and how much of the grow it covers. */
function PlacementRow({
  grow,
  placement,
  spaces,
  open,
  onOpen,
}: {
  grow: GrowListItem;
  placement: Placement;
  spaces: Space[];
  open: 'correct' | 'withdraw' | null;
  onOpen: (as: 'correct' | 'withdraw' | null) => void;
}) {
  const { t } = useTranslation();
  const zone = useZone();
  const day = (at: string) => calendarDay(at, zone);

  return (
    <li className={styles.row} data-dim={placement.endedAt !== null}>
      <div className={ui.headRow}>
        <span className={styles.rowTitle}>{placeName(t, spaces, placement.spaceId)}</span>
        <span className={styles.rowMeta}>
          {day(placement.startedAt)} → {placement.endedAt ? day(placement.endedAt) : t('grow.lifecycle.move.stillThere')}
          {placement.plantIds === null ? '' : ` · ${t('grow.lifecycle.somePlants', { count: placement.plantIds.length })}`}
        </span>
      </div>

      {open === null ? (
        <div className={`${ui.wrap} ${styles.rowActions}`}>
          <button type="button" className={ui.chip} onClick={() => onOpen('correct')}>
            {t('grow.lifecycle.move.correct')}
          </button>
          <button type="button" className={`${ui.chip} ${ui.danger}`} onClick={() => onOpen('withdraw')}>
            {t('grow.lifecycle.move.withdraw')}
          </button>
        </div>
      ) : open === 'correct' ? (
        <PlacementEditor grow={grow} placement={placement} spaces={spaces} onDone={() => onOpen(null)} />
      ) : (
        <PlacementWithdrawal grow={grow} placement={placement} spaces={spaces} onDone={() => onOpen(null)} />
      )}
    </li>
  );
}

/** A move recorded wrongly - the wrong tent, the wrong day - and the way a placement left open is closed on the day the plants really left. */
function PlacementEditor({ grow, placement, spaces, onDone }: { grow: GrowListItem; placement: Placement; spaces: Space[]; onDone: () => void }) {
  const { t } = useTranslation();
  const correct = useCorrectPlacement(grow.id);

  const [spaceId, setSpaceId] = useState(placement.spaceId);
  const [from, setFrom] = useState(() => new Date(placement.startedAt));
  const [until, setUntil] = useState(() => new Date(placement.endedAt ?? placement.startedAt));
  const [stillThere, setStillThere] = useState(placement.endedAt === null);

  const body = {
    spaceId,
    startedAt: instantOf(DateTime.fromJSDate(from)),
    endedAt: stillThere ? null : instantOf(DateTime.fromJSDate(until)),
  };
  const changed = body.spaceId !== placement.spaceId || body.startedAt !== placement.startedAt || body.endedAt !== placement.endedAt;

  return (
    <div className={styles.editor}>
      <PlaceChoices label={t('grow.lifecycle.move.moveTo')} places={placesFor(spaces)} nowhere chosen={spaceId} onChoose={setSpaceId} />

      <WhenField label={t('grow.lifecycle.move.from')} at={from} onChange={setFrom} since={growOriginOf(grow)} until={endOf(grow)} />

      <Choices label={t('grow.lifecycle.move.until')}>
        <Choice chosen={stillThere} onChoose={() => setStillThere(true)}>
          {t('grow.lifecycle.move.stillThere')}
        </Choice>
        <Choice chosen={!stillThere} onChoose={() => setStillThere(false)}>
          {t('grow.lifecycle.move.leftOn')}
        </Choice>
      </Choices>
      {stillThere ? null : <WhenField label={t('grow.lifecycle.move.until')} at={until} onChange={setUntil} since={from} until={endOf(grow)} />}

      <p className={ui.note}>{t('grow.lifecycle.move.correctionNote')}</p>
      <Refused error={correct.error} />

      <RepairAnswer
        yes={t('grow.lifecycle.saveCorrection')}
        busy={correct.isPending}
        disabled={!changed}
        onYes={() => correct.mutate({ placementId: placement.id, body }, { onSuccess: onDone })}
        onDone={onDone}
      />
    </div>
  );
}

/**
 * A move that never happened: the stay the move closed goes on, so the plants stand where they stood before it.
 *
 * The one refusal this round has to make a person able to act on lives here: a
 * grow always answers where it is, so the row that says where it first stood,
 * with nothing before it, is not the one to remove. The way out is the move
 * nobody has made yet, so it is offered as that move - "put the grow nowhere,
 * then take this row out" - beside the reason, before anything is sent.
 */
function PlacementWithdrawal({ grow, placement, spaces, onDone }: { grow: GrowListItem; placement: Placement; spaces: Space[]; onDone: () => void }) {
  const { t } = useTranslation();
  const withdraw = useWithdrawPlacement(grow.id);
  const move = useMovePlants(grow.id);

  // The stay this move closed, which the server lets run on (`undoneMove`, `grows.service.ts`).
  const before = grow.placements.find(
    one => one.id !== placement.id && one.endedAt !== null && Date.parse(one.endedAt) === Date.parse(placement.startedAt),
  );
  const last = placement.endedAt === null && !grow.placements.some(one => one.id !== placement.id && one.endedAt === null);
  // Offered only on a grow still running: one that has ended moves nowhere, and
  // the server refuses the move the escape would start with.
  const standsNowhere = !grow.endedAt && ((last && !before) || refusalCode(withdraw.error) === 'grow_stands_nowhere');

  /** The escape the refusal asks for: somewhere to stand, and then the row that never happened is free to go. */
  const rescue = () =>
    move.mutate(
      { spaceId: null, plantIds: placement.plantIds, startedAt: instantOf(serverNow()) },
      { onSuccess: () => withdraw.mutate(placement.id, { onSuccess: onDone }) },
    );

  return (
    <div className={styles.editor}>
      {/* The stay a grow first stood in was no move: what a withdrawal does is not said of it, only why it cannot go. */}
      {standsNowhere ? null : (
        <ul className={`${ui.effects} ${styles.effect}`}>
          <li>{t('grow.lifecycle.move.withdrawEffect')}</li>
          {before ? (
            <li>
              {t(`grow.lifecycle.move.backTo.${placement.plantIds === null ? 'grow' : 'plants'}`, { place: placeName(t, spaces, before.spaceId) })}
            </li>
          ) : null}
          <li>{t('grow.lifecycle.phase.effect.entryGone')}</li>
        </ul>
      )}

      {standsNowhere && !withdraw.error ? <p className={ui.note}>{t('problem.code.grow_stands_nowhere')}</p> : <Refused error={withdraw.error} />}
      <Refused error={move.error} />

      {/* A first stay at no fixed place has no escape: the move it would start with goes where the grow stands. */}
      {standsNowhere && placement.spaceId === null ? (
        <div className={ui.wrap}>
          <button type="button" className={ui.button} onClick={onDone}>
            {t('asking.cancel')}
          </button>
        </div>
      ) : standsNowhere ? (
        <RepairAnswer yes={t('grow.lifecycle.move.nowhereThenWithdraw')} busy={move.isPending || withdraw.isPending} onYes={rescue} onDone={onDone} />
      ) : (
        <RepairAnswer
          yes={t('grow.lifecycle.move.confirmWithdraw')}
          danger
          busy={withdraw.isPending}
          onYes={() => withdraw.mutate(placement.id, { onSuccess: onDone })}
          onDone={onDone}
        />
      )}
    </div>
  );
}
