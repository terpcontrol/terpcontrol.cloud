import { useTranslation } from 'react-i18next';
import { refusalCode } from '@/api/problem';
import { Refused } from '@/ui/PageState';
import styles from './CameraPage.module.css';

/**
 * Why a film asked for is not made, where it was asked for: under the page's
 * buttons, or in the sheet that stands over them. A span filmed in the dark, or
 * one holding too few pictures, is no fault: it is said in the warning's colour,
 * and in the app's own words in any language, since they name the controls where
 * such a film is put together.
 */
export function FilmRefused({ error }: { error: unknown }) {
  const { t } = useTranslation();
  const code = refusalCode(error);

  return code === 'all_dark' || code === 'too_few_pictures' || code === 'pictures_gone' ? (
    <p className={styles.spanRefused} role="alert">
      {t(`problem.code.${code}`)}
    </p>
  ) : (
    <Refused error={error} fallback={t('camera.askFailed')} />
  );
}
