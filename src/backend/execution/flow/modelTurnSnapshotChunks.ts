const CHUNK_BYTES = 64 * 1024;

/** The text in lines that each hold a small part of it, and at the end how many bytes that has to be. Whoever reads it never needs all of it as one text. */
export async function* inChunks(text: AsyncIterable<string>): AsyncGenerator<string> {
  let bytes = 0;
  for await (const part of text) {
    const encoded = Buffer.from(part);
    for (let offset = 0; offset < encoded.length; offset += CHUNK_BYTES) {
      const chunk = encoded.subarray(offset, offset + CHUNK_BYTES);
      bytes += chunk.length;
      yield JSON.stringify({ kind: 'chunk', data: chunk.toString('base64') }) + '\n';
    }
  }
  if (bytes) yield JSON.stringify({ kind: 'end', bytes }) + '\n';
}
