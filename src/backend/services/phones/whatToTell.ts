import type { PhoneMessage } from '@/shared/types/phones';
import type { NewsNow, PhoneNews } from './personNews';
import type { Phone } from './phones';

/** Somebody at a window of FLUJO, as far as the windows said it. */
export interface Use {
  /** When they last touched it. */
  usedAt: number;
  /** Until when they count as being there. */
  until: number;
}

export interface PhoneWords {
  state: Record<PhoneNews['state'], string>;
  several: (count: number) => string;
  trial: string;
}

export interface ToTell {
  message: PhoneMessage;
  tag: string;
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
const NAMES_IN_ONE_MESSAGE = 4;
/** A message has room for 4 kB. */
const LONGEST_NAME = 100;

const short = (name: string): string => [...name].length > LONGEST_NAME ? `${[...name].slice(0, LONGEST_NAME - 1).join('')}…` : name;

const addressOf = (origin: string, { chat, workspace }: PhoneNews): string =>
  `${origin}/chat?${new URLSearchParams({ workspace, conversation: chat })}`;

const isNewFor = ({ from, told }: Phone) => ({ key, at, isElsewhere }: PhoneNews): boolean =>
  at > (told[key] ?? (isElsewhere ? 0 : from ?? 0));

const changed = ({ from, told, shown }: Phone, change: Partial<Knows>): Next => ({ changes: { from, told, shown, ...change } });

const withTold = (told: Phone['told'], news: readonly PhoneNews[]): Phone['told'] =>
  ({ ...told, ...Object.fromEntries(news.map(({ key, at }) => [key, at])) });

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  const { [key]: _gone, ...rest } = record;
  return rest;
}

/** A chat of this FLUJO stands behind its workspace; one on a linked machine does not. */
const isHere = (key: string): boolean => key.includes('/');

/** When a phone asks for messages, everything that is in the chats already is old for it. */
const begin = (phone: Phone, now: NewsNow): Next =>
  changed(phone, { from: now.newestAt, told: withTold(phone.told, now.news.filter(({ isElsewhere }) => isElsewhere)) });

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

function tellNews(phone: Phone, now: NewsNow, fresh: PhoneNews[], words: PhoneWords): Next {
  const stillShown = new Set(phone.shown[SEVERAL]);
  const together = fresh.length === 1 ? fresh
    : [...fresh, ...now.news.filter((news) => stillShown.has(news.key) && !fresh.includes(news))];
  const [first] = together;
  const isOne = together.length === 1;
  const tag = isOne ? first.key : SEVERAL;
  const { withoutName, sound } = phone.choices;
  const lines = together.slice(0, NAMES_IN_ONE_MESSAGE).map(({ title, state }) => `${short(title)}: ${words.state[state]}`);
  const more = together.length - lines.length;
  const body = isOne ? words.state[first.state] : withoutName ? '' : [...lines, ...(more ? [`+${more}`] : [])].join('\n');
  const title = !isOne ? words.several(together.length) : withoutName ? 'FLUJO' : short(first.title);
  return {
    tell: {
      tag,
      isUrgent: true,
      message: {
        web_push: 8030,
        mutable: true,
        notification: {
          title, body, tag, silent: !sound, app_badge: String(now.waiting),
          navigate: isOne ? addressOf(phone.origin, first) : `${phone.origin}/chat`,
        },
        waiting: now.waiting,
      },
      after: { told: withTold(phone.told, fresh), shown: { ...phone.shown, [tag]: together.map(({ key }) => key) } },
    },
  };
}

/** The message about something that was settled meanwhile goes away. */
function takeBack(phone: Phone, now: NewsNow): Next | undefined {
  const current = new Set(now.news.map(({ key }) => key));
  const settled = Object.keys(phone.shown).filter((tag) => !phone.shown[tag].some((key) => current.has(key)));
  if (!settled.length) return undefined;
  if (phone.mustAlwaysShow) return changed(phone, { shown: settled.reduce(without, phone.shown) });
  const [tag] = settled;
  return {
    tell: {
      tag, isUrgent: false,
      message: { web_push: 8030, mutable: true, close: tag, waiting: now.waiting },
      after: { told: phone.told, shown: without(phone.shown, tag) },
    },
  };
}

/** The next thing to do for a phone, from what is true now. It never looks at what was planned before. */
export function nextFor(phone: Phone, now: NewsNow, use: Use, words: PhoneWords, time: number): Next {
  if (phone.from === undefined) return begin(phone, now);
  const news = now.news.filter(isNewFor(phone));
  const mayComeNow = phone.choices.always || use.until <= time;
  const knows = phone.choices.always ? [] : news.filter(({ at, isElsewhere }) => !isElsewhere && at <= use.usedAt);
  if (knows.length) return changed(phone, { told: withTold(phone.told, knows) });
  if (news.length && mayComeNow) return tellNews(phone, now, news, words);
  return takeBack(phone, now) ?? { ...forgetOld(phone, now, time), ...(news.length ? { again: use.until } : {}) };
}
