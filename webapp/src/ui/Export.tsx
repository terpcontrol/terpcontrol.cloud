import { Download } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Export } from '@/api/exports';
import { ageLabel } from './age';
import styles from './Export.module.css';
import { fileSize } from './figures';
import { Refused } from './PageState';
import ui from './ui.module.css';
import { useNow } from './useNow';

/**
 * An export, wherever one is offered: the end of a grow's report and the
 * account. The last file is on offer until a new one is asked for.
 */

/** What is going on: a zip being built, which can be cancelled, how long a finished one is there, or why there is none. */
export function ExportLines({ of: { state, building, start, cancel, download } }: { of: Export }) {
  const { t } = useTranslation();
  const job = state.data?.media?.exportJob;

  return (
    <>
      {building ? (
        <div className={ui.wrapRow}>
          <p className={styles.status} role="status">
            {t(job?.status === 'queued' ? 'export.queued' : 'export.rendering')}
          </p>
          <button type="button" className={`${ui.button} ${ui.quiet}`} disabled={cancel.isPending} onClick={() => cancel.mutate()}>
            {t('export.cancel')}
          </button>
        </div>
      ) : null}
      {job?.status === 'ready' ? <p className={styles.status}>{t('export.kept')}</p> : null}
      {job?.status === 'failed' ? (
        <p className={ui.problem} role="alert">
          {job.error || t('export.failedPlain')}
        </p>
      ) : null}
      <Refused error={start.error} />
      <Refused error={cancel.error} />
      <Refused error={download.error} />
      {/* A poll that stopped answering leaves the last state in place, so it has to say so rather than sit at "building the file…" for ever. */}
      <Refused error={state.error} />
    </>
  );
}

/** The last file, and the way to a new one. `ask` is how the first one is asked for, `look` how the place draws a button. */
export function ExportButtons({ of: { state, building, start, download }, ask, look }: { of: Export; ask: string; look: string }) {
  const { t } = useTranslation();
  const now = useNow();
  const status = state.data?.media?.exportJob?.status;
  const file = status === 'ready' ? state.data?.media : null;

  return (
    <>
      {/*
        A button rather than a link: the address it is downloaded from carries a
        token that lives for minutes, so it is asked for on the press.
      */}
      {file ? (
        <button type="button" className={`${look} ${ui.primary}`} disabled={download.isPending} onClick={() => download.mutate(file.id)}>
          <Download size={14} strokeWidth={1.75} aria-hidden />
          {t('export.download', { size: fileSize(file.bytes), age: ageLabel(file.exportJob?.endedAt ?? file.createdAt, now) })}
        </button>
      ) : null}
      <button type="button" className={look} disabled={!state.data || building || start.isPending} onClick={() => start.mutate()}>
        {status === 'failed' ? t('home.retry') : file ? t('export.anew') : ask}
      </button>
    </>
  );
}
