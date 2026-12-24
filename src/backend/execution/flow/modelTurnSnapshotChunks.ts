import { createHash } from 'node:crypto';

const CHUNK_BYTES = 64 * 1024;

/** The text in lines that each hold a small part of it, and at the end what it has to come to. Whoever reads it never needs all of it as one text. */
export async function* inChunks(text: AsyncIterable<string>): AsyncGenerator<string> {
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const part of text) {
    const encoded = Buffer.from(part);
    for (let offset = 0; offset < encoded.length; offset += CHUNK_BYTES) {
      const chunk = encoded.subarray(offset, offset + CHUNK_BYTES);
      bytes += chunk.length;
      hash.update(chunk);
      yield JSON.stringify({ kind: 'chunk', data: chunk.toString('base64') }) + '\n';
    }
  }
  if (bytes) yield JSON.stringify({ kind: 'end', bytes, sha256: hash.digest('hex') }) + '\n';
}
