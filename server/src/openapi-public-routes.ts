import { OpenAPIObject, OperationObject, ResponseObject, SecurityRequirementObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import { API_INTERNAL_EXTENSION } from './common/api-internal.decorator';

/** The two schemes an API token arrives by. */
const TOKEN_SCHEMES = new Set(['signIn', 'bearerAuth']);

/** Every `#/components/schemas/...` a value names, followed into the schemas those name in turn. */
const reachableSchemas = (roots: unknown, schemas: Record<string, unknown>): Set<string> => {
  const seen = new Set<string>();
  const pending = [JSON.stringify(roots)];
  while (pending.length > 0) {
    for (const [, name] of (pending.pop() as string).matchAll(/#\/components\/schemas\/([A-Za-z0-9_.-]+)/g)) {
      if (seen.has(name) || !(name in schemas)) continue;
      seen.add(name);
      pending.push(JSON.stringify(schemas[name]));
    }
  }
  return seen;
};

/**
 * Narrows the document to what somebody's own program is meant to call: the
 * routes an API token opens, with the token as the only way in. The rest -
 * signing in and renewing, the device protocol, `@SessionOnly()` routes, public
 * pages and share links, probes - asks for no credential or for another one,
 * and drops out by its security; `@ApiInternal()` takes off what a token could
 * call but is not for, such as admin. What is left keeps only its token
 * requirements, and the picture, share and cookie schemes, the tags and the
 * contract shapes nothing names any longer go with the routes.
 */
export const keepPublicRoutes = (document: OpenAPIObject): void => {
  const takesToken = (security: SecurityRequirementObject[] | undefined): boolean =>
    (security ?? document.security ?? []).some(requirement => 'signIn' in requirement);

  for (const [path, item] of Object.entries(document.paths)) {
    for (const [method, operation] of Object.entries(item) as [string, OperationObject & Record<string, unknown>][]) {
      if (typeof operation !== 'object' || operation === null || !('responses' in operation)) continue;
      if (operation[API_INTERNAL_EXTENSION] === true || !takesToken(operation.security)) {
        delete (item as Record<string, unknown>)[method];
        continue;
      }
      if (operation.security === undefined) continue;
      const tookPicture = operation.security.some(requirement => 'pictureToken' in requirement);
      const own = operation.security.filter(requirement => {
        const names = Object.keys(requirement);
        return names.length > 0 && names.every(name => TOKEN_SCHEMES.has(name));
      });
      // Both of them, which is what the document asks for everywhere: say nothing, as every other route does.
      if (own.length === TOKEN_SCHEMES.size) delete operation.security;
      else operation.security = own;
      if (tookPicture) {
        operation.description = [operation.description, 'An `<img>`, which cannot set a header, may send the API token as `?token=tc_…`.']
          .filter(Boolean)
          .join('\n\n');
      }
    }
    if (!Object.values(item).some(value => typeof value === 'object' && value !== null && 'responses' in value)) {
      delete document.paths[path];
    }
  }

  const components = document.components ?? {};
  const schemes = components.securitySchemes ?? {};
  components.securitySchemes = Object.fromEntries(Object.entries(schemes).filter(([name]) => TOKEN_SCHEMES.has(name)));
  if (components.responses?.Unauthenticated) {
    components.responses.Unauthenticated = {
      ...components.responses.Unauthenticated,
      description: 'No API token, or one that was revoked.',
    } as ResponseObject;
  }
  const schemas = components.schemas ?? {};
  const named = reachableSchemas([document.paths, components.responses], schemas);
  components.schemas = Object.fromEntries(Object.entries(schemas).filter(([name]) => named.has(name)));
  document.components = components;

  const tagged = new Set(
    Object.values(document.paths).flatMap(item => Object.values(item as Record<string, OperationObject>).flatMap(operation => operation.tags ?? [])),
  );
  document.tags = (document.tags ?? []).filter(tag => tagged.has(tag.name));
};
