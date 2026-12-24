import { Inject, Injectable } from '@nestjs/common';
import { ConfigType } from '@nestjs/config';
import { HttpAdapterHost } from '@nestjs/core';
import { McpServer, createMcpHandler } from '@modelcontextprotocol/server';
import type { FastifyInstance } from 'fastify';
import { feedbackConfig } from '@config/configuration';
import { ApiTokenContext } from '@common/auth/token.service';
import { errorText } from '@utils/error-text';
import { logger } from '@utils/logger';
import { TOPICS, TOPIC_NAMES, instructions } from './guide';
import { READ_TOOLS } from './read-tools';
import { RouteCalls } from './route-calls';
import { Tool, toolContext } from './tool-kit';
import { WRITE_TOOLS } from './write-tools';

/** What the endpoint knows of a caller, handed through the SDK to the server built for its request. */
interface Caller {
  token: string;
  context: ApiTokenContext;
}

/**
 * The MCP endpoint's other half: a server per request, with the tools the
 * caller's token allows. Nothing is kept between two requests, so a restart
 * loses no conversation and there is no session to steal.
 */
@Injectable()
export class McpService {
  private readonly handler = createMcpHandler(({ authInfo }) => this.serverFor(authInfo?.extra as unknown as Caller), {
    // Every tool answers once and nothing announces changes, so an answer is one JSON body. Clients of the protocol from
    // before 2026 get the same as an event stream, which the SDK does not let us choose; it ends with the answer, too.
    responseMode: 'json',
    // The SDK warns at every start that this drops notifications sent before an answer. No tool sends any.
    logger: { warn: (...args: unknown[]) => logger.debug(`MCP: ${args.join(' ')}`) },
    // A client may ask to be told of changes, which is a stream held open for good. There are none to tell.
    maxSubscriptions: 0,
    onerror: error => logger.debug(`MCP: ${errorText(error)}`),
  });

  constructor(
    private readonly host: HttpAdapterHost,
    @Inject(feedbackConfig.KEY) private readonly feedback: ConfigType<typeof feedbackConfig>,
  ) {}

  public serve(request: Request, parsedBody: unknown, caller: Caller): Promise<Response> {
    return this.handler.fetch(request, {
      parsedBody,
      authInfo: {
        token: caller.token,
        clientId: caller.context.apiTokenId ?? '',
        scopes: caller.context.readOnly ? ['read'] : ['read', 'write'],
        extra: { ...caller },
      },
    });
  }

  private serverFor({ token, context }: Caller): McpServer {
    const mayChange = !context.readOnly;
    const server = new McpServer(
      { name: 'terp-control', title: 'Terp Control', version: '1.0.0' },
      { instructions: instructions(mayChange), capabilities: { tools: { listChanged: false }, resources: { listChanged: false } } },
    );

    const fastify = this.host.httpAdapter.getInstance<FastifyInstance>();
    const calls = toolContext(new RouteCalls(options => fastify.inject(options), token, `mcp-${context.apiTokenId}`));
    for (const tool of toolsFor(mayChange, this.feedback.channel !== null)) tool.register(server, calls);

    // The same guide again as resources, for clients that let a person attach one to a conversation.
    for (const topic of TOPIC_NAMES) {
      server.registerResource(
        topic,
        `terpcontrol://guide/${topic}`,
        { title: `Terp Control: ${topic.replace('_', ' ')}`, description: TOPICS[topic].about, mimeType: 'text/markdown' },
        async uri => ({ contents: [{ uri: uri.href, mimeType: 'text/markdown', text: TOPICS[topic].text() }] }),
      );
    }
    return server;
  }
}

/** Reading for everybody, changing only where the person allowed it: a tool that would be refused is not offered. */
export const toolsFor = (mayChange: boolean, takesReports: boolean): readonly Tool[] =>
  mayChange ? [...READ_TOOLS, ...WRITE_TOOLS.filter(tool => takesReports || tool.name !== 'report_problem')] : READ_TOOLS;
