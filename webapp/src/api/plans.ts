import { queryOptions, useQueries, type QueryClient } from '@tanstack/react-query';
import { isFirstLoad, LIVE_BEAT_MS, useRead } from './read';
import type { Plan, PlanReplace, PlanTemplate, PlanTemplateCreate, PlanTemplatePage, PlanTransition } from '@fg2/shared-types/v1';
import { api } from './client';
import { growChanged } from './lifecycle';
import { refusalCode } from './problem';
import { invalidate, useWrite } from './write';

/**
 * The plan a controller is being run by, and the plans somebody keeps to start
 * others from.
 *
 * The plan moves on the engine's clock and not on ours: a step whose time is up
 * is advanced twenty seconds later whether or not anybody is looking, and a step
 * that waits asks for its confirmation the same way. So the plan is read on the
 * live beat like the device list is - the engine's tick is faster, but nothing
 * here is worth a read per tick - and every move ends by taking the answer the
 * server gave rather than by patching a status in.
 *
 * A device that is not being run by anything answers 404 rather than an empty
 * plan, which is a fact about it and not a failure - `isMissing` is how the
 * screen tells those two apart.
 */

const planKey = (deviceId: string) => ['devices', deviceId, 'plan'];

const planQuery = (deviceId: string) =>
  queryOptions({ queryKey: planKey(deviceId), queryFn: ({ signal }) => api.get<Plan>(`/devices/${deviceId}/plan`, undefined, signal) });

export const useDevicePlan = (deviceId: string) => useRead({ ...planQuery(deviceId), refetchInterval: LIVE_BEAT_MS });

/**
 * The plans of everything standing in a place, read under the same keys the
 * panels read them under, for a screen that asks only whether any of them is
 * running. A device that runs none answers 404, which counts as answered.
 */
export const useDevicePlans = (deviceIds: string[]) =>
  useQueries({
    queries: deviceIds.map(deviceId => ({ ...planQuery(deviceId), refetchInterval: LIVE_BEAT_MS })),
    combine: results => ({
      plans: results.flatMap(result => (result.data ? [result.data] : [])),
      isPending: results.some(isFirstLoad),
    }),
  });

/** A device that runs no plan, which is what the screen offers to write one for. */
export const isMissing = (error: unknown): boolean => refusalCode(error) === 'plan_not_found';

/**
 * The whole plan, in place of whatever the device had. It does not start it:
 * saving a plan and running one are two things a person does, and the server
 * creates a new plan at rest for exactly that reason.
 */
export const useSavePlan = (deviceId: string) =>
  useWrite(
    (body: PlanReplace) => api.put<Plan>(`/devices/${deviceId}/plan`, body),
    (client, plan) => client.setQueryData(planKey(deviceId), plan),
  );

/**
 * Putting the plan away. It keeps its steps and stands at its first one again,
 * and the controller is left running whatever the last step gave it - so there
 * is nothing to read again but the plan itself.
 */
export const useStopPlan = (deviceId: string) =>
  useWrite(
    () => api.delete(`/devices/${deviceId}/plan`),
    client => invalidate(client, planKey(deviceId)),
  );

/**
 * Taking a plan that is at rest off the device, steps and all. The plan read is
 * reset rather than refreshed: a refresh that fails keeps the plan it last had,
 * and this one is meant to come back as "no plan".
 */
export const useRemovePlan = (deviceId: string) =>
  useWrite(
    () => api.delete(`/devices/${deviceId}/plan?steps=remove`),
    client => client.resetQueries({ queryKey: planKey(deviceId) }),
  );

/**
 * Confirming, skipping, extending, pausing and resuming. A move that changes the
 * step writes the grow's phase and a diary line with it, so the grow, the home
 * cards and the diary are read again - the same list a phase written by hand
 * invalidates, because it is the same fact arriving from the other end.
 */
export const usePlanTransition = (deviceId: string) =>
  useWrite(
    (body: PlanTransition) => api.post<Plan>(`/devices/${deviceId}/plan/transitions`, body),
    (client, plan) => {
      client.setQueryData(planKey(deviceId), plan);
      growChanged(client);
    },
  );

/**
 * A plan moved by another door than its own page - a step confirmed where it
 * was due. The plan, and the devices whose targets the new step has written,
 * are read again with the grow, so no screen goes on saying the step that was
 * left until its next beat.
 */
export const planMoved = (client: QueryClient) => {
  growChanged(client);
  return invalidate(client, ['devices']);
};

/** Every template this account may start from: its own, and the ones anybody published. Newest first. */
export const usePlanTemplates = () =>
  useRead({
    queryKey: ['plan-templates'],
    queryFn: ({ signal }) => api.get<PlanTemplatePage>('/plan-templates', { limit: 50 }, signal),
  });

export const useSavePlanTemplate = () =>
  useWrite(
    (body: PlanTemplateCreate) => api.post<PlanTemplate>('/plan-templates', body),
    client => invalidate(client, ['plan-templates']),
  );

/** Throwing one of the account's own templates away. A plan started from it runs on: it took a copy of the steps. */
export const useDeletePlanTemplate = () =>
  useWrite(
    (id: string) => api.delete(`/plan-templates/${id}`),
    client => invalidate(client, ['plan-templates']),
  );
