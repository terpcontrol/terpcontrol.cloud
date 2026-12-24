import { jest } from '@jest/globals';
import { EventEmitter } from 'node:events';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { McpController } from '@modules/v1/mcp/mcp.controller';

/** What the endpoint does when a tool never answers: a caller that waits is told, and one that has gone holds nothing. */
describe('a call that does not come back', () => {
  let signal: AbortSignal;
  const replies: { status: number; body: unknown }[] = [];
  const raw = new EventEmitter();
  let status = 200;
  const reply = {
    raw,
    header: () => reply,
    status: (code: number) => ((status = code), reply),
    send: (body: unknown) => (replies.push({ status, body }), reply),
  } as unknown as FastifyReply;
  const request = { method: 'POST', headers: { authorization: 'Bearer tc_x' }, body: {} } as unknown as FastifyRequest;

  const controller = new McpController(
    { serve: (asked: Request) => ((signal = asked.signal), new Promise<Response>(() => undefined)) } as never,
    { resolveApiToken: async () => ({ userId: 'u', apiTokenId: 't' }) } as never,
    { issuer: () => 'https://api.example' } as never,
  );

  beforeEach(() => void replies.splice(0));
  afterEach(() => jest.restoreAllMocks());

  it('is answered after a while, without a promise that nothing happened', async () => {
    jest.spyOn(AbortSignal, 'timeout').mockImplementation(() => AbortSignal.abort());
    await controller.handle(request, reply);
    expect(replies).toHaveLength(1);
    expect(replies[0]).toMatchObject({ status: 504, body: { error: { message: expect.stringContaining('may have been made') } } });
  });

  it('ends with the connection it came over', async () => {
    const handled = controller.handle(request, reply);
    await new Promise(resolve => setImmediate(resolve));
    expect(signal.aborted).toBe(false);
    raw.emit('close');
    await handled;
    expect(signal.aborted).toBe(true);
  });
});
