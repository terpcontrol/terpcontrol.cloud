import { Controller, Get } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { ApiTokensService, MCP_SCOPES } from './api-tokens.service';

/**
 * How an AI assistant that was given nothing but the address of the MCP
 * endpoint finds out how to sign in: what guards the endpoint (RFC 9728), and
 * what that server offers (RFC 8414). Not under OpenID's name as well: a
 * client that asks for that expects keys to check identities with, and stops
 * at an answer without them.
 *
 * The standards put the path of the thing described behind `/.well-known/…` at
 * the root of the host. This API is usually served under a prefix, where the
 * root is the web app's: its nginx sends those requests here (`nginx.conf`),
 * and the endpoint's own 401 names the address under the prefix directly.
 */
@ApiExcludeController()
@Controller('.well-known')
export class WellKnownController {
  constructor(private readonly tokens: ApiTokensService) {}

  @Get(['oauth-protected-resource', 'oauth-protected-resource/mcp'])
  public protectedResource(): object {
    const issuer = this.tokens.issuer();
    return {
      resource: `${issuer}/mcp`,
      resource_name: 'Terp Control',
      authorization_servers: [issuer],
      scopes_supported: MCP_SCOPES,
      bearer_methods_supported: ['header'],
    };
  }

  @Get('oauth-authorization-server')
  public authorizationServer(): object {
    const issuer = this.tokens.issuer();
    return {
      issuer,
      authorization_endpoint: `${issuer}/oauth/authorize`,
      token_endpoint: `${issuer}/oauth/token`,
      registration_endpoint: `${issuer}/oauth/register`,
      scopes_supported: MCP_SCOPES,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code'],
      token_endpoint_auth_methods_supported: ['none'],
      code_challenge_methods_supported: ['S256'],
      authorization_response_iss_parameter_supported: true,
    };
  }
}
