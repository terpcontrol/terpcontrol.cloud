import { Inject, Injectable } from '@nestjs/common';
import { ConfigType } from '@nestjs/config';
import { createTransport } from 'nodemailer';
import pLimit from 'p-limit';
import { answeredWithin } from '@common/answer-limit';
import { mailConfig } from '../../config/configuration';

/**
 * How long the mail server may be silent at any step, connecting included. The library waits ten minutes; a mail
 * server may take its time over a greeting or a message it scans, so this is longer than others get.
 */
const SILENCE_MS = 30_000;

/** And how long a mail may take altogether, before the next in line gets its place. */
const MAIL_WITHIN_MS = 120_000;

/** Alarms go out beside each other, and a mail server takes only so many connections from one client. */
const MAILS_AT_ONCE = 5;

/** What somebody waits for to get into their account is not in line behind a fleet's alarms. */
const ACCOUNT_MAILS_AT_ONCE = 2;

interface Mail {
  to: string;
  subject: string;
  text: string;
}

/**
 * Everything the server sends by mail - an activation link, a password recovery
 * link, an alarm - goes through here, so the transport is configured once and
 * the sender is set in one place.
 */
@Injectable()
export class MailService {
  private readonly transport;
  private readonly lines = { messages: pLimit(MAILS_AT_ONCE), account: pLimit(ACCOUNT_MAILS_AT_ONCE) };

  constructor(@Inject(mailConfig.KEY) private readonly config: ConfigType<typeof mailConfig>) {
    this.transport = createTransport({
      host: config.server,
      port: config.port,
      secure: config.secure,
      debug: false,
      logger: false,
      auth: { user: config.user, pass: config.password },
      connectionTimeout: SILENCE_MS,
      greetingTimeout: SILENCE_MS,
      socketTimeout: SILENCE_MS,
    });
  }

  public send(mail: Mail, line: 'messages' | 'account' = 'messages'): Promise<unknown> {
    return this.lines[line](() => answeredWithin(this.transport.sendMail({ from: this.config.sender, ...mail }), MAIL_WITHIN_MS));
  }
}
