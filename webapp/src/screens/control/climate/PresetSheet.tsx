import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Device, GerminationChoices as ChoiceValues } from '@fg2/shared-types/v1';
import { GERMINATION_HUMIDITY } from '@fg2/shared-types/v1-schemas/climate-presets.js';
import { serverNow } from '@/api/clock';
import { useGrows } from '@/api/grows';
import { useDiaryLayer } from '@/api/layers';
import { useSpaceOverview } from '@/api/spaces';
import { darkStage } from '@/ui/climate-hardware';
import { Help } from '@/ui/Help';
import { Refused } from '@/ui/PageState';
import { CLIMATE_CHOICES, climateChoiceName, type ClimateChoice } from '@/ui/presets';
import { Sheet } from '@/ui/Sheet';
import { Choice, Choices } from '@/ui/SheetParts';
import ui from '@/ui/ui.module.css';
import { targetFigure } from '@/ui/units';
import { useZone } from '@/ui/zone';
import { stageThere } from '@/screens/grow/progress';
import { alsoIn } from '@/screens/space/movable-grows';
import { GerminationChoices } from '../germination/GerminationChoices';
import { choicesOf } from '../germination/germination-choices';
import { lampsBack, lampsSaid } from '../held-light';
import { hoursWritten } from '../targets/schedule-words';
import { shapeOf, type Shape } from '../targets/day-night';
import { prefilled, presetOf, type TargetsDraft } from '../targets/targets-draft';
import { FIGURES, figureName, figureText, movedFields, spellChangeOf, type FigureField } from './figures';
import styles from './Climate.module.css';

/**
 * The climates offered for a device: every one, and for an AIR fan every one but germination. That is the dark, which
 * a fan cannot make, and what goes with it - its mode, its end, what is done about the humidity - is a controller's.
 */
const choicesFor = (device: Device): readonly ClimateChoice[] =>
  device.type === 'fan' ? CLIMATE_CHOICES.filter(chip => chip.stage !== 'germination') : CLIMATE_CHOICES;

/**
 * A stage's climate, taken over: the chips, what the one picked would set -
 * each figure it moves, from what to what - and whether it starts or ends a
 * drying spell or a germination, all before "Übernehmen" writes it. A preset
 * moves the targets and nothing else; the grow's phase is moved in the grow.
 * One whose figures already stand is taken all the same where the button
 * names no preset or another: it moves nothing and gives the figures its name.
 *
 * This is the one place a device is put into germination or drying and taken
 * out of them: by another preset, or - while such a spell runs - by the chip
 * that ends it without a new climate, which says what the server then puts
 * back. While it germinates, what germination does about the humidity is
 * changed here too, without taking the preset again.
 */
export function PresetSheet({
  device,
  shape,
  baseline,
  hasCo2,
  humidifier,
  chosen,
  lamps = [],
  pauses,
  runs,
  switchesOn = false,
  start = null,
  startEnding = false,
  busy,
  error,
  onSave,
  onEnd,
  onClose,
}: {
  device: Device;
  shape: Shape;
  baseline: TargetsDraft;
  hasCo2: boolean;
  humidifier: boolean;
  /** The preset the stored figures are, which is the chip drawn chosen until another is picked. */
  chosen: ClimateChoice | null;
  /** The lamps of its place (`lampsAmong`), each set on its own: a climate says whose light it sets and what the others keep. */
  lamps?: readonly Device[];
  pauses: (next: TargetsDraft, chip: ClimateChoice, choices?: ChoiceValues) => string | null;
  /** The running plan, by name: ending a spell pauses it. */
  runs: string | null;
  /** The control is switched off, and applying a preset switches it on. */
  switchesOn?: boolean;
  /** The chip picked as the sheet opens - Betriebsart's germination or drying - or ending the spell that runs. */
  start?: ClimateChoice | null;
  startEnding?: boolean;
  busy: boolean;
  error: Error | null;
  /** `label` is what the toast says was saved. */
  onSave: (next: TargetsDraft, chip: ClimateChoice, choices: ChoiceValues | undefined, label: string) => Promise<boolean>;
  /** Ends the spell that runs and leaves the climate to what the server kept from before it. */
  onEnd: (spell: 'drying' | 'germination') => Promise<boolean>;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const zone = useZone();
  const [picked, setPicked] = useState<ClimateChoice | null>(start);
  const [ending, setEnding] = useState(startEnding);
  const [changes, setChanges] = useState<Partial<ChoiceValues> | null>(null);
  const [asked, setAsked] = useState(false);
  const running = shape.regime === 'drying' || shape.regime === 'germination' ? shape.regime : null;
  const diary = useDiaryLayer();
  const place = useSpaceOverview(device.spaceId ?? '', diary).data;
  // Every grow standing in the place keeps its phase: a preset moves the targets alone.
  const stays = alsoIn(useGrows(diary).data?.items, device.spaceId, undefined).flatMap(grow => {
    const stage = stageThere(grow, place);
    return stage ? [{ name: grow.name, stage: t(`home.stage.${stage}`) }] : [];
  });

  const preset = picked ? presetOf(picked) : null;
  const next = preset ? prefilled(baseline, preset) : baseline;
  const drying = spellChangeOf(picked, device, 'drying');
  const germination = spellChangeOf(picked, device, 'germination');
  const germinates = !ending && (picked ? picked.stage === 'germination' : shape.regime === 'germination');
  const choices: ChoiceValues = { ...choicesOf(device), ...(changes ?? {}) };
  const after = picked
    ? shapeOf(device, next, { drying: picked.stage === 'drying', germination: germinates, humidified: humidifier && choices.humidifierHolds })
    : shape;
  // A tent without a CO2 sensor has no CO2 to set, and a fan no lamp: what the preset says of them is not a change here.
  // A spell holds the night's figures round the clock, so the day's are not named beside them under the same words.
  const spell = after.regime === 'drying' || after.regime === 'germination';
  const moved = movedFields(next, baseline).filter(
    field =>
      (field !== 'co2' || hasCo2) &&
      (device.type !== 'fan' || (field !== 'co2' && field !== 'lightLimit')) &&
      !(spell && FIGURES[field].half === 'day' && field !== 'co2'),
  );
  // Ending a spell by itself puts back what it wrote over, figure by figure where the server kept it - and a germination
  // ends on the climate the server names (`endsOn`), "Sämling · mit Licht" where none had a name, whose figures it writes.
  const endsOn = running ? device.control?.endsOn : undefined;
  const endsOnPreset = running === 'germination' && endsOn ? presetOf(endsOn) : null;
  const kept: Partial<Record<FigureField, number | null>> = endsOnPreset
    ? prefilled(baseline, endsOnPreset)
    : ((running === 'drying' ? device.control?.afterDrying : device.control?.afterGermination) ?? {});
  // The climate a germination ends on brings its light hours with it, as a preset picked does.
  const lightHours = ending && endsOnPreset ? (endsOnPreset.lightHours ?? baseline.lightHours) : next.lightHours;
  const hours = lightHours !== baseline.lightHours && device.type !== 'fan';
  const figures = ending
    ? (Object.keys(FIGURES) as FigureField[]).flatMap(field => {
        const to = kept[field] ?? null;
        return to === null || to === baseline[field] || (field === 'co2' && !hasCo2) ? [] : [{ field, to }];
      })
    : moved.map(field => ({ field, to: next[field] }));
  const said = germinates && changes !== null ? choices : undefined;
  // A lamp module that burns where the place is dark - lit since, or never handed the dark - is put back in line by
  // taking the spell again, so the spell that runs stays a choice that does something.
  const outOfLine =
    darkStage(picked?.stage) !== null &&
    lamps.some(lamp => lamp.type === 'light' && typeof lamp.configuration?.limit === 'number' && lamp.configuration.limit > 0);
  const sets = (picked !== null && (moved.length > 0 || hours || drying !== null || germination !== null || outOfLine)) || said !== undefined;
  // A preset whose figures already stand is still taken where the button does not name it: nothing moves, the name comes.
  const names = picked !== null && picked !== chosen && !sets;
  // Unpicked, the choices of a germination that runs are saved with the stage it is in.
  const chip = picked ?? CLIMATE_CHOICES.find(one => one.stage === 'germination') ?? null;
  const paused = ending ? runs : chip && sets ? pauses(next, chip, said) : null;
  // Ending a spell gives each lamp module it darkened its brightness back, which is all the sheet says of the lamps then.
  const lampsWords = ending ? lampsBack(t, lamps).join(' ') || null : lampsSaid(t, device, lamps, darkStage(picked?.stage), serverNow(), zone);

  const save = async () => {
    if (!chip) return;
    setAsked(true);
    const label = picked ? t('control.preset.taken', { name: climateChoiceName(t, picked) }) : t('germinationChoices.label');
    if (await (ending && running ? onEnd(running) : onSave(next, chip, said, label))) onClose();
  };

  return (
    <Sheet
      title={t('control.preset.title')}
      aside={<Help topic="climatePreset" />}
      onClose={onClose}
      actions={
        <button type="button" className={`${ui.button} ${ui.primary}`} disabled={busy || !(sets || names || ending)} onClick={() => void save()}>
          {t(busy ? 'targets.saving' : 'control.preset.take')}
        </button>
      }
    >
      <div className={ui.stack3}>
        <Choices label={t('targets.presets')}>
          {choicesFor(device).map(chip => (
            <Choice
              key={`${chip.stage}:${chip.preset ?? ''}`}
              chosen={!ending && (picked ? chip === picked : chip === chosen)}
              disabled={busy}
              onChoose={() => {
                setPicked(chip);
                setEnding(false);
                setChanges(null);
              }}
            >
              {climateChoiceName(t, chip)}
            </Choice>
          ))}
          {running ? (
            <Choice
              chosen={ending}
              disabled={busy}
              onChoose={() => {
                setPicked(null);
                setEnding(true);
              }}
            >
              {t(`control.preset.end.${running}`)}
            </Choice>
          ) : null}
        </Choices>

        {picked && !sets ? <p className={styles.note}>{t(names ? 'control.preset.sameNames' : 'control.preset.same')}</p> : null}
        {figures.length > 0 || hours ? (
          <ul className={`${ui.effects} ${styles.sets}`} aria-label={t(ending ? 'control.preset.returns' : 'control.preset.sets')}>
            {figures.map(({ field, to }) => (
              <li key={field}>
                <span>{figureName(t, field, ending ? 'cycle' : after.regime)}</span>
                <span>
                  {figureText(field, baseline[field])} → {figureText(field, to)}
                </span>
              </li>
            ))}
            {hours ? (
              <li>
                <span>{t('targets.aria.lightHours')}</span>
                <span>
                  {hoursWritten(baseline.lightHours)} → {hoursWritten(lightHours)}&nbsp;{t('targets.unit.hours')}
                </span>
              </li>
            ) : null}
          </ul>
        ) : null}
        {ending || drying || germination ? (
          <p className={styles.note} role="status">
            {t(ending ? `targets.${running}.ends` : drying ? `targets.drying.${drying}` : `targets.germination.${germination}`, {
              humidity: targetFigure(GERMINATION_HUMIDITY, 'humidity'),
            })}
            {ending && endsOn !== undefined
              ? ` ${endsOn ? t('targets.endsOn', { name: climateChoiceName(t, endsOn) }) : t('targets.endsOnNothing')}`
              : null}
          </p>
        ) : null}
        {/* Germination regulates no humidity of its own; what it does about it is the grower's to say. */}
        {germinates ? (
          <GerminationChoices
            value={choices}
            onChange={change => setChanges({ ...(changes ?? {}), ...change })}
            humidifier={humidifier}
            humidity={next.nightHumidity}
            disabled={busy}
          />
        ) : null}
        {/* Each lamp is set on its own: a preset that moves the light says whose and what the others keep, and germination and drying darken every one. */}
        {lampsWords && (ending || hours || moved.includes('lightLimit') || darkStage(picked?.stage) || (running && picked)) ? (
          <p className={styles.note}>{lampsWords}</p>
        ) : null}
        {(sets || ending) && stays.length > 0 ? (
          <p className={styles.note}>
            {stays.length === 1
              ? t('targets.growStays', stays[0])
              : t('targets.growsStay', {
                  grows: new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(stays.map(one => t('targets.growIn', one))),
                })}
          </p>
        ) : null}
        {paused ? (
          <p className={styles.warn} role="status">
            {t('targets.planTable.pauses', { name: paused })}
          </p>
        ) : null}
        {switchesOn && (sets || names) ? <p className={styles.note}>{t('climateControl.saveSwitchesOn')}</p> : null}
        {asked ? <Refused error={error} /> : null}
      </div>
    </Sheet>
  );
}
