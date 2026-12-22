import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import type { GrowListItem, Plant, Space } from '@fg2/shared-types/v1';
import { useRemoveGrow, useUpdateGrow } from '@/api/grows';
import { noLongerThere } from '@/api/problem';
import { ALL_GROWS } from '@/app/places';
import { useLog } from '@/log/log-context';
import { Asking } from '@/ui/Asking';
import { Menu } from '@/ui/Menu';
import { Refused } from '@/ui/PageState';
import { Sheet } from '@/ui/Sheet';
import ui from '@/ui/ui.module.css';
import { HarvestSheet } from './HarvestSheet';
import { MoveSheet } from './MoveSheet';
import { PhaseSheet } from './PhaseSheet';
import { RenameSheet } from './RenameSheet';
import { ShareSheet } from './ShareSheet';
import { SplitSheet } from './SplitSheet';
import styles from './GrowPage.module.css';

type GrowSheet = 'phase' | 'share' | 'move' | 'split' | 'harvest' | 'rename' | 'tips' | 'delete' | 'reopen';

/** The stages' tips, four each; curing is where the drying tips end, in the jar. */
const TIP_NUMBERS = [1, 2, 3, 4];

/**
 * What happens to a grow rather than in it, behind the ⋯ beside its name: it
 * moves on a stage, its diary is shared, it moves house, some of it goes its
 * own way, it comes down, and it is called something - each a sheet that also
 * holds the repairs of its own record. Beside them what the grow measures,
 * and four tips for the stage it is in.
 *
 * On a desktop the two used most, the phase and sharing, stand as buttons of
 * their own and the menu holds the rest. A session that may only look is
 * offered none of what changes the grow - the server would refuse each of
 * them - and sharing a diary is its owner's alone; whoever runs somebody else's
 * grow reads at the menu's foot who can. A grow that has ended takes
 * nothing that happens after its end, so it is offered neither a split nor a
 * harvest; phase and move stay, because their sheets are where its record is
 * repaired; and it can be opened again (Chris, 2026-11-14). Its owner may
 * delete it, running or ended, whatever its diary holds.
 */
export function GrowMenu({
  grow,
  plants,
  spaces,
  mayManage,
  mayOwn,
  opening = null,
}: {
  grow: GrowListItem;
  plants: Plant[];
  spaces: Space[];
  mayManage: boolean;
  mayOwn: boolean;
  /** The sheet the page was opened on: a place's "Grow teilen" opens sharing, a rule resting with the phase the phase. */
  opening?: 'share' | 'phase' | null;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState<GrowSheet | null>((opening === 'share' && mayOwn) || (opening === 'phase' && mayManage) ? opening : null);
  const close = () => setOpen(null);
  const running = grow.endedAt === null;
  const tips = running ? (grow.summary.stage === 'curing' ? 'drying' : grow.summary.stage) : null;
  const item = (sheet: GrowSheet, label: string, both = false) => (
    <button type="button" className={both ? styles.phoneOnly : undefined} onClick={() => setOpen(sheet)}>
      {label}
    </button>
  );

  return (
    <>
      {mayManage ? (
        <button type="button" className={`${ui.pill} ${styles.pill} ${styles.wideOnly}`} onClick={() => setOpen('phase')}>
          {t('grow.lifecycle.actions.phase')}
        </button>
      ) : null}
      {mayOwn ? (
        <button type="button" className={`${ui.pill} ${styles.pill} ${styles.wideOnly}`} onClick={() => setOpen('share')}>
          {t('sharing.share')}
        </button>
      ) : null}
      <Menu label={t('grow.menu.label', { name: grow.name })} words={t('grow.menu.more')}>
        {mayManage ? item('phase', t('grow.lifecycle.actions.phase'), true) : null}
        {mayOwn ? item('share', t('sharing.share'), true) : null}
        <Link to={`/grows/${grow.id}/measurements`}>{t('grow.measurements.title')}</Link>
        {mayManage ? item('move', t('grow.lifecycle.actions.move')) : null}
        {mayManage && running ? item('split', t('grow.lifecycle.actions.split')) : null}
        {mayManage && running ? item('harvest', t('grow.lifecycle.actions.harvest')) : null}
        {mayManage ? item('rename', t('grow.lifecycle.actions.rename')) : null}
        {mayManage && !running ? item('reopen', t('grow.lifecycle.actions.reopen')) : null}
        {tips ? item('tips', t('assistant.tipsTitle')) : null}
        {mayOwn ? item('delete', t('grow.lifecycle.actions.delete')) : null}
        {mayManage && grow.owner ? <p className={styles.menuNote}>{t('grow.menu.ownerOnly', { handle: grow.owner.handle })}</p> : null}
      </Menu>

      {open === 'phase' ? <PhaseSheet grow={grow} onClose={close} /> : null}
      {open === 'share' ? <ShareSheet grow={grow} onClose={close} /> : null}
      {open === 'move' ? <MoveSheet grow={grow} plants={plants} spaces={spaces} onClose={close} /> : null}
      {open === 'split' ? <SplitSheet grow={grow} plants={plants} spaces={spaces} onClose={close} /> : null}
      {open === 'harvest' ? <HarvestSheet grow={grow} plants={plants} onClose={close} /> : null}
      {open === 'rename' ? <RenameSheet grow={grow} onClose={close} /> : null}
      {open === 'delete' ? <DeleteSheet grow={grow} onClose={close} /> : null}
      {open === 'reopen' ? <ReopenSheet grow={grow} plants={plants} spaces={spaces} onClose={close} /> : null}
      {open === 'tips' && tips ? (
        <Sheet title={t('assistant.tipsTitle')} onClose={close}>
          <ul className={`${ui.sheetBody} ${styles.tips}`}>
            {TIP_NUMBERS.map(number => (
              <li key={number}>{t(`assistant.tips.${tips}.${number}`)}</li>
            ))}
          </ul>
        </Sheet>
      ) : null}
    </>
  );
}

/**
 * Deleting a grow, asked first. The server takes along everything of it - plants, diary with its photos, harvests,
 * links, followers - and leaves the place what its devices recorded. No call brings a grow back, so the answer has
 * no way back. A grow that is already gone, because an earlier try got through after all, is what was asked for.
 */
function DeleteSheet({ grow, onClose }: { grow: GrowListItem; onClose: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { tell } = useLog();
  const remove = useRemoveGrow();

  const yes = async () => {
    try {
      await remove.mutateAsync(grow.id);
    } catch (error) {
      if (!noLongerThere(error)) return; // Said under the question.
    }
    void navigate(ALL_GROWS, { replace: true });
    tell({ label: t('grow.told.deleted', { name: grow.name }), undo: null });
  };

  return (
    <Sheet title={t('grow.lifecycle.actions.delete')} onClose={onClose}>
      <div className={ui.sheetBody}>
        <Asking
          note={t('grow.lifecycle.delete.ask', { name: grow.name })}
          yes={t('grow.lifecycle.delete.yes')}
          danger
          busy={remove.isPending}
          onYes={() => void yes()}
          onCancel={onClose}
        >
          <Refused error={remove.error} />
        </Asking>
      </div>
    </Sheet>
  );
}

/**
 * An ended grow opened again, asked first: it runs on where it stood, takes entries, phases and harvests again, and
 * its resting reminders come back, each rhythm counted on from today. Where its place was removed with it, it runs on
 * at no fixed place - the server closes the placement in the place that is gone -, and the question and the toast
 * say so. Ending it again is the way back - for one whose plants have all come down, under "Ernten", which the
 * question names rather than promising harvests there is nothing left for.
 */
function ReopenSheet({ grow, plants, spaces, onClose }: { grow: GrowListItem; plants: Plant[]; spaces: Space[]; onClose: () => void }) {
  const { t } = useTranslation();
  const { tell } = useLog();
  const update = useUpdateGrow(grow.id);
  const stood = grow.placements.filter(placement => placement.endedAt === null && placement.spaceId !== null);
  const nowhere = stood.length > 0 && stood.every(placement => !spaces.some(space => space.id === placement.spaceId));
  const allCut = plants.length > 0 && !plants.some(plant => plant.status === 'active' && plant.harvest === null);
  const ask = allCut
    ? nowhere
      ? 'grow.lifecycle.reopen.askAllCutNowhere'
      : 'grow.lifecycle.reopen.askAllCut'
    : nowhere
      ? 'grow.lifecycle.reopen.askNowhere'
      : 'grow.lifecycle.reopen.ask';
  const endedAt = grow.endedAt;

  const yes = () =>
    update.mutate(
      { endedAt: null },
      {
        onSuccess: () => {
          onClose();
          tell({
            label: t(nowhere ? 'grow.told.reopenedNowhere' : 'grow.told.reopened', { name: grow.name }),
            undo: () => update.mutateAsync({ endedAt }),
            undone: t('grow.told.endedAgain', { name: grow.name }),
          });
        },
      },
    );

  return (
    <Sheet title={t('grow.lifecycle.actions.reopen')} onClose={onClose}>
      <div className={ui.sheetBody}>
        <Asking note={t(ask, { name: grow.name })} yes={t('grow.lifecycle.reopen.yes')} busy={update.isPending} onYes={yes} onCancel={onClose}>
          <Refused error={update.error} />
        </Asking>
      </div>
    </Sheet>
  );
}
