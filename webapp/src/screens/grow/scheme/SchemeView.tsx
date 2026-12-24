import { FlaskConical } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { GrowScheme } from '@fg2/shared-types/v1';
import { growSchemeLabel, schemeVersionLabel, useSchemes } from '@/api/schemes';
import { Facts } from '@/ui/Facts';
import { looseFigure } from '@/ui/figures';
import { NothingHere } from '@/ui/PageState';
import { BasedOn } from './BasedOn';
import { waterKey } from './grid';
import { GridEditor } from './GridEditor';
import styles from './Scheme.module.css';

/**
 * What a grow is fed, for a reader from outside: the Feeding tab's grid with
 * its strength, its water and its week, and nothing to change on it. A scheme
 * of the grower's own is said to be that; its name is on their shelf. `week` is
 * the one the grow is in today, and null where a reader is told of an earlier day.
 */
export function SchemeView({ scheme, week, autoflower }: { scheme: GrowScheme | null; week: number | null; autoflower: boolean }) {
  const { t } = useTranslation();
  const shipped = useSchemes().data ?? [];

  if (!scheme) return <NothingHere icon={FlaskConical}>{t('grow.noScheme')}</NothingHere>;

  const { origin } = scheme;
  const asset = origin.type === 'asset' ? shipped.find(one => one.id === origin.assetId) : undefined;
  // A scheme of their own may have begun as a chart we ship, and then still says its medium by that chart's key.
  const charts = asset ? [asset] : shipped;
  const medium = charts.flatMap(one => one.plantTypes).find(one => one.key === scheme.plantType)?.name ?? scheme.plantType;

  return (
    <div className={styles.page}>
      <BasedOn
        name={growSchemeLabel(origin, shipped, [], t('grow.ownScheme'))}
        edited={scheme.edited}
        version={origin.type === 'asset' ? schemeVersionLabel(origin.version) : null}
        onOpen={null}
        openLabel=""
      />
      <Facts
        className={styles.note}
        facts={[
          medium || null,
          t('grow.strength', { percent: Math.round(scheme.strength * 100) }),
          `${t(waterKey(scheme.waterEc))}${scheme.waterEc === null ? '' : ` · ${t('grow.scheme.ecPlaceholder')} ${looseFigure(scheme.waterEc)}`}`,
          !autoflower && scheme.flipWeek !== null ? `${t('grow.scheme.flip')} ${t('grow.scheme.weekShort', { week: scheme.flipWeek })}` : null,
        ]}
      />
      <GridEditor grid={scheme.grid} currentWeek={week} mayEdit={false} waterEc={scheme.waterEc} reset={null} onEdit={() => undefined}>
        {week !== null ? <p className={styles.note}>{t('grow.scheme.thisWeekLine', { week })}</p> : null}
      </GridEditor>
    </div>
  );
}
