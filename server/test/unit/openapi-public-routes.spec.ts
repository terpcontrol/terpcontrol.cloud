import type { OpenAPIObject, SecurityRequirementObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import { keepPublicRoutes } from '../../src/openapi-public-routes';

/**
 * The API page lists what somebody's own program is meant to call. The
 * integration suite sees the whole document (`API_DOCS_ALL_ROUTES`), so what
 * the page leaves out is held here, on a document shaped like the real one.
 */

const ok = (schema: string) => ({ description: 'ok', content: { 'application/json': { schema: { $ref: `#/components/schemas/${schema}` } } } });
const SHARED: SecurityRequirementObject[] = [{ bearerAuth: [] }, { signIn: [] }, { shareToken: [] }, { shareQuery: [] }, {}];

const fullDocument = (): OpenAPIObject => ({
  openapi: '3.0.0',
  info: { title: 'Terp Control API', version: '1.0.0' },
  security: [{ bearerAuth: [] }, { signIn: [] }],
  tags: [
    { name: 'devices', description: '' },
    { name: 'sessions', description: '' },
    { name: 'admin', description: '' },
    { name: 'device-protocol', description: '' },
    { name: 'diary', description: '' },
    { name: 'media', description: '' },
  ],
  paths: {
    '/v1/devices': { get: { tags: ['devices'], responses: { '200': ok('DevicePage') } } },
    '/v1/sessions': {
      post: { tags: ['sessions'], security: [], responses: { '201': ok('SessionTokens') } },
      get: { tags: ['sessions'], security: [{ bearerAuth: [] }], responses: { '200': ok('SessionPage') } },
    },
    '/v1/admin/users': { get: { tags: ['admin'], 'x-internal': true, responses: { '200': ok('AdminUserPage') } } as never },
    '/device/register': { post: { tags: ['device-protocol'], security: [], responses: { '201': ok('Enrolment') } } },
    '/v1/entries': { get: { tags: ['diary'], security: SHARED, responses: { '200': ok('EntryPage') } } },
    '/v1/media/{id}/content': {
      get: { tags: ['media'], description: 'The picture.', security: [...SHARED, { pictureToken: [] }], responses: { '200': { description: 'ok' } } },
    },
  },
  components: {
    securitySchemes: {
      signIn: { type: 'oauth2', flows: {} },
      bearerAuth: { type: 'http', scheme: 'bearer' },
      cookie: { type: 'apiKey', in: 'cookie', name: 'Authorization' },
      shareToken: { type: 'apiKey', in: 'header', name: 'X-Share-Token' },
      shareQuery: { type: 'apiKey', in: 'query', name: 'share' },
      pictureToken: { type: 'apiKey', in: 'query', name: 'token' },
    },
    responses: { Unauthenticated: { description: 'No credential.' } },
    schemas: {
      DevicePage: { type: 'object', properties: { items: { type: 'array', items: { $ref: '#/components/schemas/Device' } } } },
      Device: { type: 'object' },
      EntryPage: { type: 'object' },
      SessionTokens: { type: 'object' },
      SessionPage: { type: 'object' },
      AdminUserPage: { type: 'object' },
      Enrolment: { type: 'object' },
    },
  },
});

describe('the API page document', () => {
  const document = fullDocument();
  keepPublicRoutes(document);

  it('keeps the routes a token opens and drops what asks for no credential, another one, or is internal', () => {
    expect(Object.keys(document.paths).sort()).toEqual(['/v1/devices', '/v1/entries', '/v1/media/{id}/content']);
  });

  it('keeps only the token requirements of a route that also took a share link or a picture token', () => {
    expect(document.paths['/v1/entries'].get?.security).toBeUndefined();
    expect(document.paths['/v1/media/{id}/content'].get?.security).toBeUndefined();
    expect(document.paths['/v1/media/{id}/content'].get?.description).toContain('?token=tc_');
  });

  it('offers the token as the only way in', () => {
    expect(Object.keys(document.components?.securitySchemes ?? {})).toEqual(['signIn', 'bearerAuth']);
    expect(document.components?.responses?.Unauthenticated).toMatchObject({ description: expect.stringContaining('API token') });
  });

  it('drops the tags and the contract shapes nothing names any longer, and keeps the ones it still reaches', () => {
    expect(document.tags?.map(tag => tag.name)).toEqual(['devices', 'diary', 'media']);
    expect(Object.keys(document.components?.schemas ?? {}).sort()).toEqual(['Device', 'DevicePage', 'EntryPage']);
  });
});
