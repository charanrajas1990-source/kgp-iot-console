import { randomBytes } from 'node:crypto';
import { SendEmailCommand, SESv2Client } from '@aws-sdk/client-sesv2';
import type { Config } from '../config.ts';
import type { Stores } from '../store/index.ts';
import { WebPush, type PushChannel } from './push.ts';

/** One message to people. Plain text only: nothing in it is ever rendered as HTML. */
export interface Message {
  to: string[];
  subject: string;
  text: string;
}

export type SendResult = { ok: true } | { ok: false; error: string };

/**
 * A way to reach people. Email is built now. WhatsApp and SMS are planned channels: they would
 * implement this same interface (with phone numbers on the user) and be added to the list in
 * `createNotifier`. They are deliberately not built in this release.
 */
export interface Channel {
  readonly name: 'email' | 'whatsapp' | 'sms';
  /** False when the channel has no working setup; callers show "not set up", never "sent". */
  readonly configured: boolean;
  send(m: Message): Promise<SendResult>;
}

/** Removes line breaks and control characters, so a device name cannot add mail headers. */
export const oneLine = (s: string, max = 200) => s.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);

/** Development only: keeps emails in the local database so they can be read at /dev/outbox. */
export class OutboxEmail implements Channel {
  readonly name = 'email' as const;
  readonly configured = true;
  constructor(private stores: Stores, private clock: () => Date) {}
  async send(m: Message): Promise<SendResult> {
    await this.stores.ephemeral.putOutbox({
      id: randomBytes(6).toString('base64url'), at: this.clock().toISOString(),
      to: m.to, subject: oneLine(m.subject), text: m.text,
    });
    return { ok: true };
  }
}

/** Amazon SES. Used only when EMAIL_TRANSPORT=ses and a real sender address is set. */
export class SesEmail implements Channel {
  readonly name = 'email' as const;
  readonly configured: boolean;
  private client: SESv2Client;
  constructor(private from: string, region: string, placeholderSender: boolean) {
    this.configured = !placeholderSender;
    this.client = new SESv2Client({ region });
  }
  async send(m: Message): Promise<SendResult> {
    if (!this.configured) return { ok: false, error: 'Sender address is not set up' };
    try {
      // One email per person, so recipients do not see each other's addresses.
      for (const to of m.to) {
        await this.client.send(new SendEmailCommand({
          FromEmailAddress: this.from,
          Destination: { ToAddresses: [to] },
          Content: { Simple: { Subject: { Data: oneLine(m.subject), Charset: 'UTF-8' }, Body: { Text: { Data: m.text, Charset: 'UTF-8' } } } },
        }));
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: (err as Error).name || 'Email could not be sent' };
    }
  }
}

export class NoEmail implements Channel {
  readonly name = 'email' as const;
  readonly configured = false;
  async send(): Promise<SendResult> {
    return { ok: false, error: 'Email is turned off' };
  }
}

export interface Notifier {
  email: Channel;
  /** Phone notifications; missing when the server has no stable secret to make their key from. */
  push?: PushChannel;
}

export function createNotifier(config: Config, stores: Stores, clock: () => Date, seed?: Buffer, log?: (m: string) => void): Notifier {
  const e = config.email;
  const email: Channel = e.transport === 'outbox' && !config.production
    ? new OutboxEmail(stores, clock)
    : e.transport === 'ses'
      ? new SesEmail(e.from, e.sesRegion, e.placeholderSender)
      : new NoEmail();
  return { email, ...(seed ? { push: new WebPush(stores, seed, config.webOrigin, log) } : {}) };
}

export function emailProblem(config: Config, channel: Channel): string | undefined {
  if (config.email.transport === 'off') return 'Email is turned off (EMAIL_TRANSPORT=off).';
  if (config.email.transport === 'outbox') return 'Development outbox: emails are kept in the local database and are not delivered.';
  if (!channel.configured) return 'The sender address is still the placeholder. Set EMAIL_FROM to an address verified in Amazon SES.';
  return undefined;
}
