import type { CallToolResult, McpServer, ToolAnnotations } from '@modelcontextprotocol/server';
import { ZodObject, ZodRawShape, z } from 'zod';
import type { Device, Me } from '@fg2/shared-types/v1';
import { VALUE_AGE } from '@fg2/shared-types/v1-schemas';
import { logger } from '@utils/logger';
import { errorText } from '@utils/error-text';
import { RouteCalls, RouteRefusal, segment } from './route-calls';
import { isoOf } from './times';

/** One conversation's request, as every tool sees it. */
export interface ToolContext {
  routes: RouteCalls;
  /** The account's zone, read once per request. */
  zone: () => Promise<string>;
}

export const toolContext = (routes: RouteCalls): ToolContext => {
  let zone: Promise<string> | null = null;
  return { routes, zone: () => (zone ??= routes.get<Me>('/me').then(me => me.preferences.timezone || 'UTC')) };
};

/** A tool that cannot do what was asked and says why, in words the assistant can act on. */
export class ToolRefusal extends Error {}

interface ToolSpec<S extends ZodRawShape> {
  name: string;
  title: string;
  description: string;
  input: ZodObject<S>;
  annotations: ToolAnnotations;
  run: (input: z.output<ZodObject<S>>, context: ToolContext) => Promise<unknown>;
}

export interface Tool {
  readOnly: boolean;
  name: string;
  register: (server: McpServer, context: ToolContext) => void;
}

/** What a tool answers that is more than data: a picture. */
export class Answer {
  constructor(public readonly content: CallToolResult['content']) {}
}

const failed = (text: string): CallToolResult => ({ isError: true, content: [{ type: 'text', text }] });

const UTC_INSTANT = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/;

/** An answer as text. What a route answered in UTC is put on the account's clock, which every tool speaks. */
const said = async (answer: unknown, context: ToolContext): Promise<string> => {
  const text = JSON.stringify(answer);
  if (!/\dZ"/.test(text)) return text;
  const zone = await context.zone();
  return JSON.stringify(answer, (_key, value) => (typeof value === 'string' && UTC_INSTANT.test(value) ? isoOf(value, zone) : value));
};

/** `why` of a refusal, for the assistant: the route's own code and sentence, which name the field that was wrong. */
const answerTo = (name: string, error: unknown): CallToolResult => {
  if (error instanceof ToolRefusal) return failed(error.message);
  if (error instanceof RouteRefusal && error.status < 500) return failed(`Refused (${error.code}): ${error.message}`);
  logger.error(`MCP tool ${name} failed: ${errorText(error)}`);
  return failed('Something went wrong on the server. Nothing more is known; try again later.');
};

const defineTool = <S extends ZodRawShape>(spec: ToolSpec<S>, readOnly: boolean): Tool => ({
  readOnly,
  name: spec.name,
  register: (server, context) => {
    const run = async (input: unknown): Promise<CallToolResult> => {
      try {
        const answer = await spec.run(input as z.output<ZodObject<S>>, context);
        return { content: answer instanceof Answer ? answer.content : [{ type: 'text', text: await said(answer, context) }] };
      } catch (error) {
        return answerTo(spec.name, error);
      }
    };
    // The schema's shape is generic here and checked where the tool is written.
    server.registerTool(
      spec.name,
      {
        title: spec.title,
        description: spec.description,
        // A write says so where it was given a name it does not know, instead of leaving that part of the change out.
        inputSchema: (readOnly ? spec.input : spec.input.strict()) as ZodObject,
        annotations: { title: spec.title, ...spec.annotations },
      },
      run,
    );
  },
});

/** A tool that only looks. */
export const readTool = <S extends ZodRawShape>(spec: Omit<ToolSpec<S>, 'annotations'>): Tool =>
  defineTool({ ...spec, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } }, true);

/**
 * A tool that changes something. `destructive` is what clients ask about before
 * every call: whatever overwrites or removes, and whatever acts on the hardware.
 * `reachesOut` is one whose answer leaves the account.
 */
export const writeTool = <S extends ZodRawShape>(
  spec: Omit<ToolSpec<S>, 'annotations'> & { destructive: boolean; idempotent?: boolean; reachesOut?: boolean },
): Tool => {
  const { destructive, idempotent = false, reachesOut = false, ...rest } = spec;
  return defineTool(
    { ...rest, annotations: { readOnlyHint: false, destructiveHint: destructive, idempotentHint: idempotent, openWorldHint: reachesOut } },
    false,
  );
};

/** Every row of a list, as far as an account's lists go: five pages are more devices or cameras than one ever had. */
export const allOf = async <T>({ routes }: ToolContext, path: string, query: Record<string, string> = {}): Promise<T[]> => {
  const rows: T[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 5; page++) {
    const read: { items: T[]; nextCursor: string | null } = await routes.get(path, { ...query, limit: 100, cursor });
    rows.push(...read.items);
    cursor = read.nextCursor;
    if (!cursor) break;
  }
  return rows;
};

export const deviceId = () => z.string().min(1).describe('Device id from get_overview.');
export const spaceId = () => z.string().min(1).describe('Space id from get_overview.');

export const deviceOf = ({ routes }: ToolContext, id: string): Promise<Device> => routes.get<Device>(`/devices/${segment(id)}`);

export const isOnline = (device: Device, now = Date.now()): boolean =>
  device.state.lastSeenAt !== null && now - Date.parse(device.state.lastSeenAt) < VALUE_AGE.staleSeconds * 1000;

export const nameOf = (device: Device): string => device.name ?? `${device.type} ${device.serialNumber ?? device.id}`;
