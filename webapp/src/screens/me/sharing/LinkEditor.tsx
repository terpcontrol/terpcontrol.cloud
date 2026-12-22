import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ShareLink } from '@fg2/shared-types/v1';
import { useUpdateShareLink } from '@/api/sharing';
import lifecycle from '@/screens/grow/Lifecycle.module.css';
import styles from '@/screens/grow/ShareSheet.module.css';
import { dayEdgeInstant, dayOf, endOfDayOn } from '@/ui/days';
import type { HelpTopic } from '@/ui/explain';
import { Help } from '@/ui/Help';
import { Refused } from '@/ui/PageState';
import { Switch } from '@/ui/Switch';
import ui from '@/ui/ui.module.css';
import { useZone } from '@/ui/zone';
import { rangeOf } from './links';

interface Draft {
  from: string;
  to: string;
  expires: string;
  includeCameras: boolean;
}

const EMPTY: Draft = { from: '', to: '', expires: '', includeCameras: false };

interface EditorProps {
  initial?: Draft;
  /** Whether the account has a camera whose pictures the link could carry. */
  cameras?: boolean;
  /** What the link still shows without them. */
  camerasNote?: 'sharing.camerasNote' | 'sharing.camerasNotePlace';
  submitLabel: string;
  busy: boolean;
  error: unknown;
  onSubmit: (draft: Draft) => void;
  onCancel: () => void;
}

/**
 * The four things a link carries, used both to make one and to change one that
 * is already out. What it points at is not among them on purpose: the address
 * is in somebody else's hands, and repointing it would show them something they
 * were never sent.
 */
export function LinkEditor({
  initial = EMPTY,
  cameras = true,
  camerasNote = 'sharing.camerasNote',
  submitLabel,
  busy,
  error,
  onSubmit,
  onCancel,
}: EditorProps) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(initial);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft(current => ({ ...current, [key]: value }));

  return (
    <div className={lifecycle.editor}>
      <div className={styles.fields}>
        <Field label={t('sharing.from')} value={draft.from} hint={t('sharing.fromStart')} help="shareWindow" onChange={value => set('from', value)} />
        <Field label={t('sharing.to')} value={draft.to} hint={t('sharing.toOpen')} onChange={value => set('to', value)} />
        <Field label={t('sharing.expires')} value={draft.expires} hint={t('sharing.never')} onChange={value => set('expires', value)} />
      </div>

      {cameras ? (
        <div className={ui.rowTop}>
          <div className={ui.textColumn}>
            <span>{t('sharing.cameras')}</span>
            <span className={ui.note}>{t(camerasNote)}</span>
          </div>
          <Switch label={t('sharing.cameras')} on={draft.includeCameras} onChange={on => set('includeCameras', on)} />
        </div>
      ) : null}

      {error ? <Refused error={error} /> : null}

      <div className={ui.wrap}>
        <button type="button" className={`${ui.button} ${ui.primary}`} disabled={busy} onClick={() => onSubmit(draft)}>
          {busy ? t('sharing.saving') : submitLabel}
        </button>
        <button type="button" className={ui.button} onClick={onCancel}>
          {t('sharing.cancel')}
        </button>
      </div>
    </div>
  );
}

/** A link that is already out, changed where it stands: in a grow's share sheet and in the list of every link. */
export function ChangeLink({ link, onDone, ...pictures }: { link: ShareLink; onDone: () => void } & Pick<EditorProps, 'cameras' | 'camerasNote'>) {
  const { t } = useTranslation();
  const zone = useZone();
  const update = useUpdateShareLink();
  const initial = {
    from: fieldDay(link.range.startsAt, zone),
    to: fieldDay(link.range.endsAt, zone),
    expires: fieldDay(link.expiresAt, zone),
    includeCameras: link.includeCameras,
  };

  return (
    <LinkEditor
      {...pictures}
      busy={update.isPending}
      error={update.error}
      initial={initial}
      submitLabel={t('sharing.save')}
      onCancel={onDone}
      onSubmit={draft => {
        // A field left as it was keeps its instant: a link made in Verlauf begins and ends by the clock, and saving
        // its pictures alone must not widen it to whole days.
        const range = rangeOf(draft, zone);
        update.mutate(
          {
            id: link.id,
            body: {
              range: {
                startsAt: draft.from === initial.from ? link.range.startsAt : range.startsAt,
                endsAt: draft.to === initial.to ? link.range.endsAt : range.endsAt,
              },
              includeCameras: draft.includeCameras,
              expiresAt: draft.expires === initial.expires ? link.expiresAt : dayEdgeInstant(draft.expires, endOfDayOn, zone),
            },
          },
          { onSuccess: onDone },
        );
      }}
    />
  );
}

function Field({
  label,
  value,
  hint,
  help,
  onChange,
}: {
  label: string;
  value: string;
  hint: string;
  help?: HelpTopic;
  onChange: (value: string) => void;
}) {
  // Pointed at by id, because a label names the first control inside it and the (i) would come first.
  const id = useId();

  return (
    <label className={`${ui.stack1} ${styles.field}`} htmlFor={id}>
      <span className="label">
        {label}
        {help ? <Help topic={help} /> : null}
      </span>
      <input
        id={id}
        className={`${ui.input} ${styles.date}`}
        type="date"
        value={value}
        placeholder={hint}
        aria-label={help ? label : undefined}
        onChange={event => onChange(event.target.value)}
      />
      <span className={styles.hint}>{value ? '' : hint}</span>
    </label>
  );
}

/** A link's stored instant as the day its date field holds, or nothing for an open end. */
const fieldDay = (at: string | null, zone: string | null): string => (at ? dayOf(new Date(at), zone) : '');
