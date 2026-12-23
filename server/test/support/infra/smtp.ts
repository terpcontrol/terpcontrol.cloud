// smtp-server ships no type declarations, so neither the server nor its hooks carry a type.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { SMTPServer } = require('smtp-server');
import { MailStore } from './stores';

const headerValue = (raw: string, name: string): string => {
  // A long header goes on in lines that begin with a blank.
  const match = new RegExp(`^${name}:\\s*(.*(?:\\r?\\n[ \\t].*)*)$`, 'im').exec(raw);
  return match ? match[1].replace(/\r?\n(?=[ \t])/g, '').trim() : '';
};

const bytesOf = (text: string): string =>
  Buffer.from(
    text.replace(/=([0-9A-Fa-f]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))),
    'latin1',
  ).toString('utf8');

// Soft line breaks: nodemailer wraps at 76 columns, which would otherwise split a URL or a token in half.
const decodeQuotedPrintable = (body: string): string => bytesOf(body.replace(/=\r?\n/g, ''));

/** A header as a mail client shows it: anything beyond ASCII travels as encoded words, between which a blank says nothing. */
const decodeWords = (header: string): string =>
  header
    .replace(/\?=\s+=\?/g, '?==?')
    .replace(/=\?utf-8\?([QB])\?(.*?)\?=/gi, (_, kind: string, text: string) =>
      kind.toUpperCase() === 'B' ? Buffer.from(text, 'base64').toString('utf8') : bytesOf(text.replace(/_/g, ' ')),
    );

/** Everything after the header block, decoded so links survive intact. */
const bodyOf = (raw: string): string => {
  const separator = raw.indexOf('\r\n\r\n');
  const body = separator === -1 ? raw : raw.slice(separator + 4);

  const encoding = headerValue(raw, 'Content-Transfer-Encoding').toLowerCase();
  if (encoding === 'quoted-printable') return decodeQuotedPrintable(body);
  if (encoding === 'base64') return Buffer.from(body.replace(/\r?\n/g, ''), 'base64').toString('utf8');
  return body;
};

/** Captures outgoing mail instead of delivering it. */
export const startFakeSmtp = async (store: MailStore): Promise<{ port: number; server: any }> => {
  const server = new SMTPServer({
    authOptional: true,
    disabledCommands: ['STARTTLS'],
    // The app authenticates like it does against a real relay; anything is accepted.
    onAuth(auth: any, session: any, callback: any) {
      callback(null, { user: auth.username });
    },
    onData(stream: any, session: any, callback: any) {
      let raw = '';
      stream.on('data', (chunk: Buffer) => (raw += chunk));
      stream.on('end', () => {
        store.add({
          from: session.envelope.mailFrom ? session.envelope.mailFrom.address : '',
          to: session.envelope.rcptTo.map((recipient: { address: string }) => recipient.address),
          subject: decodeWords(headerValue(raw, 'Subject')),
          body: bodyOf(raw),
          raw,
          receivedAt: Date.now(),
        });
        callback();
      });
    },
  });

  const port = await new Promise<number>((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve((server.server.address() as { port: number }).port));
  });

  return { port, server };
};
