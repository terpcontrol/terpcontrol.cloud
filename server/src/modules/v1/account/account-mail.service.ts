import { Inject, Injectable } from '@nestjs/common';
import { ConfigType } from '@nestjs/config';
import { appConfig } from '@config/configuration';
import { MailService } from '@modules/mail/mail.service';
import { logger } from '@utils/logger';

/**
 * The mails about an account's access: the code that activates it, the way
 * back in after a forgotten password, and the two a new login address brings -
 * the code that confirms it, and the notice to the address it replaced.
 *
 * Both carry a link into the app where this install knows the app's address,
 * and the code itself always: a mail is often read on another device than the
 * one the form is open on, and an install that has not said where the app is
 * served would otherwise send a link to nowhere. They are written in German and
 * English at once, because neither address has told this server its language
 * yet - a sign-up has no preference stored, and a reset is asked by somebody
 * who is not signed in. A new address has never been written to before either.
 */

interface AccountMail {
  subject: string;
  text: string;
}

/** As long as the recovery record lives; the service that writes it says so too. */
export const RECOVERY_VALID_MINUTES = 60;

/** As long as a pending address change lives; the service that writes it says so too. */
export const EMAIL_CHANGE_VALID_HOURS = 24;

const link = (appUrl: string | null, path: string): string | null => (appUrl ? `${appUrl}${path}` : null);

export const recoveryMail = (appUrl: string | null, token: string): AccountMail => {
  const url = link(appUrl, `/recover/${encodeURIComponent(token)}`);

  return {
    subject: 'Terp Control: Passwort zurücksetzen / Reset your password',
    text: [
      'Hallo,',
      '',
      url
        ? `für dein Terp-Control-Konto wurde ein neues Passwort angefordert. Hier setzt du es:\n${url}\n\nOder gib in der App unter „Passwort vergessen?“ › „Code aus der Mail eingeben“ diesen Code ein:`
        : 'für dein Terp-Control-Konto wurde ein neues Passwort angefordert. Gib in der App unter „Passwort vergessen?“ › „Code aus der Mail eingeben“ diesen Code ein:',
      token,
      '',
      `Link und Code gelten ${RECOVERY_VALID_MINUTES} Minuten und nur einmal. Hast du nichts angefordert, ignoriere diese Mail - dein Passwort bleibt, wie es ist.`,
      '',
      '---',
      '',
      'Hello,',
      '',
      url
        ? `a new password was requested for your Terp Control account. Set it here:\n${url}\n\nOr enter this code in the app under "Forgot password?" › "Enter the code from the mail":`
        : 'a new password was requested for your Terp Control account. Enter this code in the app under "Forgot password?" › "Enter the code from the mail":',
      token,
      '',
      `The link and the code work once, for ${RECOVERY_VALID_MINUTES} minutes. If you did not ask for this, ignore this mail - your password stays as it is.`,
      '',
    ].join('\n'),
  };
};

export const activationMail = (appUrl: string | null, code: string): AccountMail => {
  const url = link(appUrl, `/activate/${encodeURIComponent(code)}`);

  return {
    subject: 'Terp Control: Konto aktivieren / Activate your account',
    text: [
      'Willkommen bei Terp Control!',
      '',
      url
        ? `Öffne diesen Link und tippe dort auf „Konto aktivieren“:\n${url}\n\nOder gib diesen Code in der App ein, wenn sie danach fragt:`
        : 'Gib diesen Code in der App ein, wenn sie danach fragt, um dein Konto zu aktivieren:',
      code,
      '',
      'Hast du kein Konto angelegt, ignoriere diese Mail.',
      '',
      '---',
      '',
      'Welcome to Terp Control!',
      '',
      url
        ? `Open this link and tap “Activate account” there:\n${url}\n\nOr enter this code in the app when it asks for it:`
        : 'Enter this code in the app when it asks for it to activate your account:',
      code,
      '',
      'If you did not create an account, ignore this mail.',
      '',
    ].join('\n'),
  };
};

export const emailConfirmationMail = (appUrl: string | null, code: string): AccountMail => {
  const url = link(appUrl, `/confirm-email/${encodeURIComponent(code)}`);

  return {
    subject: 'Terp Control: Neue Adresse bestätigen / Confirm your new address',
    text: [
      'Hallo,',
      '',
      url
        ? `diese Adresse soll künftig die Login-Adresse eines Terp-Control-Kontos sein. Öffne diesen Link und tippe dort auf „Adresse bestätigen“:\n${url}\n\nOder gib in der App unter „Adresse bestätigen“ diesen Code ein:`
        : 'diese Adresse soll künftig die Login-Adresse eines Terp-Control-Kontos sein. Gib in der App unter „Adresse bestätigen“ diesen Code ein:',
      code,
      '',
      `Link und Code gelten ${EMAIL_CHANGE_VALID_HOURS} Stunden und nur einmal. Bis dahin meldest du dich weiter mit deiner bisherigen Adresse an. Hast du nichts geändert, ignoriere diese Mail - dann ändert sich nichts.`,
      '',
      '---',
      '',
      'Hello,',
      '',
      url
        ? `this address is to become the login address of a Terp Control account. Open this link and tap "Confirm address" there:\n${url}\n\nOr enter this code in the app under "Confirm address":`
        : 'this address is to become the login address of a Terp Control account. Enter this code in the app under "Confirm address":',
      code,
      '',
      `The link and the code work once, for ${EMAIL_CHANGE_VALID_HOURS} hours. Until then you keep signing in with your current address. If you did not change anything, ignore this mail - nothing changes.`,
      '',
    ].join('\n'),
  };
};

export const emailChangedMail = (email: string): AccountMail => ({
  subject: 'Terp Control: Login-Adresse geändert / Login address changed',
  text: [
    'Hallo,',
    '',
    `die Login-Adresse deines Terp-Control-Kontos ist jetzt ${email}. Mit dieser Adresse meldest du dich nicht mehr an, und andere Geräte wurden abgemeldet.`,
    '',
    'Warst du das nicht, wende dich bitte an die Administration dieser Installation.',
    '',
    '---',
    '',
    'Hello,',
    '',
    `the login address of your Terp Control account is now ${email}. You no longer sign in with this address, and other devices were signed out.`,
    '',
    'If this was not you, please contact the administrators of this installation.',
    '',
  ].join('\n'),
});

@Injectable()
export class AccountMailService {
  constructor(
    private readonly mail: MailService,
    @Inject(appConfig.KEY) private readonly app: ConfigType<typeof appConfig>,
  ) {}

  public activation(to: string, code: string): Promise<void> {
    return this.deliver(to, activationMail(this.app.appUrlExternal, code));
  }

  public recovery(to: string, token: string): Promise<void> {
    return this.deliver(to, recoveryMail(this.app.appUrlExternal, token));
  }

  public emailConfirmation(to: string, code: string): Promise<void> {
    return this.deliver(to, emailConfirmationMail(this.app.appUrlExternal, code));
  }

  public emailChanged(to: string, email: string): Promise<void> {
    return this.deliver(to, emailChangedMail(email));
  }

  /**
   * An install with no SMTP configured is a supported install, and a reset that
   * answered with a failure would tell a stranger which address has an account
   * here. So a mail that could not go out is logged for whoever runs the
   * install and is otherwise silent; an account waiting for its code can still
   * be activated by an administrator.
   */
  private async deliver(to: string, mail: AccountMail): Promise<void> {
    try {
      await this.mail.send({ to, ...mail }, 'account');
    } catch (error) {
      logger.error(`Could not send "${mail.subject}" to ${to}: ${String(error)}`);
    }
  }
}
