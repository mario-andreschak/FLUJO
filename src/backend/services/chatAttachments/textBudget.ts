import { setImmediate as nextTurn } from 'node:timers/promises';

/** Give other requests a turn on the event loop between chunks of parsing. */
export function yieldToEventLoop(): Promise<void> {
  return nextTurn();
}

/** Where the whole text goes once it is longer than the message can carry. */
export interface TextStore {
  write(text: string): void;
  /** Resolves when more may be written, and fails when the text cannot be stored. */
  settled(): Promise<void>;
}

/**
 * Collects extracted text up to a character limit. With a store the text goes
 * on there, whole, and only its start stays in memory; without one it ends at
 * the limit.
 */
export class TextBudget {
  private readonly start: string[] = [];
  private startLength = 0;
  private spaces = '';
  private held = 0;
  private unsettled = 0;
  /** Characters of the whole text so far. */
  length = 0;
  /** No more text is taken. */
  full = false;
  /** Something of the document is missing in the text. */
  cut = false;

  /** The most that may wait in memory at a time. */
  readonly maxHeld: number;

  constructor(private readonly options: { maxCharacters: number; maxHeldCharacters?: number; store?: TextStore }) {
    this.maxHeld = options.maxHeldCharacters ?? Infinity;
  }

  /** How much text is of use in one piece. */
  get room(): number {
    return this.options.store ? this.maxHeld : Math.min(this.maxHeld, this.options.maxCharacters - this.length);
  }

  /** Counts what was read and is not written yet; false when that outgrows the memory, and reading has to stop. */
  hold(characters: number): boolean {
    this.held += characters;
    if (this.held <= this.maxHeld) return true;
    this.cut = true;
    return false;
  }

  /** Returns false once no more text is taken, so callers can stop reading. */
  push(text: string): boolean {
    this.held = 0;
    this.unsettled += text.length;
    if (this.unsettled > this.maxHeld) this.full = this.cut = true;
    if (this.full) return false;
    const joined = (this.spaces + text).replace(/\n{3,}/g, '\n\n');
    const end = joined.trimEnd().length;
    const body = this.length ? joined.slice(0, end) : joined.slice(0, end).trimStart();
    this.spaces = this.length || body ? joined.slice(end) : '';
    if (body) this.add(body);
    return !this.full;
  }

  private add(text: string): void {
    const { maxCharacters, store } = this.options;
    const before = this.length;
    this.length += text.length;
    if (this.length > maxCharacters) {
      if (store) store.write(before <= maxCharacters ? this.start.join('') + text : text);
      else this.full = this.cut = true;
    }
    const room = maxCharacters - this.startLength;
    if (room <= 0) return;
    this.start.push(text.slice(0, room));
    this.startLength += Math.min(room, text.length);
  }

  /** Lets other work run and the store catch up. */
  async settled(): Promise<void> {
    await yieldToEventLoop();
    await this.options.store?.settled();
    this.unsettled = 0;
  }

  /** The text, up to the limit. */
  toString(): string {
    return this.start.join('').trimEnd();
  }
}

export type XmlToken =
  | { kind: 'open'; name: string; attrs: Record<string, string>; selfClosing: boolean }
  | { kind: 'close'; name: string }
  | { kind: 'text'; text: string };

const ENTITY = /&(?:(lt|gt|amp|quot|apos)|#(\d+)|#x([0-9a-f]+));/gi;
const NAMED: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

export function decodeXmlEntities(value: string): string {
  if (!value.includes('&')) return value;
  return value.replace(ENTITY, (match, named: string | undefined, decimal: string | undefined, hex: string | undefined) => {
    if (named) return NAMED[named.toLowerCase()] ?? match;
    const codePoint = decimal ? Number(decimal) : parseInt(hex ?? '', 16);
    return Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : match;
  });
}

/** `w:t` and `t` both become `t`: prefixes are conventions, not guarantees. */
function localName(name: string): string {
  const colon = name.indexOf(':');
  return colon >= 0 ? name.slice(colon + 1) : name;
}

const isSpace = (code: number) => code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;

function skipSpace(source: string, from: number): number {
  let index = from;
  while (index < source.length && isSpace(source.charCodeAt(index))) index++;
  return index;
}

function parseAttributes(source: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (let index = skipSpace(source, 0); index < source.length; index = skipSpace(source, index)) {
    const nameStart = index;
    while (index < source.length && !isSpace(source.charCodeAt(index)) && source[index] !== '=') index++;
    const name = source.slice(nameStart, index);
    index = skipSpace(source, index);
    if (!name || source[index] !== '=') break;
    index = skipSpace(source, index + 1);
    const quote = source[index];
    const end = quote === '"' || quote === "'" ? source.indexOf(quote, index + 1) : -1;
    if (end < 0) break;
    attrs[localName(name)] = decodeXmlEntities(source.slice(index + 1, end));
    index = end + 1;
  }
  return attrs;
}

/** The `>` that ends the tag starting before `from`, skipping quoted attribute values; -1 when cut off. */
function tagEnd(xml: string, from: number): number {
  for (let index = from; index < xml.length; index++) {
    const code = xml.charCodeAt(index);
    if (code === 0x3e) return index;
    if (code === 0x22 || code === 0x27) {
      index = xml.indexOf(code === 0x22 ? '"' : "'", index + 1);
      if (index < 0) return -1;
    }
  }
  return -1;
}

function tagToken(body: string): XmlToken | undefined {
  if (body.startsWith('/')) {
    const name = body.slice(1).trim().split(/\s+/)[0];
    return name ? { kind: 'close', name: localName(name) } : undefined;
  }
  const trimmed = body.trimEnd();
  const selfClosing = trimmed.endsWith('/');
  const inner = selfClosing ? trimmed.slice(0, -1) : trimmed;
  let nameEnd = 0;
  while (nameEnd < inner.length && !isSpace(inner.charCodeAt(nameEnd))) nameEnd++;
  const name = inner.slice(0, nameEnd);
  return name ? { kind: 'open', name: localName(name), attrs: parseAttributes(inner.slice(nameEnd)), selfClosing } : undefined;
}

/** The token that starts at `index`; undefined when its end has not arrived yet. */
function nextToken(xml: string, index: number, last: boolean): { next: number; token?: XmlToken } | undefined {
  const upTo = (end: string, from: number) => {
    const at = xml.indexOf(end, from);
    return at < 0 ? undefined : { next: at + end.length };
  };
  if (xml.charCodeAt(index) !== 0x3c) {
    const tag = xml.indexOf('<', index);
    let next = tag < 0 ? xml.length : tag;
    if (tag < 0 && !last) {
      const entity = xml.lastIndexOf('&');
      if (entity >= Math.max(index, xml.length - LONGEST_ENTITY)) next = entity;
      if (next === index) return undefined;
    }
    return { next, token: { kind: 'text', text: decodeXmlEntities(xml.slice(index, next)) } };
  }
  if (xml.startsWith('<!--', index)) return upTo('-->', index + 4);
  if (xml.startsWith('<![CDATA[', index)) {
    const end = upTo(']]>', index + 9);
    return end && { ...end, token: { kind: 'text', text: xml.slice(index + 9, end.next - 3) } };
  }
  if (xml.startsWith('<?', index)) return upTo('?>', index + 2);
  if (xml.startsWith('<!', index)) return upTo('>', index + 2);
  const end = tagEnd(xml, index + 1);
  return end < 0 ? undefined : { next: end + 1, token: tagToken(xml.slice(index + 1, end)) };
}

/** `&#x10FFFF;` and some room for leading zeros. */
const LONGEST_ENTITY = 16;

/**
 * Walk the machine-written XML inside Office and OpenDocument files, whole or
 * in pieces as they arrive. Element and attribute names arrive without their
 * namespace prefix, and a long text may arrive in several tokens. The visitor
 * returns `false` to stop early. A cut-off tail is ignored, except text, which
 * is kept. The XML is scanned by hand: a regular expression over one very long
 * text run or value overflowed the engine's stack.
 */
export async function walkXml(
  source: string | AsyncIterable<string>,
  visit: (token: XmlToken) => boolean | void,
  tokensPerTurn = 20_000,
): Promise<void> {
  let count = 0;
  let xml = '';
  let wanted = 0;
  const walk = async (last: boolean): Promise<boolean> => {
    let index = 0;
    while (index < xml.length) {
      const found = nextToken(xml, index, last);
      if (!found) break;
      index = found.next;
      const { token } = found;
      if (token) {
        if (visit(token) === false) return false;
        if (token.kind === 'open' && token.selfClosing && visit({ kind: 'close', name: token.name }) === false) return false;
      }
      if (++count % tokensPerTurn === 0) await yieldToEventLoop();
    }
    xml = xml.slice(index);
    // One very long tag is looked at again only after it has doubled.
    wanted = xml.length * 2;
    return true;
  };
  for await (const piece of typeof source === 'string' ? [source] : source) {
    xml += piece;
    if (xml.length >= wanted && !await walk(false)) return;
  }
  await walk(true);
}
