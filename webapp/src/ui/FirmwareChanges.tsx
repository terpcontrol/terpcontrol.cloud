import { ArrowDown, ArrowUp } from 'lucide-react';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { FirmwareChanges as Changes, FirmwareRef } from '@fg2/shared-types/v1';
import { type ChangesSince, useFirmwareChanges } from '@/api/news';
import { shortBuild } from './builds';
import { ChangeNotes } from './ChangeNotes';
import { Sheet } from './Sheet';
import ui from './ui.module.css';
import { DAY, useZone, zoned } from './zone';
import styles from './FirmwareChanges.module.css';

/** A build by the commit it was made from, or - carried over without a version - by the start of its id. */
const nameOf = (build: FirmwareRef): string => (build.version ? shortBuild(build.version) : build.id.slice(0, 8));

/**
 * What the notes are, in a word above the builds. Asked from the version
 * picker (`running`) it is what installing the build would do, with the
 * direction said first: what you get, or - going back - what you lose. Asked
 * for an update that happened it is what the device got since the build before,
 * or what went away with going back.
 */
const kickerOf = ({ since, direction }: Pick<Changes, 'since' | 'direction'>, asked: ChangesSince['since']): string => {
  if (since === 'own') return asked === 'own' ? 'own' : 'onlyOwn';
  if (since === 'running') return direction === 'same' ? 'same' : direction === 'older' ? 'lose' : 'get';
  return direction === 'older' ? 'wentBack' : since;
};

/**
 * The change notes that lead to a build, drawn the same wherever they are
 * read: a word for what the list is, the builds it runs between - each one the
 * way to that build's own notes, where `onBuild` takes it -, and the notes,
 * important ones first.
 */
export function FirmwareChanges({
  deviceId,
  firmwareId,
  range = { since: 'running' },
  runningId = null,
  onBuild,
}: {
  deviceId: string;
  firmwareId: string;
  range?: ChangesSince;
  /** The build the device runs now, which "what you get" and "what you lose" are counted against. */
  runningId?: string | null;
  onBuild?: (firmwareId: string) => void;
}) {
  const { t } = useTranslation();
  const zone = useZone();
  const changes = useFirmwareChanges(deviceId, firmwareId, range, runningId);
  // An answer counted from another build than the one running is not shown while the right one is read.
  const behind = range.since === 'running' && runningId !== null && changes.data?.since === 'running' && changes.data.from?.id !== runningId;

  if (changes.isPending || behind) return <p className={ui.note}>{t('home.waiting')}</p>;
  if (!changes.data) return <p className={ui.note}>{t('firmware.changes.unread')}</p>;

  const { direction, from, to, notes } = changes.data;
  const kicker = kickerOf(changes.data, range.since);
  const lost = direction === 'older';
  const build = (one: FirmwareRef) =>
    onBuild ? (
      <button type="button" className={styles.build} title={one.version || undefined} onClick={() => onBuild(one.id)}>
        {nameOf(one)}
        <span className={ui.visuallyHidden}>{`, ${t('firmware.changes.openBuild')}`}</span>
      </button>
    ) : (
      <span className={styles.plain} title={one.version || undefined}>
        {nameOf(one)}
      </span>
    );

  return (
    <section className={styles.changes} aria-label={t(`firmware.changes.kicker.${kicker}`)}>
      <header className={styles.head}>
        <p className={styles.kicker} data-tone={kicker === 'get' ? 'gain' : lost ? 'loss' : undefined}>
          {kicker === 'get' ? <ArrowUp size={14} strokeWidth={2} aria-hidden /> : lost ? <ArrowDown size={14} strokeWidth={2} aria-hidden /> : null}
          {t(`firmware.changes.kicker.${kicker}`)}
        </p>
        <h3 className={styles.builds}>
          {t('firmware.changes.firmware')} {from ? <>{build(from)} → </> : null}
          {from ? build(to) : <span className={styles.plain}>{nameOf(to)}</span>}
        </h3>
        {from ? null : (
          <p className={styles.made}>
            {[
              to.version && to.version !== nameOf(to) ? to.version : null,
              t('firmware.changes.made', { day: zoned(to.createdAt, zone).toFormat(DAY) }),
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        )}
      </header>
      {direction === 'same' ? null : notes.length > 0 ? (
        <ChangeNotes notes={notes} lost={lost} />
      ) : (
        <p className={ui.note}>{t('firmware.changes.none')}</p>
      )}
    </section>
  );
}

/**
 * The same over the page it was asked on: what an update changed, or one
 * build's own notes. A build named in a range opens that build's notes in the
 * sheet's place, with the way back to the range. Drawn at the document's end,
 * so it can be opened from inside a line of a list.
 */
export function FirmwareChangesSheet({
  deviceId,
  firmwareId,
  range,
  onClose,
}: {
  deviceId: string;
  firmwareId: string;
  range: ChangesSince;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [own, setOwn] = useState<string | null>(null);

  return createPortal(
    <Sheet title={t('firmware.changes.title')} onBack={own ? () => setOwn(null) : null} onClose={onClose}>
      <div className={styles.sheet}>
        {own ? (
          <FirmwareChanges key={own} deviceId={deviceId} firmwareId={own} range={{ since: 'own' }} />
        ) : (
          <FirmwareChanges deviceId={deviceId} firmwareId={firmwareId} range={range} onBuild={range.since === 'own' ? undefined : setOwn} />
        )}
      </div>
    </Sheet>,
    document.body,
  );
}
