import { setImmediate as nextTurn } from 'node:timers/promises';

/** Give other requests a turn on the event loop between chunks of parsing. */
export function yieldToEventLoop(): Promise<void> {
  return nextTurn();
}

/** Collects extracted text up to a character limit and remembers whether it stopped early. */
export class TextBudget {
  private readonly parts: string[] = [];
  private length = 0;
  full = false;

  constructor(readonly maxCharacters: number) {}

  /** Returns false once the limit is reached, so callers can stop reading. */
  push(text: string): boolean {
    if (this.full) return false;
    const room = this.maxCharacters - this.length;
    if (text.length > room) {
      this.parts.push(text.slice(0, Math.max(0, room)));
      this.length = this.maxCharacters;
      this.full = true;
      return false;
    }
    this.parts.push(text);
    this.length += text.length;
    return true;
  }

  get used(): number {
    return this.length;
  }

  toString(): string {
    return this.parts.join('').replace(/\n{3,}/g, '\n\n').trim();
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

/**
 * Walk the machine-written XML inside Office and OpenDocument files. Element
 * and attribute names arrive without their namespace prefix. The visitor
 * returns `false` to stop early. A cut-off tail (from a size cap) is ignored,
 * except text, which is kept. The XML is scanned by hand: a regular expression
 * over one very long text run or value overflowed the engine's stack.
 */
export async function walkXml(
  xml: string,
  visit: (token: XmlToken) => boolean | void,
  tokensPerTurn = 20_000,
): Promise<void> {
  let count = 0;
  for (let index = 0; index < xml.length;) {
    let token: XmlToken | undefined;
    let next: number;
    if (xml.charCodeAt(index) !== 0x3c) {
      const end = xml.indexOf('<', index);
      next = end < 0 ? xml.length : end;
      token = { kind: 'text', text: decodeXmlEntities(xml.slice(index, next)) };
    } else if (xml.startsWith('<!--', index)) {
      const end = xml.indexOf('-->', index + 4);
      next = end < 0 ? -1 : end + 3;
    } else if (xml.startsWith('<![CDATA[', index)) {
      const end = xml.indexOf(']]>', index + 9);
      next = end < 0 ? -1 : end + 3;
      if (end >= 0) token = { kind: 'text', text: xml.slice(index + 9, end) };
    } else if (xml.startsWith('<?', index)) {
      const end = xml.indexOf('?>', index + 2);
      next = end < 0 ? -1 : end + 2;
    } else if (xml.startsWith('<!', index)) {
      const end = xml.indexOf('>', index + 2);
      next = end < 0 ? -1 : end + 1;
    } else {
      const end = tagEnd(xml, index + 1);
      next = end < 0 ? -1 : end + 1;
      if (end >= 0) token = tagToken(xml.slice(index + 1, end));
    }
    if (next < 0) return;
    index = next;
    if (token) {
      if (visit(token) === false) return;
      if (token.kind === 'open' && token.selfClosing && visit({ kind: 'close', name: token.name }) === false) return;
    }
    if (++count % tokensPerTurn === 0) await yieldToEventLoop();
  }
}
