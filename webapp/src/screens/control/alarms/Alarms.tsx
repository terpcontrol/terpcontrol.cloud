import { CloudOff, Droplets, DropletOff, Refrigerator, ThermometerSnowflake, ThermometerSun, type LucideIcon } from 'lucide-react';
import { useAccountMe } from '@/api/account';
import type { DateTime } from 'luxon';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { controlPath } from '@/app/places';
import type { AlarmRule, AppliedClimate, Device, GerminationChoices, Me } from '@fg2/shared-types/v1';
import { restsInGermination, restsWhileOff, watchNow } from '@fg2/shared-types/v1-schemas/climate-presets.js';
import { workModesOf } from '@fg2/shared-types/v1-schemas/configuration-fields.js';
import { rulesClimate, useAlarmRulesOf, useCreateAlarmRule, useDeviceAlarmRules, useRemoveAlarmRule, useUpdateAlarmRule } from '@/api/alarm-rules';
import { useSpaceOverview } from '@/api/spaces';
import type { Translate } from '@/i18n/i18n';
import { useLog } from '@/log/log-context';
import { targetWithUnit } from '@/ui/units';
import { severityReaches } from '@/screens/notifications/reach';
import { durationLabel } from '@/ui/age';
import { factsOf } from '@/ui/fact-text';
import { Facts } from '@/ui/Facts';
import { Help } from '@/ui/Help';
import { climateChoiceName } from '@/ui/presets';
import { statesTargets } from '@/ui/climate-hardware';
import { LoadFailed, NothingHere, RefreshFailed, Refused, Waiting } from '@/ui/PageState';
import { Switch } from '@/ui/Switch';
import ui from '@/ui/ui.module.css';
import { useNow } from '@/ui/useNow';
import { ByDevice } from '../ByDevice';
import { alarmsLine } from '../rows';
import { RuleSheet } from './RuleSheet';
import { useSilence } from './use-silence';
import { ruleFor, templateBody, templateName, templatesFor, type AlarmTemplate, type TemplateKey } from './templates';
import { boundLabel, groupRules, missingSensor, ruleTitle, watchable, watchLabel, willTell } from './rules';
import { MaintenanceControl } from '@/screens/devices/Maintenance';
import { NotifyNotice } from '@/screens/notifications/NotifyNotice';
import styles from './Alarms.module.css';

/**
 * The alarm rules of a place, under Steuerung › Alarme.
 *
 * A rule belongs to the device that measures what it watches, so each device
 * has its list (`ByDevice`), and the device holding a rule a link names is
 * unfolded for it. Within a list the rules stand by where they came from: the
 * stage's are rewritten at the next stage, the cloud's own are there for every
 * device, the firmware's were asked for by the hardware, and the last group is
 * what was written here. A device is listed when it holds a rule or one could
 * be written for it.
 *
 * Nothing is decided on this side: whether a rule stands triggered or silenced
 * are the server's answers. What the page adds is what the account's routing
 * would do with the rule, once the account has answered; the demo has none.
 */
export function Alarms({ spaceId, devices, mayManage }: { spaceId: string; devices: Device[]; mayManage: boolean }) {
  const { t } = useTranslation();
  const now = useNow();
  const overview = useSpaceOverview(spaceId);
  const me = useAccountMe();
  const [params] = useSearchParams();

  // The same reads the lists below make, asked once here so that a device
  // nobody could write a rule for is still listed while it holds one.
  const held = useAlarmRulesOf(devices.map(device => device.id));
  const holding = new Set([...held.rules.values()].map(rule => rule.deviceId));
  const watched = devices.filter(device => watchable(device) || holding.has(device.id));
  // Where a stage's rule resting in germination can end: under Steuerung, where the place's controller or fridge
  // module germinates; a fan alone rests by the climate the grow's phase put it on, which no Steuerung offers.
  const sprouting = overview.data?.grows.find(one => one.stage === 'germination') ?? overview.data?.grows[0] ?? null;
  const restEnds: RestEnds | null = devices.some(device => workModesOf(device.type).length > 0)
    ? { to: controlPath(spaceId), words: 'alarms.meta.restsInGerminationChange' }
    : sprouting
      ? { to: `/grows/${sprouting.growId}?phase=1`, words: 'alarms.meta.restsInGerminationPhase' }
      : null;
  // An account no alarm reaches at all is told so once, over the list, with
  // the one-tap fix - rather than "erreicht dich nicht" under every card.
  const reachesNoOne = me.data !== undefined && !(['critical', 'warning'] as const).some(severity => severityReaches(me.data!, severity));

  return (
    <div className={ui.stack4}>
      {reachesNoOne && watched.length > 0 ? <NotifyNotice /> : null}

      {watched.length === 0 && held.isPending ? (
        <Waiting lines={3} />
      ) : watched.length === 0 ? (
        <NothingHere to="/claim" where={t('space.control.noControllerAdd')}>
          {t('alarms.noController')}
        </NothingHere>
      ) : (
        <ByDevice
          devices={watched}
          unfolded={held.rules.get(params.get('rule') ?? '')?.deviceId ?? null}
          line={device =>
            held.isPending
              ? null
              : alarmsLine(
                  t,
                  [...held.rules.values()].filter(rule => rule.deviceId === device.id),
                  [held.counts.get(device.id)].filter(one => one !== undefined),
                  held.off,
                )
          }
        >
          {device => (
            <DeviceRules
              device={device}
              // Under a device's own heading where several are listed, under the page's where one is.
              level={watched.length > 1 ? 3 : 2}
              me={me.data}
              toldAbove={reachesNoOne}
              mayManage={mayManage}
              highlighted={params.get('rule')}
              restEnds={restEnds}
              // The climate the place runs is the one its controller or fridge module holds; a lamp, a plug or a fan
              // beside it is watched by that one's bands.
              runs={climateHeld(device, devices)}
              now={now}
            />
          )}
        </ByDevice>
      )}

      {/* A silence stops the announcement and maintenance stops the engine: which is which is one tap away, not a paragraph. */}
      {watched.length > 0 ? (
        <p className={styles.quietLine}>
          {t('alarms.quietLine')}
          <Help topic="alarmQuiet" />
        </p>
      ) : null}
    </div>
  );
}

interface DeviceRulesProps {
  device: Device;
  /** The rank of a group's heading. */
  level: 2 | 3;
  /** The account, once it has answered; until then nothing is said about where a routed rule goes. */
  me: Me | undefined;
  /** Whether the page already says, over the list, that no alarm reaches anybody. */
  toldAbove: boolean;
  mayManage: boolean;
  /** The rule an alert linked to, which is scrolled to and marked. */
  highlighted: string | null;
  restEnds: RestEnds | null;
  /** The climate preset the device holding the place's climate is named by; undefined where no device there holds one or none is told. */
  runs: AppliedClimate | null | undefined;
  now: DateTime;
}

/** The named climate of the device that holds the place's targets - this one, else the first beside it that does. */
const climateHeld = (device: Device, devices: readonly Device[]): AppliedClimate | null | undefined => {
  const holds = (one: Device) => one.configuration !== null && statesTargets(one.configuration);
  const holder = holds(device) ? device : devices.find(holds);
  // An AIR fan holds targets and has no `control`, so what climate it was put on is not told.
  return holder?.control ? holder.control.preset : undefined;
};

/** Where a stage's rule resting in germination can end, and what the way there says. */
interface RestEnds {
  to: string;
  words: string;
}

/** One device's rules, in their groups, with the row that writes a new one under them. */
function DeviceRules({ device, level, me, toldAbove, mayManage, highlighted, restEnds, runs, now }: DeviceRulesProps) {
  const { t } = useTranslation();
  const Heading = level === 2 ? 'h2' : 'h3';
  const { tell } = useLog();
  const rules = useDeviceAlarmRules(device.id);
  const update = useUpdateAlarmRule(device.id);
  const [open, setOpen] = useState<AlarmRule | 'new' | null>(null);
  // The switch answers with what it did, and takes it back: a rule switched off by a slip of the thumb watches nothing.
  const toggle = (rule: AlarmRule, enabled: boolean) =>
    update.mutate(
      { ruleId: rule.id, body: { enabled } },
      {
        onSuccess: () =>
          tell({
            label: t(enabled ? 'alarms.told.on' : 'alarms.told.off', { name: ruleTitle(t, rule) }),
            undo: () => update.mutateAsync({ ruleId: rule.id, body: { enabled: !enabled } }),
            undone: t(enabled ? 'alarms.told.off' : 'alarms.told.on', { name: ruleTitle(t, rule) }),
            from: `rule-${rule.id}`,
          }),
      },
    );
  // The rule a template has just written, marked like a linked one so the eye
  // finds where the tap went: the template leaves its place, the rule takes one.
  const [made, setMade] = useState<string | null>(null);

  // An alert's "Edit rule" lands here with the rule named, and is taken at its
  // word: the rule opens, once, for whoever may change it.
  const openedFor = useRef<string | null>(null);
  useEffect(() => {
    const linked = rules.data?.items.find(rule => rule.id === highlighted);
    if (!mayManage || !linked || openedFor.current === linked.id) return;
    openedFor.current = linked.id;
    setOpen(linked);
  }, [highlighted, mayManage, rules.data]);

  if (rules.isPending) return <Waiting lines={3} />;
  if (!rules.data) return <LoadFailed read={rules} />;

  // The stage's rules are headed by the climate their bands were written for, never a stage only recorded since -
  // beside a second grow, say -, and say whether they still follow the climate the place runs: where its targets were
  // changed since, or it was put on another one, the bands are that climate's no longer.
  const written = rulesClimate(rules.data.items);
  const climate = written ? climateChoiceName(t, written) : null;
  const aside =
    !written || runs === undefined
      ? null
      : runs === null
        ? t('alarms.group.changedSince')
        : runs.stage === written.stage && runs.preset === written.preset
          ? t('alarms.group.presetAside')
          : t('alarms.group.climateSince', { name: climateChoiceName(t, runs) });
  const groups = groupRules(rules.data.items);

  return (
    <div className={styles.device}>
      <RefreshFailed failedAt={rules.isError ? rules.dataUpdatedAt : null} now={now} />

      {/* Over the rules rather than under them: while this stands, every switch
          and every triggered dot below it is drawn over an engine that is
          refusing to turn this device's rules at all. */}
      <MaintenanceControl devices={[device]} now={now} standing mayEnd={mayManage} />

      {groups.map(group => (
        <div key={group.origin} className={ui.stack2}>
          {/* Each group is a heading of its own, so a screen reader can go from one to the next; its (i) stands beside it. */}
          <header className={styles.groupHead}>
            <span className={styles.groupName}>
              <Heading className={`label ${styles.groupTitle}`}>
                {group.origin === 'preset'
                  ? climate
                    ? t('alarms.group.climateOf', { name: climate })
                    : t('alarms.group.climateNone')
                  : t(`alarms.group.${group.origin}`)}
              </Heading>
              {group.origin === 'preset' ? <Help topic="presetRules" /> : group.origin === 'always' ? <Help topic="offlineRule" /> : null}
            </span>
            {group.origin === 'preset' && aside ? <span className={styles.groupAside}>{aside}</span> : null}
          </header>
          <ul className={ui.group}>
            {group.rules.map(rule => (
              <RuleCard
                key={rule.id}
                rule={rule}
                device={device}
                me={me}
                toldAbove={toldAbove}
                mayManage={mayManage}
                highlighted={rule.id === highlighted || rule.id === made}
                made={rule.id === made}
                busy={update.isPending}
                now={now}
                // Among all the device's rules, whatever group each stands in.
                germination={rules.data.germination}
                regulationOff={rules.data.regulationOff ?? false}
                restEnds={restEnds}
                twin={rules.data.items.some(other => other.id !== rule.id && ruleTitle(t, other) === ruleTitle(t, rule))}
                onOpen={() => setOpen(rule)}
                onToggle={enabled => toggle(rule, enabled)}
              />
            ))}
          </ul>
        </div>
      ))}

      <Refused error={update.error} />

      {mayManage ? <Templates device={device} rules={rules.data.items} onMade={setMade} /> : null}

      {mayManage && watchable(device) ? (
        <button type="button" className={ui.button} onClick={() => setOpen('new')}>
          {t('alarms.add')}
        </button>
      ) : null}

      {open ? <RuleSheet device={device} rule={open === 'new' ? null : open} me={me} onClose={() => setOpen(null)} /> : null}
    </div>
  );
}

const TEMPLATE_ICON: Record<TemplateKey, LucideIcon> = {
  warm: ThermometerSun,
  cold: ThermometerSnowflake,
  humid: Droplets,
  dry: DropletOff,
  co2Empty: CloudOff,
  running: Refrigerator,
};

/**
 * Too warm, too cold, too humid, too dry - and where the hardware has the
 * part, an empty CO2 cylinder and a compressor that does not stop: each one
 * tap from a rule. A template whose rule the device already has is not
 * offered again, and once all are there the offer goes.
 */
function Templates({ device, rules, onMade }: { device: Device; rules: AlarmRule[]; onMade: (ruleId: string) => void }) {
  const { t } = useTranslation();
  const { tell } = useLog();
  const create = useCreateAlarmRule(device.id);
  const remove = useRemoveAlarmRule(device.id);
  const [making, setMaking] = useState<TemplateKey | null>(null);
  const offered = templatesFor(device).filter(template => ruleFor(rules, template) === null);

  if (offered.length === 0) return null;

  const make = (template: AlarmTemplate) => {
    setMaking(template.key);
    create.mutate(templateBody(template), {
      onSuccess: rule => {
        onMade(rule.id);
        tell({
          label: t('alarms.told.made', { name: ruleTitle(t, rule) }),
          undo: () => remove.mutateAsync(rule.id),
          undone: t('log.noMore', { what: ruleTitle(t, rule) }),
        });
      },
      onSettled: () => setMaking(null),
    });
  };

  return (
    <div className={ui.stack2}>
      <span className="label">
        {t('alarms.template.label')}
        <Help topic="alarmTemplates" />
      </span>
      <ul className={styles.templateList}>
        {offered.map(template => {
          const Icon = TEMPLATE_ICON[template.key];
          const { watch } = template;
          const length = durationLabel(template.forMinutes * 60);
          const line =
            watch.kind === 'reading'
              ? t(`alarms.template.${watch.edge}`, {
                  value: targetWithUnit(watch.value, watch.metric),
                  length,
                })
              : t('alarms.template.runs', { length });
          const name = templateName(t, template);

          return (
            <li key={template.key}>
              <button
                type="button"
                className={`${ui.card} ${styles.template}`}
                disabled={create.isPending}
                aria-label={t('alarms.template.make', { name, line })}
                onClick={() => make(template)}
              >
                <Icon size={18} strokeWidth={1.75} aria-hidden className={styles.templateIcon} />
                <span className={styles.templateText}>
                  <span className={styles.templateName}>{name}</span>
                  <span className={styles.templateLine}>
                    {making === template.key ? t('alarms.template.making') : <Facts facts={factsOf(line)} />}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <Refused error={create.error} />
    </div>
  );
}

interface RuleCardProps {
  rule: AlarmRule;
  device: Device;
  /** What was chosen where the device's place germinates (the server's `germination`); absent from an older server. */
  germination?: GerminationChoices | null;
  /** Whether regulation is off where the device stands, which rests nearly every rule. */
  regulationOff: boolean;
  restEnds: RestEnds | null;
  me: Me | undefined;
  /** Whether the page already says, over the list, that no alarm reaches anybody. */
  toldAbove: boolean;
  mayManage: boolean;
  highlighted: boolean;
  /** Just written by a template, which took the focus with it: the rule's card holds it, and the toast's undo is next. */
  made: boolean;
  busy: boolean;
  now: DateTime;
  /** Whether another rule of the list carries the same name. */
  twin: boolean;
  onOpen: () => void;
  onToggle: (enabled: boolean) => void;
}

/**
 * One rule: what it watches and the line it trips at, where it came from, and
 * how long, how loud and to whom. The switch is the one thing changed in
 * place; a tap on the card opens the sheet for the rest. A rule that has
 * raised offers an hour of silence, a silenced one to be loud again
 * (`useSilence`).
 *
 * The switch is drawn but not offered where the device does not report what
 * the rule watches - a CO2 rule the stage wrote for a controller with no
 * sensor - and the reason stands under it.
 */
function RuleCard({
  rule,
  device,
  germination,
  regulationOff,
  restEnds,
  me,
  toldAbove,
  mayManage,
  highlighted,
  made,
  busy,
  now,
  twin,
  onOpen,
  onToggle,
}: RuleCardProps) {
  const { t } = useTranslation();
  const card = useRef<HTMLLIElement>(null);
  const opens = useRef<HTMLButtonElement>(null);
  const silence = useSilence(rule, device.id, now);

  useEffect(() => {
    if (highlighted) card.current?.scrollIntoView?.({ block: 'center' });
  }, [highlighted]);
  // The template that wrote it is gone with the tap, and the focus with it: it would fall to the next template, which
  // writes again on Enter. The rule's own card takes it, which only opens.
  useEffect(() => {
    if (made) opens.current?.focus();
  }, [made]);

  const missing = missingSensor(rule.watch, device);
  const told = willTell(t, rule.severity, rule, me, now);
  // The stage's "too humid" rests while the place germinates - a lamp module's too -, unless the grower asked to be
  // warned there, and warns at germination's own line where they did - which is the line the card shows while it lasts.
  const workmode = regulationOff ? 'off' : germination === undefined ? device.configuration?.workmode : germination ? 'breed' : null;
  const resting = rule.enabled && restsInGermination(rule, workmode, germination ?? device.control?.germinationChoices);
  const off = rule.enabled && restsWhileOff(rule, workmode);
  const watch = watchNow(rule, workmode);
  const restLink = resting && mayManage ? restEnds : null;
  // Off, a rule on CO2 with both limits goes on with the upper one alone.
  const lowerRests = rule.enabled && regulationOff && watch !== rule.watch;
  const ownLine = !resting && !regulationOff && boundLabel(t, watch) !== boundLabel(t, rule.watch) ? boundLabel(t, rule.watch) : null;
  // An output watched for running at all crosses no line, so what it watches is
  // said in words and only the duration it has to run for is a figure; a rule
  // that trips on the first sample has not even that.
  const bound =
    watch.kind === 'output_running'
      ? rule.forSeconds > 0
        ? t('alarms.bound.longer', { duration: durationLabel(rule.forSeconds) })
        : ''
      : boundLabel(t, watch);
  const watching = watchLabel(t, rule.watch, device.type);
  const title = ruleTitle(t, rule);

  const summary = (
    <>
      <span className={ui.wrapRow}>
        {rule.state.triggered ? <span className={styles.dot} role="img" aria-label={t('alarms.triggered')} /> : null}
        <span className={styles.name}>{title}</span>
        {watching ? <span className={styles.watching}>{watching}</span> : null}
        {bound ? <span className={styles.bound}>{bound}</span> : null}
      </span>
      <span className={styles.meta}>{metaLine(t, rule, told.said)}</span>
      {missing ? <span className={styles.reason}>{t(`alarms.needs.${missing}`)}</span> : null}
      {resting && !restLink ? <span className={styles.reason}>{t('alarms.meta.restsInGermination')}</span> : null}
      {off ? <span className={styles.reason}>{t('alarms.meta.restsWhileOff')}</span> : null}
      {lowerRests ? <span className={styles.reason}>{t('alarms.meta.lowerRestsWhileOff')}</span> : null}
      {ownLine ? <span className={styles.meta}>{t('alarms.meta.germinationLine', { bound: ownLine })}</span> : null}
    </>
  );

  return (
    <li ref={card} className={`${ui.card} ${styles.card}`} data-highlight={highlighted || undefined}>
      {mayManage ? (
        <button ref={opens} type="button" className={styles.open} onClick={onOpen}>
          {summary}
        </button>
      ) : (
        <div className={styles.open}>{summary}</div>
      )}
      <span className={styles.side}>
        {/* Whether a rule is watching is worth knowing to anybody who can see
            the tent; the switch that changes it belongs to whoever manages the
            device, so the other reader is given the fact and not the control. */}
        {mayManage ? (
          // Two rules of one name are told apart by their threshold, as the cards are by sight.
          <Switch
            label={t('alarms.enable', { name: twin && bound ? `${title} · ${bound}` : title })}
            on={rule.enabled}
            disabled={missing !== null || busy}
            onChange={onToggle}
          />
        ) : (
          <span className={styles.state}>{t(rule.enabled ? 'misc.on' : 'misc.off')}</span>
        )}
        {mayManage && (silence.silenced || rule.state.triggered) ? (
          <button type="button" className={ui.chip} disabled={silence.busy} onClick={silence.toggle}>
            {t(silence.silenced ? 'alerts.action.unsilence' : 'alerts.action.silence')}
          </button>
        ) : null}
      </span>
      {silence.error ? (
        <span className={styles.refused}>
          <Refused error={silence.error} />
        </span>
      ) : null}
      {/* Outside the card's button, which a link cannot stand in, and on a line of its own across it: where the rest
          can end - Steuerung, which shows the choice while the place germinates, or for a fan alone the grow's phase. */}
      {restLink ? (
        <Link to={restLink.to} className={styles.fix}>
          {t(restLink.words)}
        </Link>
      ) : null}
      {!toldAbove && rule.enabled && told.unreached ? (
        <Link to="/me/notifications" className={styles.fix}>
          {t('alarms.meta.reachesNobody')}
        </Link>
      ) : null}
    </li>
  );
}

/**
 * "custom · for 10 min · critical · goes to you by push + Telegram · repeats
 * every 30 min": where the rule came from, how long it has to last, how loud
 * it is, and what it will do to reach the reader (`willTell`). A rule that is
 * off says that instead.
 */
const metaLine = (t: Translate, rule: AlarmRule, told: string[]): string => {
  const parts: string[] = [t(`alarms.origin.${rule.origin}`)];
  if (rule.forSeconds > 0 && rule.watch.kind !== 'output_running') parts.push(t('alarms.meta.for', { length: durationLabel(rule.forSeconds) }));
  parts.push(t(`alarms.severity.${rule.severity}`), ...(rule.enabled ? told : [t('alarms.meta.switchedOff')]));

  return parts.join(' · ');
};
