import { isIP } from 'node:net';
import { isPrivateNetworkHost } from '@/backend/services/fleet/addressKinds';
import { proofOfSender, sealForReader, type ReaderKeys, type SenderKeys } from './seal';

/** What the maker of a phone (Google, Apple, Mozilla, Microsoft) did with a message. */
export type Handed =
  | { state: 'taken' }
  /** The phone does not want messages from here any more. */
  | { state: 'gone' }
  | { state: 'later'; why: string; afterMs?: number };

export interface Envelope {
  text: string;
  /** Takes the place of a message with the same topic that did not reach the phone yet. */
  topic: string;
  isUrgent: boolean;
}

const KEPT_FOR_S = 7 * 24 * 60 * 60;
const ANSWERS_WITHIN_MS = 30_000;
/** Makers write to this address when something is wrong with the messages; it must not say whose FLUJO this is. */
const CONTACT = 'https://flujo.com.co';
const HOME_ENDINGS = ['.local', '.lan', '.home', '.internal', '.localdomain', '.localhost'];

/** An address of a maker is a name on the internet, never something in the home of the person. */
export function isMakerAddress(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2_000 || !URL.canParse(value)) return false;
  const { protocol, hostname, username, password, port } = new URL(value);
  return protocol === 'https:' && !username && !password && !port && hostname.includes('.')
    && !isIP(hostname.replace(/^\[|\]$/g, '')) && !isPrivateNetworkHost(hostname) && !HOME_ENDINGS.some(ending => hostname.endsWith(ending));
}

/** Apple ends the messages for a phone after a few that show nothing. */
export const mustAlwaysShow = (endpoint: string): boolean => new URL(endpoint).hostname.endsWith('.push.apple.com');

function pauseOf(answer: Response): number | undefined {
  const value = answer.headers.get('retry-after');
  if (value === null) return undefined;
  const ms = /^\d+$/.test(value.trim()) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(ms) ? Math.max(0, ms) : undefined;
}

export async function handToMaker(
  endpoint: string, reader: ReaderKeys, sender: SenderKeys, { text, topic, isUrgent }: Envelope,
): Promise<Handed> {
  try {
    const answer = await fetch(endpoint, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(ANSWERS_WITHIN_MS),
      headers: {
        Authorization: proofOfSender(endpoint, sender, CONTACT),
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        TTL: String(KEPT_FOR_S),
        Topic: topic,
        Urgency: isUrgent ? 'high' : 'normal',
      },
      body: new Uint8Array(sealForReader(text, reader)),
    });
    await answer.body?.cancel();
    if (answer.ok) return { state: 'taken' };
    if (answer.status === 404 || answer.status === 410) return { state: 'gone' };
    return { state: 'later', why: `answer ${answer.status}`, afterMs: pauseOf(answer) };
  } catch (error) {
    return { state: 'later', why: error instanceof Error ? error.message : String(error) };
  }
}
