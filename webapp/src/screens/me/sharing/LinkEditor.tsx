import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ShareLink, ShareLinkUpdate } from '@fg2/shared-types/v1';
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
  /** What the link opens, which decides what it still shows without the pictures and what its end brings. */
  onto?: ShareLink['subject']['type'];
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
export function LinkEditor({ initial = EMPTY, cameras = true, onto = 'grow', submitLabel, busy, error, onSubmit, onCancel }: EditorProps) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(initial);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft(current => ({ ...current, [key]: value }));
  const fields = useRef<HTMLDivElement>(null);
  // A day typed by half reads as an empty field, which means no end at all, and a browser reports no change between the
  // two. So the fields themselves are asked: as one is left, and before anything is sent. While one is typed in it is
  // only cleared of the charge.
  const [halfTyped, setHalfTyped] = useState<string[]>([]);
  const look = () => {
    const found = [...(fields.current?.querySelectorAll('input') ?? [])].flatMap(field => (field.validity.badInput ? [field.name] : []));
    setHalfTyped(found);
    return found;
  };
  const cleared = () => halfTyped.length > 0 && look();

  return (
    <div className={lifecycle.editor}>
      <div className={styles.fields} ref={fields} onInput={cleared} onKeyUp={cleared} onBlur={look}>
        <Field
          label={t('sharing.from')}
          name="from"
          value={draft.from}
          half={halfTyped.includes('from')}
          hint={t('sharing.fromStart')}
          help="shareWindow"
          onChange={value => set('from', value)}
        />
        <Field
          label={t('sharing.to')}
          name="to"
          value={draft.to}
          half={halfTyped.includes('to')}
          hint={t('sharing.toOpen')}
          onChange={value => set('to', value)}
        />
        <Field
          label={t('sharing.expires')}
          name="expires"
          value={draft.expires}
          half={halfTyped.includes('expires')}
          hint={t('sharing.never')}
          onChange={value => set('expires', value)}
        />
      </div>
      {/* The server gives a grow's link over days that end the curves of the place, which nobody would guess from a date. */}
      {onto === 'grow' && draft.to ? <p className={ui.note}>{t('sharing.endCurves')}</p> : null}

      {cameras ? (
        <div className={ui.rowTop}>
          <div className={ui.textColumn}>
            <span>{t('sharing.cameras')}</span>
            <span className={ui.note}>{t(onto === 'space' ? 'sharing.camerasNotePlace' : 'sharing.camerasNote')}</span>
          </div>
          <Switch label={t('sharing.cameras')} on={draft.includeCameras} onChange={on => set('includeCameras', on)} />
        </div>
      ) : null}

      {error ? <Refused error={error} /> : null}

      <div className={ui.wrap}>
        <button
          type="button"
          className={`${ui.button} ${ui.primary}`}
          disabled={busy || halfTyped.length > 0}
          onClick={() => look().length > 0 || onSubmit(draft)}
        >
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
export function ChangeLink({ link, cameras, onDone }: { link: ShareLink; cameras?: boolean; onDone: () => void }) {
  const { t } = useTranslation();
  const zone = useZone();
  const update = useUpdateShareLink();
  // As the form was opened: a change is measured against what stood in the fields, whatever reached the link since.
  const [initial] = useState(() => ({
    from: fieldDay(link.range.startsAt, zone),
    to: fieldDay(link.range.endsAt, zone),
    expires: fieldDay(link.expiresAt, zone),
    includeCameras: link.includeCameras,
  }));

  return (
    <LinkEditor
      cameras={cameras}
      onto={link.subject.type}
      busy={update.isPending}
      error={update.error}
      initial={initial}
      submitLabel={t('sharing.save')}
      onCancel={onDone}
      onSubmit={draft => {
        // Only what was changed is sent: the rest may have been changed elsewhere since the form was opened. The window
        // is one part, so its two ends go together; a day left as it was keeps its instant: a link made in Verlauf begins and ends by the clock, not at midnight.
        const range = rangeOf(draft, zone);
        const [from, to] = [draft.from !== initial.from, draft.to !== initial.to];
        const body: ShareLinkUpdate = {
          ...(from || to ? { range: { startsAt: from ? range.startsAt : link.range.startsAt, endsAt: to ? range.endsAt : link.range.endsAt } } : {}),
          ...(draft.includeCameras === initial.includeCameras ? {} : { includeCameras: draft.includeCameras }),
          ...(draft.expires === initial.expires ? {} : { expiresAt: dayEdgeInstant(draft.expires, endOfDayOn, zone) }),
        };
        if (Object.keys(body).length === 0) return onDone();
        update.mutate({ id: link.id, body }, { onSuccess: onDone });
      }}
    />
  );
}

function Field({
  name,
  label,
  value,
  half,
  hint,
  help,
  onChange,
}: {
  name: keyof Draft;
  label: string;
  value: string;
  /** Whether it was left with part of a day in it: its value is then empty, as if nobody had typed anything. */
  half: boolean;
  hint: string;
  help?: HelpTopic;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  // Pointed at by id, because a label names the first control inside it and the (i) would come first.
  const id = useId();
  const said = useId();

  return (
    <label className={`${ui.stack1} ${styles.field}`} htmlFor={id}>
      <span className="label">
        {label}
        {help ? <Help topic={help} /> : null}
      </span>
      <input
        id={id}
        name={name}
        className={`${ui.input} ${styles.date}`}
        type="date"
        value={value}
        placeholder={hint}
        // The line under it describes the field; inside the label it would be read as part of its name too.
        aria-label={label}
        aria-describedby={said}
        aria-invalid={half || undefined}
        onChange={event => onChange(event.target.value)}
      />
      <span className={styles.hint} id={said}>
        {half ? (
          <span className={styles.unclear} role="alert">
            {t('sharing.dayUnclear')}
          </span>
        ) : value ? (
          ''
        ) : (
          hint
        )}
      </span>
    </label>
  );
}

/** A link's stored instant as the day its date field holds, or nothing for an open end. */
const fieldDay = (at: string | null, zone: string | null): string => (at ? dayOf(new Date(at), zone) : '');
