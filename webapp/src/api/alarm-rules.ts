import { useQueries } from '@tanstack/react-query';
import { isFirstLoad, LIVE_BEAT_MS, useRead } from './read';
import type { AlarmRule, AlarmRuleCreate, AlarmRulePage, AlarmRuleUpdate, AlarmSilence, AppliedClimate } from '@fg2/shared-types/v1';
import { stageOfPresetId } from '@fg2/shared-types/v1-schemas/climate-presets.js';
import { api } from './client';
import { invalidate, useWriteSettled } from './write';

/**
 * The rules that watch a device, and the five things done to one.
 *
 * A rule belongs to its device, so the list is read per device and every write
 * to a rule ends by reading that device's list again - the answer to a write is
 * the rule, but what the screen draws is the list, and the rule's place in it
 * is decided by the server's own ordering.
 *
 * A rule's `state` moves with the alarm engine, which evaluates every sample the
 * device sends, so the list is read on the beat the device rows age on.
 */

/** Every rule an account could be asked to draw at once: a device has a handful, never a page. */
const RULES_LIMIT = 100;

/** What a list of rules comes to, where the list is all there is. */
export const countsOf = (rules: AlarmRule[]): AlarmRulePage['counts'] => ({
  total: rules.length,
  enabled: rules.filter(rule => rule.enabled).length,
  triggered: rules.filter(rule => rule.enabled && rule.state.triggered).length,
});

const rulesKey = (deviceId: string) => ['devices', deviceId, 'alarm-rules'];

const readRules = (deviceId: string, signal?: AbortSignal) =>
  api.get<AlarmRulePage>(`/devices/${deviceId}/alarm-rules`, { limit: RULES_LIMIT }, signal);

/** The climate a device's stage rules were written for (`presetId`); null where it carries none. */
export const rulesClimate = (rules: readonly AlarmRule[]): AppliedClimate | null => {
  const presetId = rules.find(rule => rule.origin === 'preset' && rule.presetId)?.presetId;
  return presetId ? stageOfPresetId(presetId) : null;
};

/** That climate as the server holds it this moment: what taking back a climate written puts the place's thresholds on. */
export const readRulesClimate = async (deviceId: string): Promise<AppliedClimate | null> => rulesClimate((await readRules(deviceId)).items);

export const useDeviceAlarmRules = (deviceId: string) =>
  useRead({
    queryKey: rulesKey(deviceId),
    queryFn: ({ signal }) => readRules(deviceId, signal),
    refetchInterval: LIVE_BEAT_MS,
  });

/**
 * The rules of several devices at once, for a list of alerts that names a rule
 * by id and has to say what it watched.
 *
 * A screen that only quotes a rule may read it far more slowly than the one
 * that edits it: what a rule watches changes when somebody changes it, not when
 * a sample arrives, and one read per device on the live beat is most of the
 * traffic such a screen makes. That is what the interval is for.
 */
export const useAlarmRulesOf = (deviceIds: string[], { refetchIntervalMs = LIVE_BEAT_MS }: { refetchIntervalMs?: number } = {}) =>
  useQueries({
    queries: deviceIds.map(deviceId => ({
      queryKey: rulesKey(deviceId),
      queryFn: ({ signal }: { signal?: AbortSignal }) => readRules(deviceId, signal),
      refetchInterval: refetchIntervalMs,
      staleTime: refetchIntervalMs,
    })),
    combine: results => {
      const byId = new Map<string, AlarmRule>();
      // What each device's rules come to on the server, whichever page of them was read.
      const counts = new Map<string, AlarmRulePage['counts']>();
      // The devices where regulation is off, whose rules rest (`regulationOff`).
      const off = new Set<string>();
      results.forEach((result, index) => {
        for (const rule of result.data?.items ?? []) byId.set(rule.id, rule);
        // A server from before the counts says nothing of them: its one page is then all there is to count.
        if (result.data) counts.set(deviceIds[index], result.data.counts ?? countsOf(result.data.items));
        if (result.data?.regulationOff) off.add(deviceIds[index]);
      });
      return { rules: byId, counts, off, isPending: results.some(isFirstLoad) };
    },
  });

const useRuleMutation = <Body, Result>(deviceId: string, run: (body: Body) => Promise<Result>) =>
  useWriteSettled(run, client => invalidate(client, rulesKey(deviceId)));

export const useCreateAlarmRule = (deviceId: string) =>
  useRuleMutation(deviceId, (body: AlarmRuleCreate) => api.post<AlarmRule>(`/devices/${deviceId}/alarm-rules`, body));

export const useUpdateAlarmRule = (deviceId: string) =>
  useRuleMutation(deviceId, ({ ruleId, body }: { ruleId: string; body: AlarmRuleUpdate }) => api.patch<AlarmRule>(`/alarm-rules/${ruleId}`, body));

export const useRemoveAlarmRule = (deviceId: string) => useRuleMutation(deviceId, (ruleId: string) => api.delete(`/alarm-rules/${ruleId}`));

/** Keep watching, say nothing for a while. The server's clock decides when the while is over. */
export const useSilenceAlarmRule = (deviceId: string) =>
  useRuleMutation(deviceId, ({ ruleId, body }: { ruleId: string; body: AlarmSilence }) => api.put<AlarmRule>(`/alarm-rules/${ruleId}/silence`, body));

export const useUnsilenceAlarmRule = (deviceId: string) =>
  useRuleMutation(deviceId, (ruleId: string) => api.delete(`/alarm-rules/${ruleId}/silence`));
