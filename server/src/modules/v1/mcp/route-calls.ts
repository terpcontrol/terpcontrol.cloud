import type { InjectOptions, LightMyRequestResponse as InjectResponse } from 'fastify';
import type { Problem } from '@fg2/shared-types/v1';
import { INTERNAL_CALL_HEADER, INTERNAL_CALL_SECRET } from '@common/auth/token.service';

/** A route said no. The tool hands the reason to the assistant, which can then put its call right or tell the person. */
export class RouteRefusal extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    detail: string,
  ) {
    super(detail);
  }
}

type Query = Record<string, string | number | boolean | readonly string[] | null | undefined>;

export type Inject = (options: InjectOptions) => Promise<InjectResponse>;

const queryOf = (query: Query): Record<string, string | string[]> =>
  Object.fromEntries(
    Object.entries(query)
      .filter((pair): pair is [string, string | number | boolean | readonly string[]] => pair[1] !== null && pair[1] !== undefined)
      .map(([name, value]) => [name, Array.isArray(value) ? [...value] : String(value)]),
  );

/**
 * One path segment of an id an assistant gave, so that it can only ever name a
 * row and never another route. A dot or two are refused rather than encoded: a
 * URL reads `%2E%2E` as the way up all the same.
 */
export const segment = (id: string): string => {
  if (id === '' || id === '.' || id === '..') throw new RouteRefusal(404, 'not_found', 'There is nothing with that id.');
  return encodeURIComponent(id);
};

/**
 * The routes of `/v1`, called from inside the process with the assistant's own
 * token. A tool goes the way the app goes: who may see a device, which figures
 * it takes, what a change writes into the diary and how it is refused are the
 * routes' to decide, and a tool that reached past them into the services would
 * be a second answer to each.
 */
export class RouteCalls {
  constructor(
    private readonly inject: Inject,
    private readonly token: string,
    /** Who the routes' rate limits count: the token, because a hosted assistant's calls all come from one address. */
    private readonly caller: string,
  ) {}

  public get = <T>(path: string, query: Query = {}): Promise<T> => this.call<T>('GET', path, query);
  public post = <T>(path: string, body: unknown): Promise<T> => this.call<T>('POST', path, {}, body);
  public put = <T>(path: string, body: unknown): Promise<T> => this.call<T>('PUT', path, {}, body);
  public patch = <T>(path: string, body: unknown): Promise<T> => this.call<T>('PATCH', path, {}, body);
  public delete = (path: string, query: Query = {}): Promise<unknown> => this.call('DELETE', path, query);

  /** Null for what is not there, where a tool can do without it: a device without a plan, for one. */
  public async getOrNull<T>(path: string, query: Query = {}): Promise<T | null> {
    try {
      return await this.get<T>(path, query);
    } catch (error) {
      if (error instanceof RouteRefusal && error.status === 404) return null;
      throw error;
    }
  }

  public async bytes(path: string, query: Query = {}): Promise<{ mime: string; data: Buffer }> {
    const response = await this.send('GET', path, query);
    return { mime: String(response.headers['content-type'] ?? 'application/octet-stream').split(';')[0], data: response.rawPayload };
  }

  private async call<T>(method: InjectOptions['method'], path: string, query: Query, body?: unknown): Promise<T> {
    const response = await this.send(method, path, query, body);
    return (response.payload ? JSON.parse(response.payload) : null) as T;
  }

  private async send(method: InjectOptions['method'], path: string, query: Query, body?: unknown): Promise<InjectResponse> {
    const response = await this.inject({
      method,
      url: `/v1${path}`,
      query: queryOf(query),
      remoteAddress: this.caller,
      headers: { authorization: `Bearer ${this.token}`, [INTERNAL_CALL_HEADER]: INTERNAL_CALL_SECRET },
      ...(body === undefined ? {} : { payload: body as object }),
    });
    if (response.statusCode < 400) return response;
    throw refusalOf(response);
  }
}

const refusalOf = (response: InjectResponse): RouteRefusal => {
  try {
    const problem = JSON.parse(response.payload) as Partial<Problem> & { message?: string };
    const fields = (problem.errors ?? []).map(error => `${error.field}: ${error.detail ?? error.code}`);
    const detail = [problem.detail ?? problem.message ?? 'The server refused.', ...fields].join(' | ');
    return new RouteRefusal(response.statusCode, problem.code ?? String(response.statusCode), detail);
  } catch {
    return new RouteRefusal(response.statusCode, String(response.statusCode), 'The server refused.');
  }
};
