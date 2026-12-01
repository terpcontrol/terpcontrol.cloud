import type { DateTime } from 'luxon';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Device, DeviceClass, Firmware, FirmwareChannel, Fleet, FleetClass, FleetFirmwareStats } from '@fg2/shared-types/v1';
import { RELEASE_CHANNELS } from '@fg2/shared-types/v1-schemas/firmware-channels.js';
import {
  useAdminDevices,
  useDeleteFirmware,
  useDeviceClasses,
  useFirmwares,
  useFleet,
  useRenameBuilds,
  useUpdateDeviceClass,
  useUploadBinary,
} from '@/api/admin';
import { itemsOf, useFollowCursor } from '@/api/pages';
import { Facts } from '@/ui/Facts';
import { NameSheet } from '@/ui/NameSheet';
import { Sheet } from '@/ui/Sheet';
import { typeName } from '@/ui/naming';
import { together } from '@/api/read';
import { NothingHere, Refused } from '@/ui/PageState';
import { durationFigure } from '@/ui/age';
import { AdminHead, AdminNotLoaded, Label, OutOfTheRow } from './parts';
import ui from '@/ui/ui.module.css';
import { useNow } from '@/ui/useNow';
import { CLOCK, useZone, zoned } from '@/ui/zone';
import { ClassRollout } from './ClassRollout';
import { channelStands, staged } from './rollout';
import { buildRows, deletable, OLD_ORDER, sameRelease, type BuildRow, type BuildSort, type Sorting } from './firmware-rows';
import styles from './Admin.module.css';
import { Answer } from '@/ui/Asking';

type Channel = Exclude<FirmwareChannel, 'manual'>;

/**
 * The builds this cloud hands out, and where each class is handing them.
 *
 * Every function of the old fleet page, class by class as it was: a class's
 * name, description, pace and channels, and under them a table of its builds
 * with what the fleet runs of each - online, total, installing, gave up, how
 * long an update took - and the row for devices on a build nobody registered.
 * A row points a channel at its build in one step, renames the release, takes
 * a file, and is deleted once nothing points at it and no device runs it. The
 * switch at the top, on by default, narrows the tables to what a grower can pick.
 *
 * A build's `version` is the name a person reads - what the release was called
 * when the build container registered it, the same on every class's build of
 * it. Its `name` is the class's type ("fridge") and tells nothing apart.
 */
export function FirmwareScreen() {
  const { t } = useTranslation();
  const now = useNow();
  const [sorting, setSorting] = useState<Sorting>(OLD_ORDER);
  // On by default (Chris, 2026-12-01): a build older than the last stable one that never shipped is rarely wanted.
  const [onlyGrowers, setOnlyGrowers] = useState(true);

  const fleet = useFleet();
  const classes = useDeviceClasses();
  const firmwares = useFirmwares(null);
  const devices = useAdminDevices();

  useFollowCursor(firmwares);
  useFollowCursor(devices);

  const header = (
    <AdminHead title={t('admin.firmware.title')} readAt={firmwares.dataUpdatedAt}>
      <label className={`${ui.wrapRow} ${styles.check}`}>
        <input type="checkbox" checked={onlyGrowers} onChange={event => setOnlyGrowers(event.target.checked)} />
        <span>{t('admin.firmware.onlyGrowers')}</span>
      </label>
      <span className={styles.consequence}>{t('admin.firmware.onlyGrowersWhat')}</span>
    </AdminHead>
  );

  if (classes.isPending || firmwares.isPending) return <AdminNotLoaded head={header} />;

  if (!classes.data || !firmwares.data) return <AdminNotLoaded head={header} read={together(classes, firmwares)} />;

  const builds = itemsOf(firmwares.data);
  const allDevices = itemsOf(devices.data);
  const known = classes.data.items;
  const homeless = builds.filter(build => !known.some(deviceClass => deviceClass.id === build.classId));

  return (
    <section className={ui.stack4}>
      {header}

      <section className={styles.card}>
        <div className={styles.cardHead}>
          <Label text={t('admin.firmware.classes')} help="firmwareClasses" />
        </div>
        {known.map(deviceClass => {
          const fleetClass = fleet.data?.classes.find(one => one.classId === deviceClass.id);
          return (
            <div key={deviceClass.id} className={styles.block}>
              {/* Keyed by what is stored: a channel pointed from a row below, or by another operator, is a new start for the draft. */}
              <ClassRollout
                key={JSON.stringify(deviceClass)}
                deviceClass={deviceClass}
                fleetClass={fleetClass}
                devices={allDevices}
                firmwares={builds}
                now={now}
              />
              <BuildTable
                rows={buildRows(deviceClass, builds, fleetClass, sorting, onlyGrowers)}
                deviceClass={deviceClass}
                classes={known}
                fleetClass={fleetClass}
                builds={builds}
                devices={allDevices}
                now={now}
                sorting={sorting}
                onSort={setSorting}
              />
            </div>
          );
        })}
      </section>

      {homeless.length > 0 ? <Homeless builds={homeless} all={builds} classes={known} fleet={fleet.data} /> : null}

      {builds.length === 0 ? <NothingHere>{t('admin.firmware.noBuilds')}</NothingHere> : null}
    </section>
  );
}

/** A column heading that sorts the tables by it; pressed again, the other way round. */
function SortHead({ by, label, sorting, onSort }: { by: BuildSort; label: string; sorting: Sorting; onSort: (next: Sorting) => void }) {
  const active = sorting.by === by;
  return (
    <th aria-sort={active ? (sorting.ascending ? 'ascending' : 'descending') : 'none'}>
      <button type="button" className={styles.sortHead} onClick={() => onSort({ by, ascending: active ? !sorting.ascending : true })}>
        {label}
        <span aria-hidden>{active ? (sorting.ascending ? ' ↑' : ' ↓') : ''}</span>
      </button>
    </th>
  );
}

function BuildTable({
  rows,
  deviceClass,
  classes,
  fleetClass,
  builds,
  devices,
  now,
  sorting,
  onSort,
}: {
  rows: BuildRow[];
  deviceClass: DeviceClass;
  classes: DeviceClass[];
  fleetClass: FleetClass | undefined;
  builds: Firmware[];
  devices: Device[];
  now: DateTime;
  sorting: Sorting;
  onSort: (next: Sorting) => void;
}) {
  const { t } = useTranslation();

  return (
    <div className={styles.tableCard}>
      <table className={styles.table} aria-label={t('admin.firmware.buildsOf', { name: typeName(deviceClass.name, t) })}>
        <thead>
          <tr>
            <SortHead by="build" label={t('admin.firmware.column.build')} sorting={sorting} onSort={onSort} />
            <SortHead by="registered" label={t('admin.firmware.column.registered')} sorting={sorting} onSort={onSort} />
            <SortHead by="devices" label={t('admin.firmware.column.running')} sorting={sorting} onSort={onSort} />
            <th>{t('admin.firmware.column.updateTime')}</th>
            <th>{t('admin.firmware.column.channels')}</th>
            <th>{t('admin.firmware.column.actions')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(row =>
            row.build ? (
              <BuildLine
                key={row.build.id}
                build={row.build}
                stats={row.stats}
                deviceClass={deviceClass}
                classes={classes}
                fleetClass={fleetClass}
                builds={builds}
                devices={devices}
                now={now}
              />
            ) : (
              <tr key="unknown">
                <td className={styles.rowName}>{t('admin.firmware.unregistered')}</td>
                <td>—</td>
                <td className={styles.counts}>
                  <Counts stats={row.stats} />
                </td>
                <td>—</td>
                <td>—</td>
                <td />
              </tr>
            ),
          )}
        </tbody>
      </table>
    </div>
  );
}

function Counts({ stats }: { stats: FleetFirmwareStats | undefined }) {
  const { t } = useTranslation();
  if (!stats) return <>—</>;

  return (
    <Facts
      facts={[
        String(stats.total),
        t('admin.count.online', { count: stats.online }),
        stats.updating > 0 ? t('admin.count.installing', { count: stats.updating }) : null,
        stats.failed > 0 ? <span className={styles.trouble}>{t('admin.firmware.gaveUp', { count: stats.failed })}</span> : null,
      ]}
    />
  );
}

/** How long an update to the build took, on average and at most, in seconds as the old page said it. */
const seconds = (ms: number): string => durationFigure(Math.round(ms / 1000), 's');

function BuildLine({
  build,
  stats,
  deviceClass,
  classes,
  fleetClass,
  builds,
  devices,
  now,
}: {
  build: Firmware;
  stats: FleetFirmwareStats | undefined;
  deviceClass: DeviceClass;
  classes: DeviceClass[];
  fleetClass: FleetClass | undefined;
  builds: Firmware[];
  devices: Device[];
  now: DateTime;
}) {
  const { t } = useTranslation();
  const zone = useZone();
  const [open, setOpen] = useState<'upload' | 'rename' | 'delete' | Channel | null>(null);

  const on = RELEASE_CHANNELS.filter(channel => deviceClass.firmwareIds[channel] === build.id);
  const held = deletable(build, classes, stats);

  return (
    <tr data-channel={on[0] ?? undefined} className={styles.buildRow}>
      <td className={styles.idCell}>
        <span>{build.version}</span>
        {build.wasStable ? <div className={styles.consequence}>{t('admin.firmware.wasStable')}</div> : null}
        <div className={`mono ${styles.consequence} ${styles.buildId}`}>{build.id}</div>
      </td>
      <td className="mono">{zoned(build.createdAt, zone).toFormat(`yyyy-LL-dd ${CLOCK}`)}</td>
      <td className={styles.counts}>
        <Counts stats={stats} />
      </td>
      <td className={styles.numbers}>
        {stats?.averageUpdateMs != null && stats.maxUpdateMs != null
          ? t('admin.firmware.updateTime', { average: seconds(stats.averageUpdateMs), max: seconds(stats.maxUpdateMs) })
          : '—'}
      </td>
      <td>
        {/* Stacked rather than side by side: in one line the third chip went under the pinned actions at 1400 px. */}
        <span className={styles.channelChips}>
          {RELEASE_CHANNELS.map(channel => (
            <button
              key={channel}
              type="button"
              className={`${ui.chip} ${on.includes(channel) ? styles.pointed : ''}`}
              aria-pressed={on.includes(channel)}
              disabled={on.includes(channel)}
              onClick={() => setOpen(channel)}
            >
              {t(`devices.channel.${channel}`)}
            </button>
          ))}
        </span>
      </td>
      <td>
        <span className={`${ui.wrap} ${styles.actions}`}>
          <button type="button" className={ui.chip} onClick={() => setOpen('upload')}>
            {t('admin.firmware.upload')}
          </button>
          <button type="button" className={ui.chip} onClick={() => setOpen('rename')}>
            {t('admin.firmware.rename')}
          </button>
          {/* The server refuses while a channel points at the build; the old page also kept a build devices still run
              or install. Both are refused here with their reason rather than by a write known to come back. */}
          <button
            type="button"
            className={`${ui.chip} ${ui.danger}`}
            disabled={held !== null}
            title={held ? t(`admin.firmware.held.${held}`) : undefined}
            onClick={() => setOpen('delete')}
          >
            {t('admin.firmware.delete')}
          </button>
        </span>
        {held ? <span className={styles.consequence}>{t(`admin.firmware.held.${held}`)}</span> : null}

        <OutOfTheRow>
          {open === 'upload' ? <UploadSheet build={build} onClose={() => setOpen(null)} /> : null}
          {open === 'rename' ? <RenameSheet build={build} builds={builds} onClose={() => setOpen(null)} /> : null}
          {open === 'delete' ? <DeleteSheet build={build} onClose={() => setOpen(null)} /> : null}
          {open === 'stable' || open === 'beta' || open === 'alpha' ? (
            <PointSheet
              build={build}
              channel={open}
              deviceClass={deviceClass}
              fleetClass={fleetClass}
              builds={builds}
              devices={devices}
              now={now}
              onClose={() => setOpen(null)}
            />
          ) : null}
        </OutOfTheRow>
      </td>
    </tr>
  );
}

/**
 * One channel pointed at the row's build, which is what the old page's "beta", "alpha" and "rollout" buttons did.
 * It is the same write as the class's own Apply and is asked the same way, with what it reaches in the question.
 */
function PointSheet({
  build,
  channel,
  deviceClass,
  fleetClass,
  builds,
  devices,
  now,
  onClose,
}: {
  build: Firmware;
  channel: Channel;
  deviceClass: DeviceClass;
  fleetClass: FleetClass | undefined;
  builds: Firmware[];
  devices: Device[];
  now: DateTime;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const update = useUpdateDeviceClass();
  const stand = channelStands(deviceClass, fleetClass, devices, builds, now).find(one => one.channel === channel)!;

  return (
    <Sheet
      title={t('admin.firmware.confirmTitle', { name: typeName(deviceClass.name, t) })}
      onClose={onClose}
      actions={
        <button
          type="button"
          className={`${ui.button} ${ui.primary}`}
          disabled={update.isPending}
          onClick={() =>
            update.mutate(
              { classId: deviceClass.id, body: { firmwareIds: { ...deviceClass.firmwareIds, [channel]: build.id } } },
              { onSuccess: onClose },
            )
          }
        >
          {t('admin.firmware.confirmYes')}
        </button>
      }
    >
      <p className={styles.sheetBody}>{t('admin.firmware.confirmBody')}</p>
      <p className={styles.sheetBody}>
        {t('admin.firmware.willPoint', {
          channel: t(`devices.channel.${channel}`),
          build: build.version,
          devices: t('admin.count.devices', { count: stand.devices }),
          reach: deviceClass.rollout.paused ? 0 : staged(deviceClass.rollout.percent, stand.devices),
          concurrent: deviceClass.concurrentUpdates,
        })}
      </p>
      {deviceClass.rollout.paused ? <p className={styles.sheetBody}>{t('admin.firmware.pausedStill')}</p> : null}
      <Refused error={update.error} />
    </Sheet>
  );
}

/** Builds whose class is gone: still listed, so they can be renamed and deleted, but no channel can point at them. */
function Homeless({ builds, all, classes, fleet }: { builds: Firmware[]; all: Firmware[]; classes: DeviceClass[]; fleet: Fleet | undefined }) {
  const { t } = useTranslation();
  const zone = useZone();
  const [open, setOpen] = useState<{ build: Firmware; what: 'rename' | 'delete' } | null>(null);

  return (
    <section className={styles.card}>
      <div className={styles.cardHead}>
        <span className="label">{t('admin.firmware.homeless')}</span>
      </div>
      <div className={styles.tableCard}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>{t('admin.firmware.column.build')}</th>
              <th>{t('admin.firmware.column.class')}</th>
              <th>{t('admin.firmware.column.registered')}</th>
              <th>{t('admin.firmware.column.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {builds.map(build => {
              const held = deletable(
                build,
                classes,
                fleet?.classes.flatMap(one => one.firmwares).find(one => one.firmwareId === build.id),
              );
              return (
                <tr key={build.id}>
                  <td className={styles.idCell}>
                    <span>{build.version}</span>
                    <div className={`mono ${styles.consequence} ${styles.buildId}`}>{build.id}</div>
                  </td>
                  <td className="mono">{build.classId}</td>
                  <td className="mono">{zoned(build.createdAt, zone).toFormat(`yyyy-LL-dd ${CLOCK}`)}</td>
                  <td>
                    <span className={`${ui.wrap} ${styles.actions}`}>
                      <button type="button" className={ui.chip} onClick={() => setOpen({ build, what: 'rename' })}>
                        {t('admin.firmware.rename')}
                      </button>
                      <button
                        type="button"
                        className={`${ui.chip} ${ui.danger}`}
                        disabled={held !== null}
                        onClick={() => setOpen({ build, what: 'delete' })}
                      >
                        {t('admin.firmware.delete')}
                      </button>
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {open?.what === 'rename' ? <RenameSheet build={open.build} builds={all} onClose={() => setOpen(null)} /> : null}
      {open?.what === 'delete' ? <DeleteSheet build={open.build} onClose={() => setOpen(null)} /> : null}
    </section>
  );
}

/**
 * One file of a build. The device asks for a file by name, so the name is part
 * of the address and is offered as the file's own - which is what a build
 * container writes and what the device was built to ask for.
 */
function UploadSheet({ build, onClose }: { build: Firmware; onClose: () => void }) {
  const { t } = useTranslation();
  const upload = useUploadBinary();
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState('');

  return (
    <Sheet
      title={t('admin.firmware.uploadTitle')}
      aside={build.version}
      onClose={onClose}
      actions={
        <button
          type="button"
          className={`${ui.button} ${ui.primary}`}
          disabled={!file || name.trim() === '' || upload.isPending}
          onClick={() => file && upload.mutate({ firmwareId: build.id, name: name.trim(), file }, { onSuccess: onClose })}
        >
          {t('admin.firmware.uploadIt')}
        </button>
      }
    >
      <p className={styles.sheetBody}>{t('admin.firmware.uploadBody')}</p>
      <label className={styles.field}>
        <span className="label">{t('admin.firmware.file')}</span>
        <input
          className={ui.input}
          type="file"
          onChange={event => {
            const picked = event.target.files?.[0] ?? null;
            setFile(picked);
            if (picked && name.trim() === '') setName(picked.name);
          }}
        />
      </label>
      <label className={styles.field}>
        <span className="label">{t('admin.firmware.fileName')}</span>
        <input className={ui.input} value={name} autoComplete="off" onChange={event => setName(event.target.value)} />
      </label>
      {file ? <p className={styles.consequence}>{t('admin.count.bytes', { count: file.size })}</p> : null}
      <Refused error={upload.error} />
    </Sheet>
  );
}

/**
 * Renaming the build: its version, which is what the release is called. The
 * old page renamed every build carrying the same version with it - one release
 * is one build per class - and so does this, unless the box is cleared: a
 * label such as "0.0.0" is carried by unrelated test builds too.
 */
function RenameSheet({ build, builds, onClose }: { build: Firmware; builds: Firmware[]; onClose: () => void }) {
  const { t } = useTranslation();
  const rename = useRenameBuilds();
  const others = sameRelease(build, builds).filter(other => other.id !== build.id);
  const [all, setAll] = useState(true);

  return (
    <NameSheet
      title={t('admin.firmware.renameTitle')}
      aside={build.version}
      fields={{ version: { label: t('admin.firmware.buildName'), value: build.version } }}
      error={rename.error}
      busy={rename.isPending}
      save={t('admin.firmware.renameIt')}
      ready={({ version }) => version !== '' && version !== build.version}
      onSave={({ version }) =>
        rename.mutate({ firmwareIds: [build.id, ...(all ? others.map(other => other.id) : [])], version }, { onSuccess: onClose })
      }
      onClose={onClose}
    >
      {others.length > 0 ? (
        <label className={`${ui.wrapRow} ${styles.check}`}>
          <input type="checkbox" checked={all} onChange={event => setAll(event.target.checked)} />
          <span>{t('admin.firmware.renameAll', { count: others.length, version: build.version })}</span>
        </label>
      ) : null}
    </NameSheet>
  );
}

/** Deleting a build takes its files with it, and a device part way through installing it has nothing left to fetch. */
function DeleteSheet({ build, onClose }: { build: Firmware; onClose: () => void }) {
  const { t } = useTranslation();
  const remove = useDeleteFirmware();

  return (
    <Sheet
      title={t('admin.firmware.deleteTitle')}
      aside={build.version}
      onClose={onClose}
      actions={
        <Answer
          yes={t('admin.firmware.deleteIt')}
          danger
          disabled={remove.isPending}
          onYes={() => remove.mutate(build.id, { onSuccess: onClose })}
          onCancel={onClose}
        />
      }
    >
      <p className={styles.sheetBody}>{t('admin.firmware.deleteBody', { build: build.version })}</p>
      <Refused error={remove.error} />
    </Sheet>
  );
}
