import { Inject, Injectable } from '@nestjs/common';
import { ConfigType } from '@nestjs/config';
import type { FeedbackCreate, FeedbackPreview, FeedbackSent } from '@fg2/shared-types/v1';
import { appConfig, feedbackConfig } from '@config/configuration';
import { ANSWER_WITHIN_MS } from '@common/answer-limit';
import { API_TOKEN_PREFIX } from '@common/auth/token.service';
import { AccessContext } from '@common/v1/access.types';
import { AccessService } from '@common/v1/access.service';
import { notFound, serviceUnavailable, tooManyRequests, unprocessable } from '@common/v1/problem';
import { errorText } from '@utils/error-text';
import { logger } from '@utils/logger';
import { AccountsService } from '../account/accounts.service';
import { accountOf } from '../caller';
import { DevicesService } from '../device/devices.service';
import { FeedbackChannel } from './feedback-channel';

export type FeedbackCaller = AccessContext & { forMcp?: boolean };

/** With a letter or digit right before the `@`, as a profile's name (`/@max.grow`) has not. */
const MAIL_ADDRESS = /[\p{L}\d][\w.+-]*@[^\s@<>()]+\.[a-z]{2,}/iu;
/**
 * An address that opens something by itself: with a login, as a camera's
 * carries one, with a secret in its query, or the app's own links to join, see
 * or recover something (`webapp/src/app/routes.tsx`).
 */
const OPENING_ADDRESSES = [
  /:\/\/[^\s/@]+@|rtsps?:\/\/[^\s@]+@/i,
  /[?&](?:access_token|token|share|code|recovery|pwd|passwd|pass|password|loginpas|secret|key)=[^\s&]/i,
  /\/(?:join|shared|recover|activate|confirm-email)\/[\w-]{6,}/i,
];
const API_TOKEN = new RegExp(`\\b${API_TOKEN_PREFIX}[\\w-]{20,}`);

const PRIVATE: [RegExp, string][] = [
  ...OPENING_ADDRESSES.map((pattern): [RegExp, string] => [pattern, 'an address that opens something by itself, with a password or a code']),
  [MAIL_ADDRESS, 'an e-mail address'],
  [API_TOKEN, 'an API token'],
];

/** An `@name` in an issue calls whoever has that name on GitHub, which nobody here means. */
const callingNobody = (text: string): string => text.replace(/@(?=[a-z\d])/gi, '@\u200b');

/**
 * Reports about the software, sent where the app's own feedback form sends
 * them: to BugDrop, which files a public issue. The form does it from the
 * browser; this is the way for whoever has none, an AI assistant first of all.
 */
@Injectable()
export class FeedbackService {
  constructor(
    @Inject(feedbackConfig.KEY) private readonly config: ConfigType<typeof feedbackConfig>,
    @Inject(appConfig.KEY) private readonly app: ConfigType<typeof appConfig>,
    private readonly accounts: AccountsService,
    private readonly devices: DevicesService,
    private readonly access: AccessService,
  ) {}

  /** What will be published, word for word. */
  public async preview(caller: FeedbackCaller, body: FeedbackCreate): Promise<FeedbackPreview> {
    const { repository } = this.channel();
    this.checkPublishable(body);
    const text = [callingNobody(body.text), '', '#### Context', ...(await this.context(caller, body))].join('\n');
    return { title: callingNobody(body.title), text, publishedAt: `https://github.com/${repository}/issues` };
  }

  public async send(caller: FeedbackCaller, body: FeedbackCreate): Promise<FeedbackSent> {
    const { title, text } = await this.preview(caller, body);
    const { url, repository } = this.channel();

    const answer = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        repo: repository,
        title,
        description: text,
        category: body.kind,
        // The service wants a browser's particulars with every report, and there is none.
        metadata: {
          url: this.app.appUrlExternal ?? '-',
          userAgent: 'Terp Control server',
          viewport: { width: 0, height: 0 },
          timestamp: new Date().toISOString(),
        },
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(ANSWER_WITHIN_MS),
    }).catch(error => {
      logger.error(`Feedback was not taken: ${errorText(error)}`);
      throw this.maybeArrived();
    });

    if (answer.status === 429) throw tooManyRequests('feedback_busy', 'The feedback service takes no more reports right now; try again in an hour.');
    const said = (await answer.json().catch(() => ({}))) as { issueUrl?: unknown; code?: unknown };
    if (answer.ok && typeof said.issueUrl === 'string') return { url: said.issueUrl };

    logger.error(`Feedback was refused: ${answer.status} ${String(said.code ?? '')}`);
    // Only a 4xx is a sure no: the service can fail, or its answer break off, after the issue was made.
    if (answer.status >= 400 && answer.status < 500) throw serviceUnavailable('feedback_refused', 'The feedback service did not take the report.');
    throw this.maybeArrived();
  }

  private maybeArrived() {
    const { repository } = this.channel();
    return serviceUnavailable(
      'feedback_unanswered',
      `The feedback service did not answer properly. The report may have arrived all the same: look at https://github.com/${repository}/issues before sending it again.`,
    );
  }

  private channel(): FeedbackChannel {
    if (!this.config.channel) throw notFound('feedback_unavailable', 'This install has no feedback service to send a report to.');
    return this.config.channel;
  }

  /** What must not be made public by a report, and is easily in one by accident. */
  private checkPublishable({ title, text }: FeedbackCreate): void {
    for (const [field, value] of Object.entries({ title, text })) {
      const found = PRIVATE.find(([pattern]) => pattern.test(value))?.[1];
      if (!found) continue;
      const detail = `The report is public, and this holds ${found}. Leave it out.`;
      throw unprocessable('feedback_private', detail, [{ field, code: 'private', detail }]);
    }
  }

  /** The same first answers the app's form puts under a report (`feedback-context.ts`), as far as the server knows them. */
  private async context(caller: FeedbackCaller, { deviceId, withAccount }: FeedbackCreate): Promise<string[]> {
    const user = await this.accounts.require(accountOf(caller));
    // A username from before there were rules for one may be a mail address.
    const handle = PRIVATE.some(([pattern]) => pattern.test(user.handle)) ? null : callingNobody(user.handle);
    const lines = withAccount === false ? [] : [`- user: ${[user.id, handle].filter(Boolean).join(' · ')}`];
    lines.push(`- sent through: ${caller.forMcp ? 'an AI assistant (MCP), which wrote the text' : 'the API'}`);
    if (this.app.appUrlExternal) lines.push(`- app: ${this.app.appUrlExternal}`);

    if (deviceId) {
      await this.access.require(caller, { type: 'device', id: deviceId }, 'view');
      const { id, type, state, firmware } = this.devices.serialise(await this.devices.require(deviceId));
      lines.push(
        `- device: ${[id, type, `fw ${state.firmwareId ?? 'unknown'}`, `channel ${firmware.channel}`, state.lastSeenAt ? `seen ${state.lastSeenAt}` : 'never seen'].join(' · ')}`,
      );
    }
    return lines;
  }
}
