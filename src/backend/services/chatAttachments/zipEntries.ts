import { Readable } from 'node:stream';
import JSZip from 'jszip';
import { walkXml, type TextBudget, type XmlToken } from './textBudget';

export async function openZip(bytes: Uint8Array): Promise<JSZip> {
  return JSZip.loadAsync(bytes, { createFolders: false });
}

/**
 * One entry, piece by piece as it is unpacked. A tiny compressed entry can
 * unpack to gigabytes, so nothing is unpacked before the reader asks for it.
 */
export async function* unpacked(file: JSZip.JSZipObject): AsyncGenerator<Buffer> {
  yield* new Readable().wrap(file.nodeStream('nodebuffer')) as AsyncIterable<Buffer>;
}

/** Everything of `source`, or undefined when it is larger than `maxBytes`. */
export async function collect(source: AsyncIterable<Buffer>, maxBytes: number): Promise<Buffer | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of source) {
    size += chunk.length;
    if (size > maxBytes) return undefined;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

async function* partText(file: JSZip.JSZipObject, out: TextBudget): AsyncGenerator<string> {
  const decoder = new TextDecoder('utf-8');
  for await (const bytes of unpacked(file)) {
    const text = decoder.decode(bytes, { stream: true });
    if (!out.hold(text.length)) return;
    yield text;
    await out.settled();
  }
  yield decoder.decode();
}

/** Walks one XML part while it is unpacked, however large it is. False: there is no such part. */
export async function walkPart(
  zip: JSZip,
  path: string,
  out: TextBudget,
  visit: (token: XmlToken) => boolean | void,
): Promise<boolean> {
  const file = zip.file(path);
  if (!file) return false;
  await walkXml(partText(file, out), visit);
  return true;
}

/** Resolve a relationship target ("../slides/slide1.xml", "/xl/sheet.xml") against its source part. */
export function resolvePartPath(fromPart: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const base = fromPart.split('/').slice(0, -1);
  for (const segment of target.split('/')) {
    if (segment === '..') base.pop();
    else if (segment && segment !== '.') base.push(segment);
  }
  return base.join('/');
}

/** Relationship id to target part, from the `_rels/<part>.rels` file next to a part. */
export async function readRelationships(
  zip: JSZip,
  part: string,
  out: TextBudget,
): Promise<Map<string, { target: string; type: string }>> {
  const slash = part.lastIndexOf('/');
  const relsPath = `${part.slice(0, slash + 1)}_rels/${part.slice(slash + 1)}.rels`;
  const relationships = new Map<string, { target: string; type: string }>();
  await walkPart(zip, relsPath, out, token => {
    if (token.kind !== 'open' || token.name !== 'Relationship') return;
    const { attrs } = token;
    if (attrs.Id && attrs.Target && attrs.TargetMode !== 'External') {
      relationships.set(attrs.Id, { target: resolvePartPath(part, attrs.Target), type: attrs.Type ?? '' });
    }
  });
  return relationships;
}
