import type { PhoneMessage } from '@/shared/types/phones';
import type { NewsNow, PhoneNews } from './personNews';
import type { Phone } from './phones';

export interface PhoneWords {
  state: Record<PhoneNews['state'], string>;
  several: (count: number) => string;
  trial: string;
}

export interface ToTell {
  message: PhoneMessage;
  /** What it is about. A message about the same takes the place of one that did not reach the phone yet. */
  topic: string;
  isUrgent: boolean;
  /** What the phone knows once its maker has the message. */
  after: Pick<Phone, 'told' | 'shown'>;
}

export type Next =
  | { tell: ToTell }
  /** Nothing to send now. `changes`: what this phone needs no message about any more. `again`: when to look again. */
  | { tell?: undefined; changes?: Knows; again?: number };

export type Knows = Pick<Phone, 'from' | 'told' | 'shown'>;

/** The one message about several chats. */
export const SEVERAL = 'several';
const OLD_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
/** A message has room for 4 kB. */
const NAMES_IN_ONE_MESSAGE = 4;
const LONGEST_NAME = 100;
const TAKEN_BACK_BY_ONE_MESSAGE = 10;

const short = (name: string): string => [...name].length > LONGEST_NAME ? `${[...name].slice(0, LONGEST_NAME - 1).join('')}…` : name;

/** Something that was deleted on another machine may have no name any more. */
const nameOf = ({ title }: PhoneNews): string => short(title) || 'FLUJO';

const addressOf = (origin: string, { chat, automation, workspace }: PhoneNews): string =>
  `${origin}/chat?${new URLSearchParams({ workspace, ...(automation ? { automation } : { conversation: chat }) })}`;

const isShownOn = ({ shown }: Phone, key: string): boolean => Object.values(shown).some(keys => keys.includes(key));

const isNewFor = (phone: Phone) => ({ key, at, isElsewhere, once }: PhoneNews): boolean =>
  at > (phone.told[key] ?? (isElsewhere ? 0 : phone.from ?? 0)) && !(once && isShownOn(phone, key));

const changed = ({ from, told, shown }: Phone, change: Partial<Knows>): Next => ({ changes: { from, told, shown, ...change } });

const withTold = (told: Phone['told'], news: readonly PhoneNews[]): Phone['told'] =>
  ({ ...told, ...Object.fromEntries(news.map(({ key, at }) => [key, at])) });

const without = <T>(record: Record<string, T>, keys: readonly string[]): Record<string, T> =>
  Object.fromEntries(Object.entries(record).filter(([key]) => !keys.includes(key)));

/** A chat of this FLUJO stands behind its workspace; one on a linked machine does not. */
const isHere = (key: string): boolean => key.includes('/');

/** When a phone asks for messages, everything that is in the chats already is old for it. */
const begin = (phone: Phone, now: NewsNow, time: number): Next => changed(phone, {
  from: Math.min(now.newestAt, time),
  told: withTold(phone.told, now.news.filter(({ at, isElsewhere }) => isElsewhere || at > time)),
});

/** What was told long ago and is no news any more need not be known one by one. */
function forgetOld(phone: Phone, now: NewsNow, time: number): Next {
  const { from = 0, told } = phone;
  const current = new Set(now.news.map(({ key }) => key));
  const old = Object.entries(told).filter(([key, at]) => at < time - OLD_AFTER_MS && !current.has(key));
  if (!old.length) return {};
  const forgotten = new Set(old.map(([key]) => key));
  return changed(phone, {
    from: Math.max(from, ...old.flatMap(([key, at]) => isHere(key) ? [at] : [])),
    told: Object.fromEntries(Object.entries(told).filter(([key]) => !forgotten.has(key))),
  });
}

/** The messages on the phone about things that were settled meanwhile. */
function settledOn({ shown }: Phone, now: NewsNow): string[] {
  const current = new Set(now.news.map(({ key }) => key));
  return Object.keys(shown).filter((tag) => !shown[tag].some((key) => current.has(key)));
}

function tellNews(phone: Phone, now: NewsNow, fresh: PhoneNews[], words: PhoneWords): Next {
  const stillShown = new Set(phone.shown[SEVERAL]);
  const together = fresh.length === 1 ? fresh
    : [...fresh, ...now.news.filter((news) => stillShown.has(news.key) && !fresh.includes(news))];
  const [first] = together;
  const isOne = together.length === 1;
  const tag = isOne ? first.key : SEVERAL;
  const { withoutName, sound } = phone.choices;
  const lines = together.slice(0, NAMES_IN_ONE_MESSAGE).map((news) => `${nameOf(news)}: ${words.state[news.state]}`);
  const more = together.length - lines.length;
  const body = isOne ? words.state[first.state] : withoutName ? '' : [...lines, ...(more ? [`+${more}`] : [])].join('\n');
  const close = settledOn(phone, now).filter((settled) => settled !== tag).slice(0, TAKEN_BACK_BY_ONE_MESSAGE);
  const title = !isOne ? words.several(together.length) : withoutName ? 'FLUJO' : nameOf(first);
  return {
    tell: {
      topic: [tag, ...close].join(' '),
      isUrgent: true,
      message: {
        web_push: 8030,
        notification: {
          title, body, tag, silent: !sound, app_badge: String(now.waiting),
          navigate: isOne ? addressOf(phone.origin, first) : `${phone.origin}/chat`,
        },
        ...(close.length ? { close } : {}),
        waiting: now.waiting,
      },
      after: { told: withTold(phone.told, fresh), shown: { ...without(phone.shown, close), [tag]: together.map(({ key }) => key) } },
    },
  };
}

/** Several go away with one message: Android allows only a few a day that show nothing. */
function takeBack(phone: Phone, now: NewsNow, settled: readonly string[]): Next {
  if (phone.mustAlwaysShow) return changed(phone, { shown: without(phone.shown, settled) });
  const close = settled.slice(0, TAKEN_BACK_BY_ONE_MESSAGE);
  return {
    tell: {
      topic: close.join(' '), isUrgent: false,
      message: { web_push: 8030, close, waiting: now.waiting },
      after: { told: phone.told, shown: without(phone.shown, close) },
    },
  };
}

/**
 * The next thing to do for a phone, from what is true now. It never looks at what was planned before. `usedUntil`: until
 * when the person counts as using FLUJO; what they have not looked at by then is told.
 */
export function nextFor(phone: Phone, now: NewsNow, usedUntil: number, words: PhoneWords, time: number): Next {
  if (phone.from === undefined) return begin(phone, now, time);
  const news = now.news.filter(isNewFor(phone));
  const settled = settledOn(phone, now);
  const isUsed = usedUntil > time;
  if (news.length && (phone.choices.always || !isUsed)) return tellNews(phone, now, news, words);
  if (settled.length && !isUsed) return takeBack(phone, now, settled);
  return { ...forgetOld(phone, now, time), ...(news.length || settled.length ? { again: usedUntil } : {}) };
}
