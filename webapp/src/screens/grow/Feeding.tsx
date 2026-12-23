import { ChevronRight, FlaskConical } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router';
import type { GrowListItem, GrowScheme, SchemeWeek } from '@fg2/shared-types/v1';
import { flipWeekOf, growWeekOfDay, schemePlaceOf, type SchemePlace } from '@fg2/shared-types/v1-schemas/feeding.js';
import { useUpdateGrow } from '@/api/grows';
import { growSchemeLabel, schemeVersionLabel, useOwnSchemes, useScheme, useSchemes } from '@/api/schemes';
import type { Translate } from '@/i18n/i18n';
import { looseFigure, typedFigure } from '@/ui/figures';
import { Help, Term } from '@/ui/Help';
import { Unsaved } from '@/ui/Asking';
import { NothingHere, Refused } from '@/ui/PageState';
import { typingSaved } from '@/ui/typed';
import ui from '@/ui/ui.module.css';
import { sameScheme, useSchemeEdit } from './scheme/edit-store';
import { withFlipWeek } from './scheme/grid';
import { GridEditor } from './scheme/GridEditor';
import { LeaveGuard } from './scheme/LeaveGuard';
import { useAnswered } from './told';
import { SchemeSheet } from './scheme/SchemeSheet';
import styles from './scheme/Scheme.module.css';

/** How strong a can is mixed, as the steps a grower actually reaches for; a grow already on something else keeps its own. */
const STRENGTHS = [0.5, 0.75, 1, 1.25];

/**
 * The Feeding tab: which scheme this grow is on, at what strength and on what
 * water, and the grid itself, editable cell by cell.
 *
 * The grid the grow carries is the grow's, not the scheme's. That is the one
 * thing this screen keeps saying, because everything about it invites the
 * opposite assumption: a correction made here feeds these plants and no
 * others, and a scheme saved to the shelf afterwards is a copy that reaches
 * nothing already growing. A grower who believes otherwise finds out in a
 * season they cannot have back.
 *
 * A figure typed into the grid or a setting changed is not written until Save.
 * A grid is a table somebody works across, and a PATCH per cell would put a
 * dozen writes and a dozen chances of a refusal between a thought and its
 * result. Choosing another scheme is one decision with a button of its own, so
 * it is written at once and answered with the way back - a bar under the grid
 * saying "not saved" was read as the new scheme standing.
 *
 * That is also why the draft is held against the grid it was changed against
 * rather than seeded once. With nothing typed the screen follows the stored
 * grow, so a correction made on another device is what is drawn; with something
 * typed and the stored grow moved underneath it, the screen says so and asks
 * which grid is to stand, because the alternative is one grower's Save quietly
 * undoing another's.
 */
export function Feeding({ grow, mayManage }: { grow: GrowListItem; mayManage: boolean }) {
  const { t } = useTranslation();
  // The settings' labels point at their controls by id: each also holds an (i), and a label names the first control inside it.
  const fieldId = useId();
  const shipped = useSchemes();
  const own = useOwnSchemes();
  const update = useUpdateGrow(grow.id);
  const answer = useAnswered(update, `scheme-${grow.id}`);

  const [edit, setEdit] = useSchemeEdit(grow.id);
  const here = useLocation();
  // The grow's own pages, between which what is typed is kept (`useSchemeEdit`): its address without the tab.
  const grows = here.pathname.replace(/\/feeding$/, '');
  const [choosing, setChoosing] = useState(false);
  const settings = useRef<HTMLDivElement>(null);

  // With nothing typed the screen is the stored grow, so a correction saved
  // elsewhere is what is drawn rather than a grid that no longer feeds anything.
  const stored = grow.scheme;
  const draft = edit ? edit.draft : stored;
  const setDraft = (next: GrowScheme | null) => setEdit({ draft: next, against: stored });
  const dirty = !sameScheme(draft, stored);

  const origin = draft?.origin ?? null;
  // The published grid, for the chip that goes back to it: a shipped asset is
  // read from the bundle, one of the grower's own came with the shelf.
  const asset = useScheme(origin?.type === 'asset' ? origin.assetId : null);
  const ownOrigin = origin?.type === 'own' ? (own.data?.items.find(one => one.id === origin.schemeId) ?? null) : null;
  const published = origin?.type === 'own' ? (ownOrigin?.grid ?? null) : (asset.data?.grid ?? null);

  // Somebody else has saved this grid since this one was started, and the two
  // disagree. Until that is settled there is nothing honest for Save to send.
  const moved = edit !== null && dirty && !sameScheme(edit.against, stored);

  /** Every edit of the grid goes through here, so that "edited" is set by the same hand that changed a figure. */
  const editGrid = (next: (grid: SchemeWeek[]) => SchemeWeek[]) => {
    if (draft) setDraft({ ...draft, grid: next(draft.grid), edited: true });
  };

  // The grid that fed the plants until now is one write away, so the answer offers it back.
  const save = () =>
    answer(
      { scheme: draft },
      t(draft ? 'grow.scheme.told.saved' : 'grow.scheme.told.none'),
      { to: { scheme: stored }, undone: t(stored ? 'grow.scheme.told.back' : 'grow.scheme.told.none') },
      () => {
        typingSaved(settings.current);
        setEdit(null);
      },
    );

  // Another scheme, or none, replaces the grid with whatever was typed into it, as the sheet says before the tap.
  const switchTo = (scheme: GrowScheme | null) => {
    setChoosing(false);
    const name = (of: GrowScheme) => growSchemeLabel(of.origin, shipped.data ?? [], own.data?.items ?? [], t('grow.ownScheme'));
    answer(
      { scheme },
      scheme ? t('grow.scheme.told.switched', { name: name(scheme) }) : t('grow.scheme.told.none'),
      { to: { scheme: stored }, undone: stored ? t('grow.scheme.told.switched', { name: name(stored) }) : t('grow.scheme.told.none') },
      () => setEdit(null),
    );
  };

  // Leaving the grow with cells typed asks first, in the bar that says they are not saved; a switch between the
  // grow's own tabs keeps them and asks nothing.
  const unsaved =
    mayManage && dirty ? (
      <div className={styles.unsaved} role={moved ? 'alert' : undefined}>
        <LeaveGuard
          dirty
          stays={next => next.search === here.search && (next.pathname === grows || next.pathname.startsWith(`${grows}/`))}
          asking={held => (
            <div className={styles.leaving}>
              <Unsaved
                onDiscard={() => {
                  setEdit(null);
                  held.proceed();
                }}
                onStay={held.stay}
              />
            </div>
          )}
        >
          <span className={styles.unsavedNote}>{moved ? t('grow.scheme.movedUnder') : t('grow.scheme.unsaved')}</span>
          <button type="button" className={ui.button} disabled={update.isPending} onClick={() => setEdit(null)}>
            {moved ? t('grow.scheme.takeTheirs') : t('grow.scheme.discard')}
          </button>
          {moved ? (
            <button type="button" className={ui.button} onClick={() => setEdit({ draft, against: stored })}>
              {t('grow.scheme.keepMine')}
            </button>
          ) : (
            <button type="button" className={`${ui.button} ${ui.primary}`} disabled={update.isPending} onClick={save}>
              {update.isPending ? t('grow.scheme.saving') : t('grow.scheme.save')}
            </button>
          )}
        </LeaveGuard>
      </div>
    ) : null;

  const sheet = choosing ? (
    <SchemeSheet
      grow={grow}
      shipped={shipped.data ?? []}
      own={own.data?.items ?? []}
      grid={draft?.grid ?? []}
      onSwitch={switchTo}
      onClose={() => setChoosing(false)}
    />
  ) : null;

  if (!draft) {
    return (
      <div className={styles.page}>
        <NothingHere icon={FlaskConical}>{t('grow.noScheme')}</NothingHere>
        {mayManage ? (
          <div className={ui.wrap}>
            <button type="button" className={ui.button} onClick={() => setChoosing(true)}>
              {t('grow.scheme.choose')}
            </button>
          </div>
        ) : null}
        <Refused error={update.error} />
        {sheet}
      </div>
    );
  }

  const fromAsset = draft.origin.type === 'asset' ? draft.origin : null;
  const label = growSchemeLabel(draft.origin, shipped.data ?? [], own.data?.items ?? [], t('grow.ownScheme'));
  const version = fromAsset ? schemeVersionLabel(fromAsset.version) : null;
  const plantTypes = fromAsset ? (shipped.data?.find(summary => summary.id === fromAsset.assetId)?.plantTypes ?? []) : [];
  // The week the next feed is dosed from. A grow that has ended is in none: the server freezes the summary at the day it
  // finished, and "week 32 is this week" stood under a header that reads "ended 24 Aug 2026".
  const { dayNumber, zone } = grow.summary;
  const place =
    grow.endedAt === null && dayNumber !== null ? schemePlaceOf({ ...grow, scheme: draft }, dayNumber, zone, grow.summary.headPlantIds) : null;
  const currentWeek = place === null ? null : growWeekOfDay(place.day);
  // The flip used to be read as the week of the grower's own, and set to it: the bloom feed then comes too early or too
  // late. A flip that is not the scheme's is said and can be put back; "none" is a choice and is left alone, and so is
  // the flip of a grid with figures of the grower's own, whose bloom may well begin elsewhere.
  const schemeFlip = published ? flipWeekOf(published) : null;
  const flipMoved =
    !draft.edited &&
    grow.endedAt === null &&
    grow.type !== 'autoflower' &&
    draft.flipWeek !== null &&
    schemeFlip !== null &&
    draft.flipWeek !== schemeFlip;
  const strengths = [...new Set([...STRENGTHS, draft.strength])].sort((a, b) => a - b);

  return (
    <div className={styles.page}>
      <BasedOn
        name={label}
        edited={draft.edited}
        version={version}
        onOpen={mayManage ? () => setChoosing(true) : null}
        openLabel={t('grow.scheme.sheet.title')}
      />

      <div className={styles.settings} ref={settings}>
        <label className={`${ui.card} ${styles.setting}`} htmlFor={`${fieldId}-strength`}>
          <span className="label">
            {t('grow.scheme.strength')}
            <Help topic="feedStrength" />
          </span>
          <select
            id={`${fieldId}-strength`}
            className={styles.settingValue}
            aria-label={t('grow.scheme.strength')}
            disabled={!mayManage}
            value={String(draft.strength)}
            onChange={event => setDraft({ ...draft, strength: Number(event.target.value) })}
          >
            {strengths.map(strength => (
              <option key={strength} value={strength}>
                {STRENGTHS.includes(strength)
                  ? t(`grow.scheme.strengthStep.${stepKey(strength)}`)
                  : t('grow.strength', { percent: Math.round(strength * 100) })}
              </option>
            ))}
          </select>
        </label>

        <label className={`${ui.card} ${styles.setting}`} htmlFor={`${fieldId}-water`}>
          <span className="label">
            {t('grow.scheme.water')}
            <Help topic="waterEc" />
          </span>
          <span className={styles.waterRow}>
            {/* "Leitungswasser · EC 0,4": the figure in the field is the water's EC, and says so before it. */}
            <span className={styles.waterKind}>
              {t(waterKey(draft.waterEc))}
              {draft.waterEc === null ? '' : ` · ${t('grow.scheme.ecPlaceholder')}`}
            </span>
            <WaterEc id={`${fieldId}-water`} value={draft.waterEc} disabled={!mayManage} onChange={waterEc => setDraft({ ...draft, waterEc })} />
          </span>
        </label>

        <label className={`${ui.card} ${styles.setting}`}>
          <span className="label">{t('grow.scheme.plantType')}</span>
          {plantTypes.length > 0 ? (
            <select
              className={styles.settingValue}
              disabled={!mayManage}
              value={draft.plantType}
              onChange={event => setDraft({ ...draft, plantType: event.target.value })}
            >
              {plantTypes.some(one => one.key === draft.plantType) ? null : <option value={draft.plantType}>{draft.plantType}</option>}
              {plantTypes.map(one => (
                <option key={one.key} value={one.key}>
                  {one.name}
                </option>
              ))}
            </select>
          ) : (
            <input
              className={styles.settingValue}
              disabled={!mayManage}
              placeholder={t('grow.scheme.plantTypePlaceholder')}
              value={draft.plantType}
              onChange={event => setDraft({ ...draft, plantType: event.target.value })}
            />
          )}
        </label>

        {/* An autoflower flowers by age: its scheme is read by the grow's own weeks and has no flip to state. */}
        {grow.type === 'autoflower' ? null : (
          <label className={`${ui.card} ${styles.setting}`} htmlFor={`${fieldId}-flip`}>
            <span className="label">
              {t('grow.scheme.flip')}
              <Help topic="feedFlip" />
            </span>
            <select
              id={`${fieldId}-flip`}
              className={styles.settingValue}
              aria-label={t('grow.scheme.flip')}
              disabled={!mayManage}
              value={draft.flipWeek === null ? '' : String(draft.flipWeek)}
              onChange={event => {
                const flipWeek = event.target.value === '' ? null : Number(event.target.value);
                setDraft({ ...draft, flipWeek, grid: withFlipWeek(draft.grid, flipWeek) });
              }}
            >
              <option value="">{t('grow.scheme.noFlip')}</option>
              {draft.grid.map(week => (
                <option key={week.week} value={week.week}>
                  {t('grow.scheme.weekShort', { week: week.week })}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      <GridEditor
        grid={draft.grid}
        currentWeek={currentWeek}
        mayEdit={mayManage}
        waterEc={draft.waterEc}
        reset={
          published && (draft.edited || flipMoved)
            ? {
                name: label,
                // Back to the chart as this build ships it, which for a
                // shipped asset also means the version this build ships.
                onReset: () =>
                  setDraft({
                    ...draft,
                    edited: false,
                    flipWeek: draft.flipWeek === null ? null : schemeFlip,
                    grid: published,
                    origin: draft.origin.type === 'asset' && asset.data ? { ...draft.origin, version: asset.data.version } : draft.origin,
                  }),
              }
            : null
        }
        onEdit={editGrid}
      >
        {/* Which week it is, and behind it how the grid is read and changed: nothing is explained above the buttons. */}
        <p className={styles.note}>
          {place !== null ? <Term topic="feedGrid">{weekLine(t, place, dayNumber!, draft.flipWeek)}</Term> : <Help topic="feedGrid" />}
        </p>
        {mayManage && flipMoved ? (
          <p className={styles.note}>
            <Term topic="feedFlip">{t('grow.scheme.flipMovedLine', { week: schemeFlip, set: draft.flipWeek })}</Term>
          </p>
        ) : null}
      </GridEditor>

      {unsaved}
      <Refused error={update.error} />

      {sheet}
    </div>
  );
}

/**
 * Which week of the scheme the grow is fed from. Where that is not the grow's own week, it also says why: the last
 * week before the flip is held until the grow flowers, or the flowering weeks began with the grow's.
 */
const weekLine = (t: Translate, { day, held }: SchemePlace, growDay: number, flipWeek: number | null): string => {
  const week = growWeekOfDay(day);
  if (held) return t('grow.scheme.heldWeekLine', { week });
  if (flipWeek === null || week < flipWeek || week === growWeekOfDay(growDay)) return t('grow.scheme.thisWeekLine', { week });

  return t('grow.scheme.flowerWeekLine', { week, flower: week - flipWeek + 1 });
};

/** Where the grid came from, and whether it is still what that chart says. */
function BasedOn({
  name,
  edited,
  version,
  onOpen,
  openLabel,
}: {
  name: string;
  edited: boolean;
  version: string | null;
  /** Null for a session that may only look: there is nothing behind the card it could do. */
  onOpen: (() => void) | null;
  openLabel: string;
}) {
  const { t } = useTranslation();
  const inside = (
    <>
      <span>
        {t('grow.scheme.basedOn')} <span className={styles.basedOnName}>{name}</span>
      </span>
      <span className={styles.basedOnAside}>
        {edited ? `${t('grow.edited')} · ` : ''}
        {version ?? ''}
        {onOpen ? <ChevronRight size={14} strokeWidth={1.75} aria-hidden /> : null}
      </span>
    </>
  );

  return onOpen ? (
    <button type="button" className={`${ui.card} ${styles.basedOn}`} onClick={onOpen}>
      {inside}
      <span className={ui.visuallyHidden}>{`, ${openLabel}`}</span>
    </button>
  ) : (
    <section className={`${ui.card} ${styles.basedOn}`}>{inside}</section>
  );
}

/**
 * What the water measures, written and typed as the reader's language writes a decimal. What is being typed stands
 * as typed until the field is left; an empty field is "nobody has looked", and anything that is no figure changes nothing.
 */
function WaterEc({
  id,
  value,
  disabled,
  onChange,
}: {
  id: string;
  value: number | null;
  disabled: boolean;
  onChange: (value: number | null) => void;
}) {
  const { t } = useTranslation();
  const [typing, setTyping] = useState<string | null>(null);

  return (
    <input
      id={id}
      className={styles.settingValue}
      inputMode="decimal"
      disabled={disabled}
      aria-label={t('grow.scheme.waterEc')}
      placeholder={t('grow.scheme.ecPlaceholder')}
      value={typing ?? (value === null ? '' : looseFigure(value))}
      onChange={event => {
        const typed = typedFigure(event.target.value);
        setTyping(event.target.value);
        if (event.target.value.trim() === '' || (typed !== null && typed >= 0)) onChange(typed);
      }}
      onBlur={() => setTyping(null)}
    />
  );
}

/** A catalogue key for a step, since a decimal point is the separator in one. */
const stepKey = (strength: number): string => String(strength).replace('.', '_');

/** What the water is, read off its own EC: osmosis water measures nothing, tap water measures something, and an empty field says nobody has looked. */
const waterKey = (waterEc: number | null): string =>
  waterEc === null ? 'grow.scheme.waterUnknown' : waterEc === 0 ? 'grow.scheme.waterOsmosis' : 'grow.scheme.waterTap';
