import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import {
  OpenAPIObject,
  OperationObject,
  ReferenceObject,
  ResponseObject,
  SecurityRequirementObject,
} from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import v1Schemas from '@fg2/shared-types/openapi-schemas.json';
import { appConfig } from './config/configuration';
import { isV1Path, routePath } from './common/route-path';
import { SESSION_ONLY_EXTENSION } from './common/auth/session-only.decorator';
import { keepPublicRoutes } from './openapi-public-routes';

/**
 * Spread into the `@ApiOperation` of a route that needs no token: the document
 * asks for the bearer everywhere, and an operation that does not say otherwise
 * inherits it. Signing in, registering a device and downloading a firmware
 * image would then be documented as impossible without one.
 */
export const PUBLIC_OPERATION = { security: [] };

/**
 * Spread into the `@ApiOperation` of a read a share link reaches. Besides a
 * session it takes the link's token - in a header, or in the query where the
 * reader is an `<img>` that cannot set one - and for a public diary no
 * credential at all. Inheriting the bearer requirement documented all of
 * them as member-only, and a client generated from the document could not
 * read a shared diary or know that it may.
 */
const SHARED_READ: SecurityRequirementObject[] = [{ bearerAuth: [] }, { signIn: [] }, { shareToken: [] }, { shareQuery: [] }, {}];
export const SHARED_READ_OPERATION: Pick<OperationObject, 'security'> = { security: SHARED_READ };

/** The same for a picture's own two routes, which also take the picture token a picture URL carries. */
export const PICTURE_READ_OPERATION: Pick<OperationObject, 'security'> = { security: [...SHARED_READ, { pictureToken: [] }] };

/**
 * The shapes of the `/v1` contract, generated from the zod schemas in
 * shared-types and registered here once. Every `/v1` route references one by
 * name (see `modules/v1/answer-shape.ts`), so what the document says a route
 * answers is the contract itself rather than a description kept beside it.
 */
export const V1_SCHEMAS: Record<string, object> = v1Schemas;

/**
 * How the operations are grouped, in the order a reader wants them: how to get
 * in, then what the screens are built from, then what an operator does, and last
 * the two surfaces that are not the app at all.
 */
const TAGS: readonly { name: string; description: string }[] = [
  { name: 'sessions', description: 'Signing in, renewing, listing and revoking a session.' },
  {
    name: 'api-tokens',
    description:
      'The keys a program calls with: made, renamed and revoked by a signed-in person, or handed to a client by the sign-in flow under `/oauth`.',
  },
  { name: 'account', description: 'The account this session belongs to, and the recovery links that lead back into one.' },
  { name: 'home', description: 'What the app opens on: one card per space, with everything the home screen shows.' },
  { name: 'spaces', description: 'The places a person grows in, the rooms that group them, and what stands in one.' },
  { name: 'grows', description: 'What is growing: its plants, the phases it has been through and where they stand.' },
  { name: 'diary', description: 'The timeline: what a person, a device and an alarm each wrote, as one list under one scope.' },
  { name: 'devices', description: 'Claiming a device, what it is, what it measures and what it is told to do.' },
  { name: 'plans', description: 'The grow plan a controller is run by, the moves a person makes in one, and the templates one is started from.' },
  { name: 'cameras', description: 'The cameras of a tent, and the stills and films of one camera.' },
  { name: 'media', description: 'One picture or film: what is known about it, and its bytes.' },
  { name: 'alarms', description: 'The rules that watch a device, and the alerts they open.' },
  { name: 'news', description: "What's new: the change notes of the app's releases and of the firmware updates an account's devices installed." },
  { name: 'feedback', description: 'Reports about the software itself, which are published as an issue.' },
  { name: 'members', description: 'Who is in a space besides its owner, and the invite codes that let somebody become one.' },
  { name: 'sharing', description: 'The links a grower hands out, and the public diaries they follow.' },
  { name: 'public', description: 'What is readable without a session: a public diary, a public profile, and the card a link is drawn as.' },
  { name: 'admin', description: 'Accounts, the fleet and the builds it runs. Every route here needs an administrator.' },
  {
    name: 'device-protocol',
    description: 'What firmware in the field calls. Frozen: paths, bodies and status codes are what deployed devices expect.',
  },
  { name: 'service', description: 'The liveness and readiness probes a load balancer reads.' },
];

/**
 * The refusals, written once and referenced everywhere.
 *
 * Every refusal of `/v1` is one shape - RFC 7807, `application/problem+json`,
 * with a `code` that `problem.ts` calls the caller's to choose and a client's to
 * branch on. The document said that once, in a sentence in its own description,
 * and then declared not a single refusal on any of its operations: a reader
 * generating a client from it got routes that cannot fail, and no type to catch
 * what comes back when they do.
 *
 * Four responses rather than four hundred copies, so that what a status means
 * here is said in one place - which is the same reason a route names a contract
 * schema instead of spelling one out.
 */
const refusal = (description: string): ResponseObject => ({
  description,
  content: { 'application/problem+json': { schema: { $ref: '#/components/schemas/Problem' } } },
});

const REFUSALS: Record<string, ResponseObject> = {
  Problem: refusal(
    'A refusal. `code` is the stable name to branch on, `detail` is a sentence for a person, and `errors` names the fields of a body or a query that were wrong.',
  ),
  BadRequest: refusal(
    'The body or the query is not what this route accepts. `validation_failed` with the offending fields in `errors`, unless the route names a reason of its own.',
  ),
  Unauthenticated: refusal('No credential, or one this route does not take. The bearer is an API token, or the user token of a session.'),
  NotFound: refusal(
    'There is nothing with that id, or nothing this caller may see: a refusal that said "that one exists but not like this" would tell a stranger there was something there.',
  ),
};

const refers = (name: string): ReferenceObject => ({ $ref: `#/components/responses/${name}` });

/**
 * Which refusals an operation declares, read off the operation itself rather
 * than off a list kept beside the controllers.
 *
 * A list would be wrong within a release, and it could not be right to begin
 * with: a `ProblemException` is thrown in the service layer, so a controller
 * does not know which codes its route reaches. What the document can state
 * truthfully is what the shape of the operation already implies - a credential
 * that can be missing, an id that can name nothing, a body or a query that can
 * fail to parse - and `default` for everything else, which is where a rate
 * limit, a conflict and an unprocessable request come back.
 */
const declareRefusals = (document: OpenAPIObject): void => {
  document.components = { ...document.components, responses: { ...REFUSALS, ...document.components?.responses } };

  for (const [path, item] of Object.entries(document.paths)) {
    // Only `/v1` answers problem documents; the device protocol and the share shells beside it answer their own shapes.
    if (!isV1Path(path)) continue;

    const byName = /\{[^}]+\}/.test(path);
    for (const operation of Object.values(item) as OperationObject[]) {
      if (typeof operation !== 'object' || operation === null || !('responses' in operation)) continue;

      const validated =
        operation.requestBody !== undefined ||
        (operation.parameters ?? []).some(parameter => 'in' in parameter && parameter.in === 'query' && parameter.schema !== undefined);

      // An operation without `security` of its own inherits the document's
      // bearer requirement; `PUBLIC_OPERATION` is the empty list that opts out,
      // and a read that also takes no credential at all - a public diary's -
      // answers a caller without one rather than refusing them for it.
      const secured =
        operation.security === undefined ||
        (operation.security.length > 0 && !operation.security.some(requirement => Object.keys(requirement).length === 0));

      const answers = operation.responses;
      if (validated) answers['400'] ??= refers('BadRequest');
      if (secured) answers['401'] ??= refers('Unauthenticated');
      // A list filter that names something is refused exactly as a path that
      // names it is, when it is nothing this caller may see.
      const filtersByName = (operation.parameters ?? []).some(
        parameter => 'in' in parameter && parameter.in === 'query' && parameter.name.endsWith('Id'),
      );
      if (byName || filtersByName) answers['404'] ??= refers('NotFound');
      answers.default ??= refers('Problem');
    }
  }
};

/**
 * A `@SessionOnly()` route refuses an API token, and the Swagger page signs in
 * with one: left with the document's requirement it showed the lock closed and
 * sent the token, and the route answered 403. It asks for `bearerAuth` alone -
 * a session's user token pasted there - and says so on the route.
 */
const markSessionOnly = (document: OpenAPIObject): void => {
  for (const item of Object.values(document.paths)) {
    for (const operation of Object.values(item) as (OperationObject & Record<string, unknown>)[]) {
      if (typeof operation !== 'object' || operation === null || operation[SESSION_ONLY_EXTENSION] !== true) continue;
      delete operation[SESSION_ONLY_EXTENSION];
      operation.security = [{ bearerAuth: [] }];
      operation.description = [
        operation.description,
        '**Needs a session.** Paste the user token of `POST /v1/sessions` into `bearerAuth`; an API token - the one ' +
          '`signIn` gets this page too - is refused with 403 `session_required`.',
      ]
        .filter(Boolean)
        .join('\n\n');
      operation.responses['403'] ??= refusal('An API token asked: `session_required`.');
    }
  }
};

/**
 * The API description, built from the controllers themselves rather than from
 * comments kept alongside them, so it cannot drift from what the server serves.
 */
export const setupOpenApi = (app: NestFastifyApplication): void => {
  const { apiUrlExternal, apiDocsAllRoutes } = app.get(appConfig.KEY);
  const apiBase = (apiUrlExternal ?? '').trim().replace(/\/+$/, '');

  const builder = new DocumentBuilder()
    .setTitle('Terp Control API')
    .setVersion('1.0.0')
    .setDescription(
      'The Terp Control API for your own programs: everything under `/v1` an API token opens. Errors are ' +
        '`application/problem+json`.\n\n' +
        '**Calling it.** Send an API token as `Authorization: Bearer tc_…`. There are two ways to get one: make one in ' +
        'the app under *Me → API tokens* and paste it into **Authorize** here, or press **Authorize** and sign in with ' +
        '`signIn` - the app asks whether this page may have a token and hands it one named *Swagger*. A token opens ' +
        'what your account opens except the admin pages, never expires and is revoked in the app. Signing in, the ' +
        "account's sessions and tokens, its password, its login address and deleting it stay with the app. " +
        'This page keeps the token in this browser until you press **Logout** under **Authorize**. Reading this page needs no account.' +
        (apiDocsAllRoutes
          ? "\n\n**Every route.** This server lists the apps' own routes too - the device protocol, signing in, " +
            'sessions, admin, public pages - marked `x-internal` where a token could call them but is not meant to.'
          : ''),
    )
    .addBearerAuth(
      {
        type: 'http',
        scheme: 'bearer',
        description: apiDocsAllRoutes
          ? 'An API token (`tc_…`, made in the app under Me → API tokens), or the user token of a session from `POST /v1/sessions`.'
          : 'An API token (`tc_…`), made in the app under Me → API tokens.',
      },
      'bearerAuth',
    )
    .addCookieAuth('Authorization', { type: 'apiKey', description: 'The session cookie the browser gets from `POST /v1/sessions`.' })
    .addApiKey(
      {
        type: 'apiKey',
        in: 'header',
        name: 'X-Share-Token',
        description: 'The token of a share link (`ShareLink.token`). Opens the reads the link reaches, clamped to its window.',
      },
      'shareToken',
    )
    .addApiKey(
      {
        type: 'apiKey',
        in: 'query',
        name: 'share',
        description: 'The same share-link token in the query string, for a reader that cannot set a header.',
      },
      'shareQuery',
    )
    .addApiKey(
      {
        type: 'apiKey',
        in: 'query',
        name: 'token',
        description:
          'The picture token (`mediaToken` from `POST /v1/sessions`), for an `<img>` that cannot set a header. It opens `GET /v1/media/{id}` and its content and nothing else. An API token is taken here too.',
      },
      'pictureToken',
    )
    .addSecurityRequirements('bearerAuth');

  // The sign-in flow. Its code goes back to the page at a fixed address under
  // this server's public one, so without `API_URL_EXTERNAL` the scheme is still
  // documented but the flow refuses to start.
  builder
    .addOAuth2(
      {
        type: 'oauth2',
        description: 'Sign in with your Terp Control account; this page gets an API token named Swagger, which the app lists and revokes.',
        flows: { authorizationCode: { authorizationUrl: `${apiBase}/oauth/authorize`, tokenUrl: `${apiBase}/oauth/token`, scopes: {} } },
      },
      'signIn',
    )
    .addSecurityRequirements('signIn');

  for (const tag of TAGS) builder.addTag(tag.name, tag.description);

  if (apiUrlExternal) {
    builder.addServer(apiUrlExternal, 'Current server');
  }

  const document = SwaggerModule.createDocument(app, builder.build());

  // The contract's own shapes, so a route can name one instead of carrying a
  // copy of it. Nest reads response schemas off runtime metadata, and a shared
  // TypeScript interface leaves none, which is why they are registered here.
  document.components = { ...document.components, schemas: { ...V1_SCHEMAS, ...document.components?.schemas } };

  // And what each of them answers when it refuses.
  markSessionOnly(document);
  declareRefusals(document);

  // The page is for somebody's own program; the apps' routes stay off it unless this server is told otherwise.
  if (!apiDocsAllRoutes) keepPublicRoutes(document);

  // The Authorize dialog lists the schemes in this order, and somebody opening
  // it wants to sign in or paste a token, not a share link's.
  const schemes = document.components?.securitySchemes ?? {};
  const { bearerAuth, signIn, ...others } = schemes;
  document.components = { ...document.components, securitySchemes: { signIn, bearerAuth, ...others } };

  // The page links its assets relative to the URL it was fetched from. Nest
  // serves both spellings itself: `./api-docs/…` from `/api-docs` and `./…`
  // from `/api-docs/`, and tells them apart by the URL ending in a slash. Two
  // slashed spellings the router lets through still render blank: a query
  // string hides the slash, so `/api-docs/?x` gets the first page, and the
  // assets are matched case-sensitively, so `/API-Docs/swagger-ui.css` 404s.
  // Those two are sent on to `/api-docs`.
  //
  // Neither the page nor that redirect may name an absolute path: a reverse
  // proxy serves the API under a prefix (`/api` in production, see the README),
  // and an absolute `/api-docs` leaves the prefix behind and lands on the
  // webapp. A proxy set up before the rewrite also still sends `/api-docs` on
  // to `/api-docs/`, so the plain slashed form must answer with the page - a
  // redirect back would loop.
  app
    .getHttpAdapter()
    .getInstance()
    .addHook('onRequest', (request, reply, done) => {
      const [path, query] = request.url.split('?');
      if (routePath(path) === '/api-docs/' && (query !== undefined || path !== '/api-docs/')) {
        void reply.redirect(query === undefined ? '../api-docs' : `../api-docs?${query}`, 301);
        return;
      }
      done();
    })
    // Helmet answers every page with `Cross-Origin-Opener-Policy: same-origin`,
    // which breaks the sign-in popup: it leaves for the app's consent screen on
    // another origin, the browser puts it in a group of its own, and when it
    // comes back to `oauth2-redirect.html` its `window.opener` is null - the
    // page cannot hand the code to Swagger UI. So the page lets its popups
    // keep their opener, and the redirect page sets no policy that would cut it.
    .addHook('onSend', (request, reply, payload, done) => {
      const path = routePath(request.url);
      if (path === '/api-docs/oauth2-redirect.html') {
        void reply.header('Cross-Origin-Opener-Policy', 'unsafe-none');
      } else if (path === '/api-docs' || path === '/api-docs/' || path === '/api-docs/index.html') {
        void reply.header('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
        // Nest's page names no viewport, and a phone lays such a page out 980 px wide.
        if (typeof payload === 'string') {
          done(null, payload.replace('<head>', '<head>\n  <meta name="viewport" content="width=device-width, initial-scale=1">'));
          return;
        }
      }
      done(null, payload);
    });

  SwaggerModule.setup('api-docs', app, document, {
    jsonDocumentUrl: 'swagger.json',
    // One document, so the bar that asks for the address of another has nothing to say.
    customCss: '.swagger-ui .topbar { display: none }',
    swaggerOptions: {
      // A token survives a reload of the page, which is what somebody trying
      // routes out does all the time.
      persistAuthorization: true,
      ...(apiBase && {
        // Swagger UI works the address out from the page's own, which differs
        // between `/api-docs` and `/api-docs/`; the flow takes exactly one.
        oauth2RedirectUrl: `${apiBase}/api-docs/oauth2-redirect.html`,
        initOAuth: { clientId: 'swagger', usePkceWithAuthorizationCodeGrant: true },
      }),
    },
  });
};
