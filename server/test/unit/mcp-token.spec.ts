import { AuthenticatedRequest, INTERNAL_CALL_HEADER, INTERNAL_CALL_SECRET, TokenService } from '@common/auth/token.service';

/**
 * The barrier behind the consent screen's "only read": the tools that change
 * something are not offered to such an assistant, and this holds should one
 * ever be. No tool can reach it from outside, so it is asked here directly.
 */
const serviceWith = (row: object): TokenService => {
  const tokens = {
    aggregate: async () => [{ id: 't', userId: 'u', isActive: true, deletionStartedAt: null, lastUsedAt: new Date(), ...row }],
  };
  return new TokenService({} as never, { collection: { name: 'users' } } as never, tokens as never, { secretKey: 'x' } as never);
};

const asks = (method: string, internal: string | null = INTERNAL_CALL_SECRET) =>
  ({
    method,
    query: {},
    cookies: {},
    headers: { authorization: 'Bearer tc_secret', ...(internal === null ? {} : { [INTERNAL_CALL_HEADER]: internal }) },
  }) as unknown as AuthenticatedRequest;

describe("an assistant's token on the routes", () => {
  it('that may only look gets through a tool to what reads, and to nothing that writes', async () => {
    const service = serviceWith({ client: 'mcp', access: 'read' });
    for (const method of ['GET', 'HEAD']) expect(await service.authenticate(asks(method), 'user')).toBe(true);
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      await expect(service.authenticate(asks(method), 'user')).rejects.toThrow('may look, but not change');
    }
  });

  it('that may change things does so through a tool alone', async () => {
    const service = serviceWith({ client: 'mcp', access: 'write' });
    expect(await service.authenticate(asks('PUT'), 'user')).toBe(true);
    for (const type of ['user', 'image'] as const) {
      expect(await service.authenticate(asks('GET', null), type)).toBe(false);
      expect(await service.authenticate(asks('GET', 'guessed'), type)).toBe(false);
    }
  });
});
