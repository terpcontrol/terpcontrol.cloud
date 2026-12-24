import { Images } from 'lucide-react';
import type { DateTime } from 'luxon';
import { useEffect, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import type { GrowChapter, GrowListItem, GrowPicturesWeek } from '@fg2/shared-types/v1';
import { useCamerasShape } from '@/api/cameras';
import { useGrowPictures } from '@/api/grows';
import { itemsOf } from '@/api/pages';
import { THUMBNAIL_WIDTH, mediaUrl, useSession } from '@/api/session';
import { useLog } from '@/log/log-context';
import { EarlierButton } from '@/ui/EarlierButton';
import { LoadFailed, NothingHere, RefreshFailed, Waiting } from '@/ui/PageState';
import { enough, growStanding, standsIn, useMayWith } from '@/ui/session-access';
import ui from '@/ui/ui.module.css';
import { hasFilm, picturesOfDay, sourceOf, stageOfWeek, type GrowPicture } from '../diary/days';
import { FilmCard } from '../diary/Film';
import { daysOfChapter } from '../phases/chapters';
import { PictureShow } from './PictureShow';
import styles from './Pictures.module.css';

const WHICH = ['all', 'photos', 'camera'] as const;
type Which = (typeof WHICH)[number];

/** A camera's picture stays the camera's when somebody makes a diary line of it; a photo is what a phone took. */
const shownBy: Record<Which, (picture: GrowPicture) => boolean> = {
  all: () => true,
  photos: picture => picture.cameraId === null,
  camera: picture => picture.cameraId !== null,
};

const whichOf = (asked: string | null): Which => WHICH.find(one => one === asked) ?? 'all';

/**
 * The pictures of a grow: the newest week film on top, then week by week the
 * camera's picture of each day and what was written into the diary, each
 * named by its day or as somebody's own. They are the diary's weeks read for
 * their pictures alone, without the climate a diary card shows, so the weeks
 * before arrive the way the diary's do and cost the server no time series.
 */
export function Pictures({ grow, now, chapter = null }: { grow: GrowListItem; now: DateTime; chapter?: GrowChapter | null }) {
  const { t } = useTranslation();
  const { user } = useSession();
  const { openDetails } = useLog();
  const read = useGrowPictures(grow.id, daysOfChapter(chapter));
  const cameras = useCamerasShape();
  const mayLog = enough(useMayWith()(growStanding(grow)), 'log') && grow.endedAt === null;

  if (read.isPending) return <Waiting lines={4} />;
  if (!read.data) return <LoadFailed retry={() => void read.refetch()} />;

  const weeks = itemsOf(read.data);

  return (
    <PicturesView
      weeks={weeks}
      chapter={chapter}
      picture={mediaUrl}
      userId={user?.id ?? null}
      running={grow.endedAt === null}
      watched={(cameras.data?.items ?? []).some(camera => grow.summary.locations.some(location => location.spaceId === camera.spaceId))}
      more={read.hasNextPage ? { load: () => void read.fetchNextPage(), pending: read.isFetchingNextPage, failed: read.isFetchNextPageError } : null}
      failed={<RefreshFailed failedAt={read.isError ? read.dataUpdatedAt : null} now={now} />}
      show={(pictures, opened, close) => <PictureShow grow={grow} pictures={pictures} opened={opened} onClose={close} />}
    >
      {mayLog ? (
        <button
          type="button"
          className={`${ui.pill} ${styles.add}`}
          onClick={() =>
            openDetails('photo', {
              key: `grow:${grow.id}`,
              label: grow.name,
              growId: grow.id,
              spaceId: null,
              plantIds: [],
              dayNumber: grow.summary.dayNumber,
              standsIn: standsIn(grow),
            })
          }
        >
          + {t('grow.pictures.add')}
        </button>
      ) : null}
    </PicturesView>
  );
}

/**
 * The pictures as a page, whoever looks at them. What the grower can do with
 * one is in what it opens in (`show`); a reader from outside is shown nobody's
 * pictures as their own.
 */
export function PicturesView({
  weeks,
  chapter,
  picture: source,
  userId,
  running: growRuns,
  watched: watches,
  more,
  failed = null,
  show,
  children = null,
}: {
  weeks: GrowPicturesWeek[];
  /** The phase the weeks are those of; null is the whole grow. */
  chapter: GrowChapter | null;
  picture: (mediaId: string, width?: number) => string | null;
  /** Whose photos are "yours"; null for a reader from outside. */
  userId: string | null;
  running: boolean;
  /** Whether a camera watches the grow now, as far as this reader knows of it. */
  watched: boolean;
  more: { load: () => void; pending: boolean; failed: boolean } | null;
  failed?: ReactNode;
  show: (pictures: GrowPicture[], opened: GrowPicture, close: () => void) => ReactNode;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  // Which pictures are shown is part of the address, so a reload and a link keep it.
  const [params, setParams] = useSearchParams();
  const asked = whichOf(params.get('show'));
  const [viewing, setViewing] = useState<GrowPicture | null>(null);
  const showOnly = (one: Which) =>
    setParams(
      before => {
        const next = new URLSearchParams(before);
        if (one === 'all') next.delete('show');
        else next.set('show', one);
        return next;
      },
      { replace: true },
    );
  // A phase's films are on its card over the pictures.
  const film = chapter ? null : (weeks.find(hasFilm) ?? null);
  const all = weeks.flatMap(week => week.days).flatMap(picturesOfDay);
  // "Kamera" is a choice only where a camera watches the grow or once did.
  const watched = watches || all.some(shownBy.camera);
  const offered = WHICH.filter(one => one !== 'camera' || watched);
  const which = offered.includes(asked) ? asked : 'all';
  const byWeek = weeks
    .map(week => ({ week, pictures: week.days.flatMap(picturesOfDay).filter(shownBy[which]) }))
    .filter(row => row.pictures.length > 0);
  const pictures = byWeek.flatMap(row => row.pictures);
  // The newest week of a grow still running is the one it is in: "this week, from day 29".
  const running = growRuns && (chapter === null || chapter.dayTo === null) ? (weeks[0]?.weekNumber ?? null) : null;
  const heading = (week: GrowPicturesWeek): string =>
    week.weekNumber === running
      ? t('grow.pictures.thisWeek', { day: week.dayFrom })
      : // In a phase its name is over the page, and two of its rows would carry the same week of it.
        [chapter ? null : stageOfWeek(t, week), t('grow.diary.days', { from: week.dayFrom, to: week.dayTo })].filter(Boolean).join(' · ');

  // A grow that was long finished, or whose camera was taken away, has no picture in its newest weeks: the weeks before
  // are read until one has some, rather than opening the page on nothing.
  const seeking = byWeek.length === 0 && more !== null && !more.failed;
  const { load, pending } = more ?? {};
  useEffect(() => {
    if (seeking && !pending) load?.();
  });

  return (
    <div className={`${ui.stack3} ${styles.pictures}`}>
      {failed}
      <div className={styles.which} role="group" aria-label={t('grow.pictures.whichLabel')}>
        {offered.map(one => (
          <button key={one} type="button" aria-pressed={which === one} onClick={() => showOnly(one)}>
            {t(`grow.pictures.which.${one === 'photos' && userId === null ? 'othersPhotos' : one}`)}
          </button>
        ))}
      </div>

      {film && which !== 'photos' && byWeek.length > 0 ? <FilmCard key={film.film.mediaId} week={film} picture={source} /> : null}

      {/* Weeks without a picture are not the whole grow without one, while earlier weeks are still to be asked for. */}
      {seeking ? <Waiting lines={4} /> : null}
      {byWeek.length === 0 && !seeking ? (
        <NothingHere icon={Images}>
          {t(more ? 'grow.pictures.noneInWeeks' : `grow.pictures.${chapter ? 'noneInPhase' : 'none'}.${which}`)}
        </NothingHere>
      ) : null}
      {byWeek.map(({ week, pictures: inWeek }) => (
        <section key={week.weekNumber} className={`${ui.stack3} ${styles.week}`} aria-labelledby={`grow-pictures-${week.weekNumber}`}>
          <h2 id={`grow-pictures-${week.weekNumber}`}>{heading(week)}</h2>
          <ul className={styles.grid}>
            {inWeek.map(picture => (
              <li key={picture.mediaId}>
                <button type="button" onClick={() => setViewing(picture)}>
                  <img
                    className={ui.cover}
                    src={source(picture.mediaId, THUMBNAIL_WIDTH.still) ?? ''}
                    alt={t(picture.entry ? 'grow.diary.photoAlt' : 'grow.diary.stillAlt', { day: picture.dayNumber })}
                    loading="lazy"
                  />
                  <span className={styles.badge}>
                    {userId !== null && picture.cameraId === null ? sourceOf(t, picture, userId) : t('home.card.dayN', { day: picture.dayNumber })}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}

      {more && !seeking ? <EarlierButton pending={more.pending} load={more.load} /> : null}

      {children}

      {viewing ? show(pictures, viewing, () => setViewing(null)) : null}
    </div>
  );
}
