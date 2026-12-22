import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useCameras } from '@/api/cameras';
import { useDevices, useReleaseDevice } from '@/api/devices';
import { isMissing, useDevicePlan } from '@/api/plans';
import { together } from '@/api/read';
import { useSpaces } from '@/api/spaces';
import { leaveUnderSheet } from '@/app/places';
import { LoadFailed } from '@/ui/PageState';
import { Sheet } from '@/ui/Sheet';
import { Answered, SheetAnswer } from '@/ui/SheetParts';
import ui from '@/ui/ui.module.css';
import { cameraTitle, deviceTitle, standingWith } from '@/ui/naming';
import sheet from './Maintenance.module.css';

/**
 * Giving a device up: after a sale, a move to another account or a swap, the
 * hardware leaves this account and whoever holds it next adds it with the
 * code its display shows. Without it a used device stays locked to its first
 * owner for good.
 *
 * It is the owner's alone and the last row of the device's page, and it is
 * asked twice, with two different buttons: what goes with the device and what
 * stays, then whether it is meant - because it cannot be taken back from here.
 */
export function ReleaseSheet({ deviceId, onClose, onReleased }: { deviceId: string; onClose: () => void; onReleased: () => void }) {
  const { t, i18n } = useTranslation();
  const devices = useDevices();
  const spaces = useSpaces();
  const cameras = useCameras();
  const plan = useDevicePlan(deviceId);
  const { release, forget } = useReleaseDevice(deviceId);
  const [sure, setSure] = useState(false);
  const device = devices.data?.items.find(one => one.id === deviceId);
  if (!device) return null;

  const name = deviceTitle(device, t, standingWith(device, devices.data?.items));
  const place = spaces.data?.items.find(space => space.id === device.spaceId)?.name ?? null;
  // What the server lets go of with the claim: every camera read through the device, its plan if one is stored, its alarms.
  const goes =
    cameras.data && (plan.data || isMissing(plan.error))
      ? new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format([
          ...(plan.data ? [t('release.goes.plan')] : []),
          t('release.goes.alarms'),
          ...cameras.data.items
            .filter(camera => camera.deviceId === deviceId && camera.removedAt === null)
            .map(camera => t('release.goes.camera', { name: cameraTitle(camera, device, t) })),
        ])
      : null;
  const unread = [cameras, plan].filter(read => read.isError && !read.data && !isMissing(read.error));
  // The device is still in the list while the answer is read; it is let go of
  // with the sheet, and its page with it - whose entry of the history is the one `onReleased` replaces.
  const done = () =>
    leaveUnderSheet(() => {
      onClose();
      forget();
      onReleased();
    });

  const actions =
    sure || release.isSuccess ? (
      <SheetAnswer done={release.isSuccess} error={release.error} onClose={onClose} onDone={done}>
        <button type="button" className={`${ui.button} ${ui.dangerFilled}`} disabled={release.isPending} onClick={() => release.mutate()}>
          {t(release.isPending ? 'release.releasing' : 'release.yes')}
        </button>
      </SheetAnswer>
    ) : (
      <>
        <button type="button" className={`${ui.button} ${ui.primary}`} disabled={goes === null && unread.length === 0} onClick={() => setSure(true)}>
          {t('release.next')}
        </button>
        <button type="button" className={ui.button} onClick={onClose}>
          {t('maintenance.cancel')}
        </button>
      </>
    );

  return (
    <Sheet
      title={t(sure && !release.isSuccess ? 'release.sureTitle' : 'release.title', { name })}
      onClose={release.isSuccess ? done : onClose}
      actions={actions}
    >
      <div className={sheet.body}>
        {release.isSuccess ? (
          <Answered>{t('release.done', { name })}</Answered>
        ) : sure ? (
          <p>{t('release.sure', { name })}</p>
        ) : (
          <>
            <p>{t('release.what', { name })}</p>
            {unread.length > 0 ? (
              <>
                <LoadFailed read={together(...unread)} />
                <p>{t('release.goesUnread')}</p>
              </>
            ) : (
              <p>{goes === null ? t('home.waiting') : t('release.goesWithIt', { what: goes })}</p>
            )}
            <p className={ui.note}>{place ? t('release.stays', { place }) : t('release.staysNowhere')}</p>
          </>
        )}
      </div>
    </Sheet>
  );
}
