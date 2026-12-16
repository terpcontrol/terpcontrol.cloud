import { parse as parseQueryString } from 'node:querystring';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import { FastifyRequest } from 'fastify';
import { AdminGuard } from '@common/auth/auth.guard';
import { applyRouteBodyLimits } from '@common/body-limit';

/**
 * Two things Express did for us that Fastify does not, and that clients in the
 * field depend on.
 */
export const registerHttpCompatibility = (app: NestFastifyApplication): void => {
  registerBodyParsers(app);

  app
    .getHttpAdapter()
    .getInstance()
    .addHook('onRequest', (request: FastifyRequest, _reply, done) => {
      collapseRepeatedQueryParameters(request);
      done();
    });
};

/**
 * The body parsers, both of them.
 *
 * `express.json()` read an empty body as `{}`; Fastify's parser refuses it
 * outright. Clients that set the header on a body-less POST - logging out,
 * opening the demo, revoking a share - would get a 400 they never used to,
 * however the request framed that empty body. Anything that is not empty still
 * goes through Fastify's own parser, which is what guards against prototype
 * poisoning.
 *
 * Registering either one stops Nest registering both of its defaults, so the
 * form-encoded parser has to be set up here as well - RabbitMQ's auth backend
 * posts forms.
 *
 * Both keep Fastify's own limit of 1 MiB. A route that takes more says so with
 * `@BodyLimit`, which reaches the parser through the route rather than through
 * the parser: Fastify prefers a route's limit to the parser's whenever the
 * route has one. Such a route is an administrator's, and who is calling is
 * checked before its body is read.
 */
type BufferParser = (request: unknown, body: Buffer, done: (error: Error | null, value?: unknown) => void) => void;

const registerBodyParsers = (app: NestFastifyApplication): void => {
  const fastify = app.getHttpAdapter().getInstance();
  // Typed for the default HTTP server and a string body; Nest hands it a
  // request type that also allows HTTP/2, which this deployment never serves,
  // and a buffer, which the parser reads as text either way.
  const parseJson = fastify.getDefaultJsonParser('error', 'error') as unknown as BufferParser;

  const admins = app.get(AdminGuard);
  applyRouteBodyLimits(fastify, request => admins.admit(request));

  app.useBodyParser('application/json', { bodyLimit: fastify.initialConfig.bodyLimit }, (request, body: Buffer, done) => {
    if (body.length === 0 || body.toString().trim() === '') {
      done(null, {});
      return;
    }

    parseJson(request, body, done);
  });

  app.useBodyParser('application/x-www-form-urlencoded', { bodyLimit: fastify.initialConfig.bodyLimit }, (_request, body: Buffer, done) => {
    const fields = parseQueryString(body.toString());
    collapseRepeatedValues(fields);
    done(null, fields);
  });
};

/**
 * `hpp()` collapsed a repeated field to its last value. The form-encoded bodies
 * this server takes - RabbitMQ's auth backend, and `POST /oauth/token` as
 * RFC 6749 has a client send it - are all strings, so a duplicated field has to
 * arrive as one rather than as an array.
 */
const collapseRepeatedValues = (values: Record<string, unknown>): void => {
  for (const [key, value] of Object.entries(values)) {
    if (Array.isArray(value) && value.length > 0) {
      values[key] = value[value.length - 1];
    }
  }
};

/**
 * The two query parameters that name a credential. A repeated one arrives from
 * Fastify as an array, which the readers of both would reject; a duplicated
 * `?token=` or `?share=` comes out of a client building its URL badly, not an
 * attack, and used to work.
 *
 * Only these two. A repetition is the ordinary way a query string carries a
 * list, and `GET /v1/devices/{id}/series` asks for its metrics that way, so
 * collapsing every parameter would leave a chart with one series.
 */
const SINGLE_VALUE_PARAMETERS = ['token', 'share'];

const collapseRepeatedQueryParameters = (request: FastifyRequest): void => {
  const query = request.query as Record<string, unknown> | undefined;
  if (!query) return;

  for (const name of SINGLE_VALUE_PARAMETERS) {
    const value = query[name];
    if (Array.isArray(value) && value.length > 0) query[name] = value[value.length - 1];
  }
};
