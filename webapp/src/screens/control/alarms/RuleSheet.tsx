import { useState } from 'react';
import { Announce } from '@/ui/Announce';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { AlarmRule, Device, Me, Metric, OutputMetric, Severity } from '@fg2/shared-types/v1';
import { useCreateAlarmRule, useRemoveAlarmRule, useUpdateAlarmRule } from '@/api/alarm-rules';
import { ApiError } from '@/api/problem';
import type { Translate } from '@/i18n/i18n';
import { useLog } from '@/log/log-context';
import { Sheet } from '@/ui/Sheet';
import { EmailAlarmsOffer } from '@/screens/notifications/NotifyNotice';
import { channelsLabel, routedChannels } from '@/screens/notifications/reach';
import { WEBHOOK_METHODS } from '@/screens/notifications/settings';
import { Asking } from '@/ui/Asking';
import { Refused } from '@/ui/PageState';
import { AdvancedFold } from '@/ui/advanced/AdvancedFold';
import { Block, Choice, Choices } from '@/ui/SheetParts';
import { SwitchRow } from '@/ui/Switch';
import { rangeRefusal } from '../climate/range';
import ui from '@/ui/ui.module.css';
import {
  boundsContradict,
  createBody,
  DEFAULT_WATCH,
  draftOf,
  emptyDraft,
  type FigureField,
  figuresRefused,
  firstWatch,
  hasBound,
  metricName,
  nameOf,
  outputName,
  outputsOf,
  readingsOf,
  type RuleDraft,
  ruleTitle,
  scaleNote,
  unitOf,
  updateBody,
  watchesOffline,
  watchOf,
  wantsBound,
  withSeverity,
} from './rules';
import { isComplete, templateOf, WEBHOOK_TEMPLATES, type TemplateValues, type WebhookTemplate } from './webhook-templates';
import control from '../Control.module.css';
import styles from './Alarms.module.css';

const SEVERITIES: Severity[] = ['critical', 'warning', 'info'];

/**
 * Writing a rule, and changing one.
 *
 * The same sheet for both, filled in from the rule where there is one, because
 * a rule is the same handful of questions whichever way round: what to watch,
 * where the line is, how long past it counts, how loud, and who hears. A rule
 * the stage wrote can be changed here too, and the sheet says what that is
 * worth - the next stage writes its thresholds again.
 *
 * What the sheet refuses itself is a band with no edge or with one no reading
 * reaches, which is a rule that could never trip, a time that is none, and two
 * edges that contradict each other, which is a rule that trips at every value -
 * the last from the moment both are typed, a figure once its field is left,
 * with Speichern held until they are right. A rule saved without a name is
 * given one after what it watches. Everything else is the server's to refuse,
 * and its answer stays in the sheet under the button that asked; its refusal of
 * the same contradiction is said in the sheet's words.
 *
 * The rule the cloud keeps for every device is the one this sheet does not ask
 * its usual questions of: what it watches is the health loop rather than a
 * series, so it has neither a line to cross nor anything else it could be
 * pointed at, and the sheet says so instead of demanding a bound it would then
 * refuse to save.
 */
export function RuleSheet({ device, rule, me, onClose }: { device: Device; rule: AlarmRule | null; me: Me | undefined; onClose: () => void }) {
  const { t } = useTranslation();
  const create = useCreateAlarmRule(device.id);
  const update = useUpdateAlarmRule(device.id);
  const remove = useRemoveAlarmRule(device.id);
  const { tell } = useLog();
  const readings = readingsOf(device);
  // A rule a stage or one tap wrote carries an English name; the field opens on the name the list shows it by, so
  // "Zu warm" is not edited as "Too hot". Left as it opened, the rule keeps the name it is stored under, which is what
  // titles it in every reader's language.
  const shown = rule ? ruleTitle(t, rule) : '';
  const [draft, setDraft] = useState<RuleDraft>(() => (rule ? { ...draftOf(rule), name: shown } : emptyDraft(firstWatch(device) ?? DEFAULT_WATCH)));
  const [askingDelete, setAskingDelete] = useState(false);
  const [refusedBound, setRefusedBound] = useState(false);
  const noBound = refusedBound && !hasBound(draft);
  const contradicts = boundsContradict(draft);
  // The figure still being typed, which is not refused before its field is left.
  const [typing, setTyping] = useState<FigureField | null>(null);

  const change = (over: Partial<RuleDraft>) => setDraft(current => ({ ...current, ...over }));
  const busy = create.isPending || update.isPending || remove.isPending;
  const unit = unitOf(watchOf(draft));
  const named = nameOf(t, draft, device.type);
  const figures = figuresRefused(t, draft, rule);
  const refusalOf = (...fields: FigureField[]): FigureRefusal | null => {
    const refused = figures.find(({ field }) => fields.includes(field) && field !== typing);
    const what = draft.watch.kind === 'reading' ? metricName(t, draft.watch.metric) : outputName(t, draft.watch.output, device.type);
    const label = { upper: what, lower: what, forMinutes: t('alarms.sheet.for'), repeatMinutes: t('alarms.sheet.repeat') };

    return refused ? { field: refused.field, text: rangeRefusal(t, label[refused.field], refused.value, refused.range) ?? '' } : null;
  };
  const offBound = refusalOf('upper', 'lower');
  const offTime = refusalOf('forMinutes');
  const offRepeat = refusalOf('repeatMinutes');
  const why = contradicts ? 'rule-contradicts' : offBound ? 'rule-off-bound' : offTime ? 'rule-off-time' : offRepeat ? 'rule-off-repeat' : null;
  const typed = (field: FigureField, over: Partial<RuleDraft>) => {
    setTyping(field);
    change(over);
  };
  const left = () => setTyping(null);
  const offline = watchesOffline(draft.watch);
  const deliveryNote = draft.tellBy === 'routing' ? routingNote(t, draft, me) : null;
  // A rule the account's grid sends nowhere it can be reached gets the fix
  // beside the sentence that says so: for a critical one the same tap the
  // notice on Start offers, which leaves this sheet and its draft where they
  // are; for a warning, the way to the settings that route it.
  const reachedBy = me && draft.tellBy === 'routing' && draft.severity !== 'info' ? routedChannels(me, draft.severity) : null;
  const unreached = reachedBy !== null && !reachedBy.some(routed => routed.configured);

  // A reading or an output the device does not report is still drawn where the
  // rule already watches it - a CO2 rule on a controller with no sensor, a
  // fridge rule on hardware that was swapped - so the sheet says what the rule
  // is rather than pretending it is something else.
  const current = draft.watch.kind === 'reading' ? draft.watch.metric : null;
  const offered: Metric[] = current && !readings.includes(current) ? [...readings, current] : readings;
  const watchedOutput = draft.watch.kind === 'reading' ? null : draft.watch.output;
  const outputs = outputsOf(device);
  const outputChips: OutputMetric[] = watchedOutput && !outputs.includes(watchedOutput) ? [...outputs, watchedOutput] : outputs;

  const save = () => {
    // Pressed while a refused figure is still being typed: it is said now, and nothing is sent.
    setTyping(null);
    if (contradicts || figures.length > 0) return;
    if (!hasBound(draft)) {
      setRefusedBound(true);
      return;
    }
    setRefusedBound(false);
    const kept = rule && draft.name.trim() === shown ? { ...draft, name: rule.name } : draft;
    const wanted = kept.name.trim() ? kept : { ...kept, name: named };
    const told = (what: string) => (saved: AlarmRule) => {
      onClose();
      tell({ label: t(`alarms.told.${what}`, { name: ruleTitle(t, saved) }), undo: null });
    };
    if (rule) update.mutate({ ruleId: rule.id, body: updateBody(wanted) }, { onSuccess: told('saved') });
    else create.mutate(createBody(wanted), { onSuccess: told('made') });
  };

  const repeat: RepeatProps = {
    minutes: draft.repeatMinutes,
    refused: offRepeat,
    onChange: repeatMinutes => typed('repeatMinutes', { repeatMinutes }),
    onLeave: left,
  };

  const writeError = create.error ?? update.error;
  const actions = (
    <>
      {refusedContradiction(writeError) ? (
        <p className={ui.problem} role="alert">
          {t('alarms.sheet.contradicts')}
        </p>
      ) : (
        <Refused error={writeError ?? remove.error} />
      )}

      {/* While the rule's deletion is asked, the question is the sheet's one answer. */}
      {askingDelete ? null : (
        <button
          type="button"
          className={`${ui.button} ${ui.primary} ${styles.submit}`}
          disabled={busy || why !== null}
          aria-describedby={why ?? undefined}
          onClick={save}
        >
          {busy ? t('grow.lifecycle.saving') : t('alarms.sheet.save')}
        </button>
      )}

      {rule && rule.origin !== 'always' ? (
        askingDelete ? (
          <Asking
            note={t('alarms.sheet.deleteAsk')}
            yes={t('alarms.sheet.deleteYes')}
            danger
            busy={busy}
            onYes={() => remove.mutate(rule.id, { onSuccess: onClose })}
            onCancel={() => setAskingDelete(false)}
          />
        ) : (
          <button type="button" className={`${ui.button} ${ui.danger}`} disabled={busy} onClick={() => setAskingDelete(true)}>
            {t('alarms.sheet.delete')}
          </button>
        )
      ) : null}
    </>
  );

  return (
    <Sheet title={t(rule ? 'alarms.sheet.title' : 'alarms.sheet.newTitle')} actions={actions} onClose={onClose}>
      <div className={ui.sheetBody}>
        {/* The cloud's own offline rule is titled from the kind of hardware it
            watches, in the language the page is being read in, and never from
            the name it carries: a name typed here would reach only the push the
            server titles with it, which every screen then contradicts. The field
            goes, the way the watch and the bounds already do for this rule. */}
        {rule?.origin === 'always' ? null : (
          <Block label={t('alarms.sheet.name')} help={rule?.origin === 'preset' ? 'presetRules' : undefined}>
            <input
              className={ui.input}
              value={draft.name}
              placeholder={ruleTitle(t, { name: named })}
              aria-label={t('alarms.sheet.name')}
              autoComplete="off"
              onChange={event => change({ name: event.target.value })}
            />
          </Block>
        )}

        <Block label={t('alarms.sheet.watch')}>
          {offline ? (
            <p className={ui.note}>{t('alarms.sheet.offlineWatch')}</p>
          ) : (
            <>
              <Choices label={t('alarms.sheet.watch')}>
                {offered.map(metric => (
                  <Choice
                    key={metric}
                    chosen={draft.watch.kind === 'reading' && draft.watch.metric === metric}
                    onChoose={() => change({ watch: { kind: 'reading', metric } })}
                  >
                    {metricName(t, metric)}
                  </Choice>
                ))}
                {outputChips.map(output => (
                  <Choice
                    key={output}
                    chosen={draft.watch.kind !== 'reading' && draft.watch.output === output}
                    onChoose={() => change({ watch: { kind: draft.watch.kind === 'reading' ? 'output_level' : draft.watch.kind, output } })}
                  >
                    {outputName(t, output, device.type)}
                  </Choice>
                ))}
              </Choices>

              {draft.watch.kind !== 'reading' ? <OutputHow watch={draft.watch} onChange={watch => change({ watch })} /> : null}
            </>
          )}
        </Block>

        {wantsBound(draft) ? (
          <Block label={t('alarms.sheet.bounds')}>
            <div className={ui.halves}>
              <BoundField
                label={t('alarms.sheet.above')}
                unit={unit}
                value={draft.upper}
                refusedBy={noBound ? 'rule-no-bound' : contradicts ? 'rule-contradicts' : offBound?.field === 'upper' ? 'rule-off-bound' : null}
                onChange={upper => typed('upper', { upper })}
                onLeave={left}
              />
              <BoundField
                label={t('alarms.sheet.below')}
                unit={unit}
                value={draft.lower}
                refusedBy={noBound ? 'rule-no-bound' : contradicts ? 'rule-contradicts' : offBound?.field === 'lower' ? 'rule-off-bound' : null}
                onChange={lower => typed('lower', { lower })}
                onLeave={left}
              />
            </div>
            {/* What the figure above means, for the outputs whose series has no
                unit to say it. A percentage says it with the sign on the field
                itself, and is the one that needs no sentence. */}
            {draft.watch.kind === 'output_level' && scaleNote(draft.watch.output) ? (
              <p className={ui.note}>{t(scaleNote(draft.watch.output)!)}</p>
            ) : null}
            {noBound ? (
              <p className={ui.problem} role="alert" id="rule-no-bound">
                {t('alarms.sheet.noBound')}
              </p>
            ) : null}
            {contradicts ? (
              <p className={ui.problem} role="alert" id="rule-contradicts">
                {t('alarms.sheet.contradicts')}
              </p>
            ) : (
              <Refusal id="rule-off-bound" of={offBound} />
            )}
          </Block>
        ) : null}

        <Block label={t('alarms.sheet.for')} help="alarmFor">
          <Minutes
            label={t('alarms.sheet.for')}
            value={draft.forMinutes}
            refusedBy={offTime ? 'rule-off-time' : null}
            onChange={forMinutes => typed('forMinutes', { forMinutes })}
            onLeave={left}
          />
          <Refusal id="rule-off-time" of={offTime} />
        </Block>

        <Block label={t('alarms.sheet.severity')} help="severity">
          <Choices label={t('alarms.sheet.severity')}>
            {SEVERITIES.map(severity => (
              <Choice key={severity} chosen={draft.severity === severity} onChoose={() => setDraft(current => withSeverity(current, severity))}>
                {t(`alarms.severity.${severity}`)}
              </Choice>
            ))}
          </Choices>
        </Block>

        <Block label={t('alarms.sheet.tellBy')} help="tellBy">
          <Choices label={t('alarms.sheet.tellBy')}>
            {(['routing', 'email', 'webhook'] as const).map(tellBy => (
              <Choice key={tellBy} chosen={draft.tellBy === tellBy} onChoose={() => change({ tellBy })}>
                {t(`alarms.sheet.by.${tellBy}`)}
              </Choice>
            ))}
          </Choices>

          {deliveryNote ? <p className={ui.note}>{deliveryNote}</p> : null}
          {unreached && me ? (
            draft.severity === 'critical' ? (
              <EmailAlarmsOffer me={me} others={false} />
            ) : (
              <Link to="/me/notifications" className={ui.headLink}>
                {t('alarms.sheet.setUp')} ›
              </Link>
            )
          ) : null}

          {draft.tellBy === 'email' ? (
            <input
              className={ui.input}
              type="email"
              value={draft.email}
              aria-label={t('alarms.sheet.address')}
              placeholder={t('alarms.sheet.address')}
              autoComplete="off"
              onChange={event => change({ email: event.target.value })}
            />
          ) : null}

          {draft.tellBy === 'webhook' ? <WebhookFields draft={draft} onChange={change} /> : null}
        </Block>

        {draft.severity === 'critical' ? <Repeat {...repeat} /> : null}

        <RuleAdvanced draft={draft} onChange={change} repeat={repeat} />
      </div>
    </Sheet>
  );
}

/** Why a figure is not saved, and which field holds it. */
interface FigureRefusal {
  field: FigureField;
  text: string;
}

/** The line under a field whose figure is refused, which the field and Speichern are described by. */
function Refusal({ id, of }: { id: string; of: FigureRefusal | null }) {
  return of ? (
    <p className={ui.problem} role="alert" id={id}>
      {of.text}
    </p>
  ) : null;
}

interface RepeatProps {
  minutes: number;
  refused: FigureRefusal | null;
  onChange: (minutes: number) => void;
  onLeave: () => void;
}

/** How often the rule says itself again while it lasts. */
function Repeat({ minutes, refused, onChange, onLeave }: RepeatProps) {
  const { t } = useTranslation();

  return (
    <Block label={t('alarms.sheet.repeat')} help="alarmRepeat">
      <Minutes
        label={t('alarms.sheet.repeatEvery')}
        value={minutes}
        refusedBy={refused ? 'rule-off-repeat' : null}
        onChange={onChange}
        onLeave={onLeave}
      />
      <Refusal id="rule-off-repeat" of={refused} />
    </Block>
  );
}

/**
 * What few rules need, folded at the foot of the sheet: a template that fills
 * in a webhook for a known service, and the repeat of a rule that is not
 * critical - which a critical rule asks in the open, and which a webhook
 * switching something at home wants at any level, in case one call was lost.
 * A quieter rule that already repeats opens the section, so its interval is
 * never hidden behind a fold.
 */
function RuleAdvanced({ draft, onChange, repeat }: { draft: RuleDraft; onChange: (over: Partial<RuleDraft>) => void; repeat: RepeatProps }) {
  const webhook = draft.tellBy === 'webhook';
  const quiet = draft.severity !== 'critical';
  if (!webhook && !quiet) return null;

  return (
    <AdvancedFold open={quiet && draft.repeatMinutes > 0}>
      <div className={ui.sheetBody}>
        {webhook ? <TemplateFields draft={draft} onChange={onChange} /> : null}
        {quiet ? <Repeat {...repeat} /> : null}
      </div>
    </AdvancedFold>
  );
}

/**
 * A webhook for Home Assistant, Discord, Telegram or ntfy, from the few
 * answers each of them asks for. It fills in the webhook fields above and
 * saves nothing itself; a rule that matches a template opens it with its
 * answers read back out of the URL and the message.
 */
function TemplateFields({ draft, onChange }: { draft: RuleDraft; onChange: (over: Partial<RuleDraft>) => void }) {
  const { t } = useTranslation();
  const matched = templateOf(draft);
  const [chosen, setChosen] = useState<WebhookTemplate | null>(matched);
  const [values, setValues] = useState<TemplateValues>(() => (matched?.read(draft) ?? {}) as TemplateValues);
  const [filled, setFilled] = useState(false);

  const choose = (template: WebhookTemplate) => {
    setChosen(template);
    setFilled(false);
    setValues(
      Object.fromEntries(
        template.fields.map(field => [field.key, template === matched ? (matched.read(draft)?.[field.key] ?? '') : (field.initial ?? '')]),
      ),
    );
  };

  return (
    <Block label={t('alarms.sheet.template')} help="webhookTemplate">
      <Choices label={t('alarms.sheet.template')}>
        {WEBHOOK_TEMPLATES.map(template => (
          <Choice key={template.id} chosen={chosen?.id === template.id} onChoose={() => choose(template)}>
            {t(`webhookTargets.${template.id}.name`)}
          </Choice>
        ))}
      </Choices>
      {chosen ? (
        <div className={control.fields}>
          <p className={ui.note}>{t(`webhookTargets.${chosen.id}.hint`)}</p>
          {chosen.fields.map(field => (
            <label key={field.key} className={ui.stack1}>
              <span className="label">{t(field.label)}</span>
              <input
                className={ui.input}
                type={field.secret ? 'password' : 'text'}
                value={values[field.key] ?? ''}
                placeholder={field.placeholder}
                autoComplete="off"
                spellCheck={false}
                onChange={event => {
                  setFilled(false);
                  setValues(current => ({ ...current, [field.key]: event.target.value }));
                }}
              />
            </label>
          ))}
          <button
            type="button"
            className={ui.button}
            disabled={!isComplete(chosen, values)}
            onClick={() => {
              onChange(chosen.fill(values, t));
              setFilled(true);
            }}
          >
            {t('alarms.sheet.templateFill')}
          </button>
          {filled ? (
            <p className={ui.note}>
              {t(draft.tunnel ? 'alarms.sheet.templateFilledTunnel' : 'alarms.sheet.templateFilled')}
              <Announce text={t(draft.tunnel ? 'alarms.sheet.templateFilledTunnel' : 'alarms.sheet.templateFilled')} />
            </p>
          ) : null}
        </div>
      ) : null}
    </Block>
  );
}

/**
 * Where a rule delivered by the account's settings would actually go. Nothing
 * is claimed before the account has answered - in the demo it never does - and
 * a channel the account has not set up is named as the dead end it is rather
 * than counted as a way of hearing about this.
 */
const routingNote = (t: Translate, draft: RuleDraft, me: Me | undefined): string | null => {
  if (draft.severity === 'info') return t('alarms.sheet.infoNote');
  if (!me) return null;
  const channels = routedChannels(me, draft.severity);

  return channels.length > 0
    ? t('alarms.sheet.routingNote', { channels: channelsLabel(t, channels) })
    : t('alarms.sheet.routingNone', { severity: t(`alarms.severity.${draft.severity}`) });
};

/** Whether an output is watched for how hard it runs or for running at all. */
function OutputHow({
  watch,
  onChange,
}: {
  watch: { kind: 'output_level' | 'output_running'; output: OutputMetric };
  onChange: (watch: { kind: 'output_level' | 'output_running'; output: OutputMetric }) => void;
}) {
  const { t } = useTranslation();

  return (
    <Choices label={t('alarms.sheet.how')}>
      <Choice chosen={watch.kind === 'output_level'} onChoose={() => onChange({ kind: 'output_level', output: watch.output })}>
        {t('alarms.sheet.level')}
      </Choice>
      <Choice chosen={watch.kind === 'output_running'} onChoose={() => onChange({ kind: 'output_running', output: watch.output })}>
        {t('alarms.sheet.running')}
      </Choice>
    </Choices>
  );
}

/** One edge of the band. Empty is no edge on that side, which is not zero. */
function BoundField({
  label,
  unit,
  value,
  refusedBy,
  onChange,
  onLeave,
}: {
  label: string;
  unit: string;
  value: string;
  /** The id of the line under the two that refuses them: no edge at all, two that contradict each other, or one no reading reaches. */
  refusedBy: string | null;
  onChange: (value: string) => void;
  onLeave: () => void;
}) {
  return (
    <label className={control.figure}>
      <span className={control.figureLabel}>{label}</span>
      <input
        className={control.figureInput}
        type="number"
        inputMode="decimal"
        step="any"
        placeholder="—"
        aria-label={unit ? `${label} ${unit}` : label}
        aria-invalid={refusedBy ? true : undefined}
        aria-describedby={refusedBy ?? undefined}
        value={value}
        onChange={event => onChange(event.target.value)}
        onBlur={onLeave}
      />
      {unit ? <span className={control.figureUnit}>{unit}</span> : null}
    </label>
  );
}

/**
 * A length in minutes. Not whole ones only: a rule the firmware asked for may hold ninety seconds, and saving it must
 * not round that away. An emptied field is no number (NaN) rather than a nought, which would fire at once.
 */
function Minutes({
  label,
  value,
  refusedBy,
  onChange,
  onLeave,
}: {
  label: string;
  value: number;
  /** The id of the line that refuses it. */
  refusedBy: string | null;
  onChange: (value: number) => void;
  onLeave: () => void;
}) {
  const { t } = useTranslation();

  return (
    <div className={ui.row2}>
      <input
        className={`${ui.input} ${control.number}`}
        type="number"
        inputMode="decimal"
        min={0}
        step="any"
        value={Number.isNaN(value) ? '' : value}
        aria-label={`${label} ${t('spoken.minutes')}`}
        aria-invalid={refusedBy ? true : undefined}
        aria-describedby={refusedBy ?? undefined}
        onChange={event => onChange(event.target.value.trim() === '' ? NaN : Number(event.target.value))}
        onBlur={onLeave}
      />
      <span className={control.figureUnit}>{t('alarms.sheet.minutes')}</span>
    </div>
  );
}

/** Where a webhook goes and how it is called: the URL, the method, the headers, the two bodies and the two switches. */
function WebhookFields({ draft, onChange }: { draft: RuleDraft; onChange: (over: Partial<RuleDraft>) => void }) {
  const { t } = useTranslation();

  return (
    <div className={control.fields}>
      <input
        className={ui.input}
        type="url"
        value={draft.url}
        aria-label={t('alarms.sheet.url')}
        placeholder={t('alarms.sheet.url')}
        autoComplete="off"
        onChange={event => onChange({ url: event.target.value })}
      />
      <Choices label={t('alarms.sheet.method')}>
        {WEBHOOK_METHODS.map(method => (
          <Choice key={method} chosen={draft.method === method} onChoose={() => onChange({ method })}>
            {method}
          </Choice>
        ))}
      </Choices>
      <label className="label" htmlFor="rule-headers">
        {t('alarms.sheet.headers')}
      </label>
      <textarea
        id="rule-headers"
        className={`${ui.input} ${styles.textarea}`}
        rows={3}
        value={draft.headers}
        placeholder={t('alarms.sheet.headersHint')}
        onChange={event => onChange({ headers: event.target.value })}
      />
      <label className="label" htmlFor="rule-triggered">
        {t('alarms.sheet.triggeredPayload')}
      </label>
      <textarea
        id="rule-triggered"
        className={`${ui.input} ${styles.textarea}`}
        rows={3}
        value={draft.triggeredPayload}
        placeholder={t('alarms.sheet.payloadHint')}
        onChange={event => onChange({ triggeredPayload: event.target.value })}
      />
      <label className="label" htmlFor="rule-resolved">
        {t('alarms.sheet.resolvedPayload')}
      </label>
      <textarea
        id="rule-resolved"
        className={`${ui.input} ${styles.textarea}`}
        rows={3}
        value={draft.resolvedPayload}
        placeholder={t('alarms.sheet.payloadHint')}
        onChange={event => onChange({ resolvedPayload: event.target.value })}
      />
      <SwitchRow label={t('alarms.sheet.reportErrors')} on={draft.reportErrors} onChange={reportErrors => onChange({ reportErrors })} />
      <SwitchRow label={t('alarms.sheet.tunnel')} note={t('alarms.sheet.tunnelNote')} on={draft.tunnel} onChange={tunnel => onChange({ tunnel })} />
    </div>
  );
}

/**
 * Whether the server refused the rule for edges that contradict each other: the sheet refuses them first, so this
 * is what an older page leaves, and it is said in the sheet's own words.
 */
const refusedContradiction = (error: unknown): boolean =>
  error instanceof ApiError &&
  error.status === 422 &&
  [error.problem.code, ...error.problem.errors.map(one => one.code)].some(code => /contradict|inverted|crossed/.test(code ?? ''));
