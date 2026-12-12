import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { AccessService, subjectRef } from '@common/v1/access.service';
import { AccessContext, SubjectRef } from '@common/v1/access.types';
import { EntryWriterService } from '@common/v1/entry-writer.service';
import { MODEL_V1 } from '@database/models';
import { StoredAlert } from '@database/schemas/v1/alerts.schema';
import { ReminderDocument } from '@database/schemas/v1/reminders.schema';
import { StoredUser } from '@database/schemas/v1/users.schema';
import { logger } from '@utils/logger';
import { reminderIdOf } from '../diary/task-ids';
import { NotificationLogService } from './notification-log.service';
import { TelegramBotService } from './telegram-bot.service';

/**
 * What arrives from Telegram: somebody opening the link, and somebody answering
 * a message the bot sent.
 *
 * The second is the point of the channel. An alarm arrives in a chat, the
 * grower writes "fan was unplugged, fixed" under it, and that sentence belongs
 * in the tent's diary rather than in a chat log - so a reply is turned into an
 * entry, written by the account whose chat it came from and attached to
 * whatever the message it answers was about.
 *
 * Two checks stand in front of that, and both are needed. The reply has to come
 * from the chat the account linked, because a message id is a small number and
 * the alternative is a stranger writing into somebody's diary by guessing one;
 * and the account has to be allowed to log there, decided by the same function
 * every request goes through, because a membership can be taken away while a
 * message somebody was sent is still sitting in their chat.
 *
 * Only a reply under an alarm or a task has somewhere to go. Anything else a
 * linked chat sends - a message of its own, a reply to the bot's own answers,
 * a picture - is answered with what the bot does take, because silence there
 * reads as a bot that is broken. A chat no account linked is not answered at
 * all: it is nobody this install knows.
 */

interface TelegramChat {
  id?: number | string;
}

interface TelegramMessage {
  message_id?: number;
  chat?: TelegramChat;
  text?: string;
  reply_to_message?: { message_id?: number };
}

export interface TelegramUpdate {
  message?: TelegramMessage;
}

const START = '/start';

const LINKED =
  'This chat is now linked. Alarms and reminders you route to Telegram arrive here - reply to one and your reply goes into the diary of the tent or grow it is about.';
const ONLY_REPLIES = 'I can only file a reply to an alarm or a reminder. Reply to one of those, or write in the diary in the app.';
const ONLY_TEXT = 'Only text goes into the diary from here. Add pictures in the app.';
const NO_ACCESS = 'You can no longer write in that diary.';

@Injectable()
export class TelegramUpdatesService {
  constructor(
    @InjectModel(MODEL_V1.user) private readonly users: Model<StoredUser>,
    @InjectModel(MODEL_V1.alert) private readonly alerts: Model<StoredAlert>,
    @InjectModel(MODEL_V1.reminder) private readonly reminders: Model<ReminderDocument>,
    private readonly bot: TelegramBotService,
    private readonly log: NotificationLogService,
    private readonly entries: EntryWriterService,
    private readonly access: AccessService,
  ) {}

  /**
   * One update. Nothing it can say is an error worth answering with a status:
   * Telegram retries whatever it is not told it has delivered, and an update
   * this install has no use for would then arrive forever.
   */
  public async receive(update: TelegramUpdate): Promise<void> {
    const message = update.message;
    const chatId = message?.chat?.id === undefined ? null : String(message.chat.id);
    if (!message || !chatId) return;

    const text = (message.text ?? '').trim();
    if (text.startsWith(START)) return this.link(chatId, text.slice(START.length).trim());

    const answering = message.reply_to_message?.message_id;
    const answer = answering === undefined ? 'not-a-reply' : await this.note(chatId, String(answering), text);
    if (answer === 'written' || answer === 'stranger') return;
    if (!(await this.isLinked(chatId))) return;

    await this.bot.sendMessage(chatId, HINTS[answer]);
  }

  private async isLinked(chatId: string): Promise<boolean> {
    return (await this.users.exists({ 'notifications.channels.telegram.chatId': chatId })) !== null;
  }

  /** The link somebody opened: the token names the account, and this chat becomes its channel. */
  private async link(chatId: string, token: string): Promise<void> {
    const userId = token ? this.bot.accountOfLink(token) : null;
    if (!userId) {
      await this.bot.sendMessage(chatId, 'That link is not valid any more. Ask for a new one on the notifications screen.');
      return;
    }

    const linked = await this.users.updateOne({ id: userId }, { $set: { 'notifications.channels.telegram': { chatId, linkedAt: new Date() } } });
    if (linked.matchedCount === 0) {
      logger.error(`A Telegram link named an account that is no longer here: ${userId}`);
      return;
    }

    await this.bot.sendMessage(chatId, LINKED);
  }

  /**
   * A reply, which becomes a line in the diary of whatever it answers - or the
   * reason it does not. A message id the log does not know is answered like any
   * other unplaceable message, provided the chat is linked at all: the bot's
   * own answers are not in the log, and they are what people reply to first.
   */
  private async note(chatId: string, answering: string, text: string): Promise<Answer> {
    if (!text) return 'no-text';

    const told = await this.log.byMessageId('telegram', answering);
    if (!told) return 'not-a-reply';

    const user = await this.users.findOne({ id: told.userId }).lean<StoredUser>();
    if (user?.notifications.channels.telegram?.chatId !== chatId) return 'stranger';

    const about = await this.subjectOf(told.subject);
    if (!about) return 'not-a-reply';

    const ctx: AccessContext = { userId: user.id, isAdmin: user.isAdmin, isDemo: false, demoOwnerId: null, shareToken: null };
    if (!(await this.access.access(ctx, about.where, 'log'))) return 'no-access';

    await this.entries.write({
      source: 'human',
      authorId: user.id,
      values: { kind: 'note' },
      growId: about.growId,
      spaceId: about.spaceId,
      deviceId: about.deviceId,
      alertId: about.alertId,
      text,
    });

    await this.bot.sendMessage(chatId, 'Written to the diary.');
    return 'written';
  }

  /**
   * Where a reply belongs. An alarm says which tent it happened in; a task says
   * which grow or space it is about. Anything else the log can carry - a plan
   * step, a timelapse - is not a diary of its own and takes no note.
   */
  private async subjectOf(subject: { type: string; id: string }): Promise<NoteTarget | null> {
    if (subject.type === 'alert') {
      const alert = await this.alerts.findOne({ id: subject.id }).lean<StoredAlert>();
      const where = alert && (alert.spaceId ? subjectRef('space', alert.spaceId) : alert.deviceId ? subjectRef('device', alert.deviceId) : null);
      if (!alert || !where) return null;

      return { where, growId: null, spaceId: alert.spaceId, deviceId: alert.deviceId, alertId: alert.id };
    }

    if (subject.type === 'task') {
      const reminder = await this.reminders.findOne({ id: reminderIdOf(subject.id) }).lean<ReminderDocument>();
      if (!reminder) return null;

      const where = subjectRef(reminder.subject.type, reminder.subject.id);
      const grow = reminder.subject.type === 'grow';

      return {
        where,
        growId: grow ? reminder.subject.id : null,
        spaceId: grow ? null : reminder.subject.id,
        deviceId: null,
        alertId: null,
      };
    }

    return null;
  }
}

/** What became of a message: filed, from a chat that is not the account's, or which hint it gets. */
type Answer = 'written' | 'stranger' | 'not-a-reply' | 'no-text' | 'no-access';

const HINTS: Record<Exclude<Answer, 'written' | 'stranger'>, string> = {
  'not-a-reply': ONLY_REPLIES,
  'no-text': ONLY_TEXT,
  'no-access': NO_ACCESS,
};

interface NoteTarget {
  /** What `access()` is asked about, which is the place rather than the message. */
  where: SubjectRef;
  growId: string | null;
  spaceId: string | null;
  deviceId: string | null;
  alertId: string | null;
}
