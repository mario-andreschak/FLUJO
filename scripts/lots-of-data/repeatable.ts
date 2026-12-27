import { AsyncLocalStorage } from 'node:async_hooks';
import nodeCrypto, { createHash } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { getCallSites } from 'node:util';

/** Numbers that come out the same for the same words. */
export class Dice {
  private state: number;

  constructor(...words: Array<string | number>) {
    this.state = createHash('sha256').update(words.join('/')).digest().readUInt32LE(0);
  }

  /** From 0 up to, but not, 1. */
  roll(): number {
    this.state = (this.state + 0x6d2b79f5) | 0;
    let value = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  }

  below(limit: number): number { return Math.floor(this.roll() * limit); }

  between(from: number, to: number): number { return from + this.below(to - from + 1); }

  oneOf<T>(items: readonly T[]): T { return items[this.below(items.length)]; }

  bytes(length: number): Buffer { return Buffer.from(Array.from({ length }, () => this.below(256))); }
}

/** One dice gives another id each time. Many dice do not: there are not enough of them for a very long chat. */
export function idFrom(dice: Dice): ReturnType<typeof nodeCrypto.randomUUID> {
  const bytes = dice.bytes(16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return bytes.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-') as ReturnType<typeof nodeCrypto.randomUUID>;
}

interface Moment {
  at: number;
  start: number;
  /** Each place in the code that asks for ids has dice of its own. */
  places: Map<string, Dice>;
}

const moments = new AsyncLocalStorage<Moment>();
const RealDate = Date;

/**
 * FLUJO also names locks and half-written files at random, and how often depends on how busy the computer is. Those names
 * come from another place in the code than the ids it keeps, so they never change these.
 */
function diceOfThisPlace({ start, places }: Moment): Dice {
  const caller = getCallSites(20).find(({ scriptName }) => scriptName !== __filename && !scriptName.startsWith('node:') && !scriptName.includes('node_modules'));
  const place = caller ? `${path.basename(caller.scriptName)}:${caller.lineNumber}` : '';
  const dice = places.get(place) ?? new Dice(start, place);
  places.set(place, dice);
  return dice;
}

/**
 * Inside `atMoment` the clock stands at the wanted time and new ids come from dice. So the app's own functions,
 * which stamp what they save with "now" and a random id, write the same past every time.
 */
export function takeOverClockAndIds(): void {
  const now = () => moments.getStore()?.at ?? RealDate.now();
  globalThis.Date = new Proxy(RealDate, {
    construct: (target, given, newTarget) => Reflect.construct(target, given.length ? given : [now()], newTarget) as object,
    get: (target, name, receiver) => (name === 'now' ? now : Reflect.get(target, name, receiver) as unknown),
  });
  const { randomUUID, randomBytes } = nodeCrypto;
  const idOf = (moment: Moment) => idFrom(diceOfThisPlace(moment));
  nodeCrypto.randomUUID = (options) => {
    const moment = moments.getStore();
    return moment ? idOf(moment) : randomUUID(options);
  };
  nodeCrypto.randomBytes = ((size: number, done?: (error: Error | null, bytes: Buffer) => void) => {
    const moment = moments.getStore();
    return moment && !done ? diceOfThisPlace(moment).bytes(size) : done ? randomBytes(size, done) : randomBytes(size);
  }) as typeof randomBytes;
  globalThis.crypto.randomUUID = () => nodeCrypto.randomUUID();
  syncBuiltinESMExports();
}

export function atMoment<T>(at: number, dice: Dice, make: () => T): T {
  return moments.run({ at, start: dice.roll(), places: new Map() }, make);
}
