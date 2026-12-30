import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import JSZip from 'jszip';
import { ZipWriter, type ZipOutput } from '@/backend/utils/zip/zipWriter';
import { openZipInput, openZipOutput } from '@/backend/utils/zip/zipFile';
import { readZipMembers, zipMemberChunks } from '@/backend/utils/zip/zipReader';

const GB = 1024 ** 3;

describe('ZIP files of any size', () => {
  let root: string;
  let archive: string;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(tmpdir(), 'flujo-zip-'));
    archive = path.join(root, 'archive.zip');
  });
  afterEach(() => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

  async function contents(): Promise<Record<string, string>> {
    const input = await openZipInput(archive);
    try {
      const found: Record<string, string> = {};
      for (const member of await readZipMembers(input)) {
        const chunks: Buffer[] = [];
        for await (const chunk of zipMemberChunks(input, member)) chunks.push(chunk);
        found[member.name] = Buffer.concat(chunks).toString('latin1');
      }
      return found;
    } finally { await input.close(); }
  }
  async function write(fill: (zip: ZipWriter) => Promise<unknown>, position = 0) {
    const output = await openZipOutput(archive, position);
    try {
      const zip = new ZipWriter(output);
      await fill(zip);
      await zip.finish();
    } finally { await output.close(); }
  }
  async function* pieces(content: Buffer, size = 100_000) {
    for (let at = 0; at < content.length; at += size) yield content.subarray(at, at + size);
  }

  it('is read by every program that reads small ZIP files', async () => {
    const text = Buffer.from('words that repeat '.repeat(60_000));
    const noise = randomBytes(700_000);
    await write(async zip => {
      await zip.folder('storage');
      await zip.file('storage/größe.json', Buffer.from('{}'));
      await zip.file('storage/text.txt', pieces(text), { size: text.length });
      await zip.file('storage/noise.bin', pieces(noise));
    });
    const zip = await JSZip.loadAsync(await fs.readFile(archive), { checkCRC32: true });
    expect(await zip.file('storage/größe.json')!.async('string')).toBe('{}');
    expect(await zip.file('storage/text.txt')!.async('nodebuffer')).toEqual(text);
    expect(await zip.file('storage/noise.bin')!.async('nodebuffer')).toEqual(noise);
    expect((await fs.stat(archive)).size).toBeLessThan(noise.length + text.length / 10);
    expect(Object.keys(await contents())).toEqual(['storage/', 'storage/größe.json', 'storage/text.txt', 'storage/noise.bin']);
  });

  it('writes where nothing can be changed any more, such as an encrypted stream', async () => {
    const written: Buffer[] = [];
    let position = 0;
    const output: ZipOutput = { get position() { return position; }, async write(bytes) { written.push(bytes); position += bytes.length; } };
    const zip = new ZipWriter(output);
    const noise = randomBytes(700_000);
    await zip.file('known.bin', pieces(noise), { size: noise.length });
    await zip.file('unknown.bin', pieces(noise));
    await zip.finish();
    await fs.writeFile(archive, Buffer.concat(written));
    expect(await contents()).toEqual({ 'known.bin': noise.toString('latin1'), 'unknown.bin': noise.toString('latin1') });
    expect(await (await JSZip.loadAsync(Buffer.concat(written))).file('known.bin')!.async('nodebuffer')).toEqual(noise);
  });

  it('holds more entries than the old format can count', async () => {
    await write(async zip => { for (let index = 0; index < 70_000; index++) await zip.file(`chat-${index}.json`, Buffer.from(String(index))); });
    const input = await openZipInput(archive);
    try {
      const members = await readZipMembers(input);
      expect(members).toHaveLength(70_000);
      const chunks: Buffer[] = [];
      for await (const chunk of zipMemberChunks(input, members[69_999])) chunks.push(chunk);
      expect(Buffer.concat(chunks).toString()).toBe('69999');
    } finally { await input.close(); }
  }, 120_000);

  it('holds a file and positions beyond 4 GB', async () => {
    await fs.writeFile(archive, '');
    const block = Buffer.alloc(1024 ** 2);
    async function* film() { for (let index = 0; index < 4.2 * 1024; index++) yield block; }
    const size = Math.ceil(4.2 * 1024) * block.length;
    await write(async zip => {
      await zip.file('film.bin', film(), { size });
      await zip.file('after.txt', Buffer.from('after the film'));
    }, 5 * GB);
    const input = await openZipInput(archive);
    try {
      const members = await readZipMembers(input);
      expect(members.map(member => [member.name, member.size, member.offset >= 5 * GB])).toEqual([['film.bin', size, true], ['after.txt', 14, true]]);
      let read = 0;
      for await (const chunk of zipMemberChunks(input, members[0])) read += chunk.length;
      expect(read).toBe(size);
    } finally { await input.close(); }
  }, 300_000);

  it('goes on after the last finished entry', async () => {
    const output = await openZipOutput(archive);
    const first = new ZipWriter(output);
    const members = [await first.file('one.txt', Buffer.from('one'))];
    await first.file('two.txt', Buffer.from('half of two'));
    await output.close();

    const again = await openZipOutput(archive, members[0].end);
    const second = new ZipWriter(again, members);
    expect(second.has('one.txt')).toBe(true);
    await second.file('two.txt', Buffer.from('two'));
    await second.finish();
    await again.close();
    expect(await contents()).toEqual({ 'one.txt': 'one', 'two.txt': 'two' });
  });

  it('notices changed content and a cut off file', async () => {
    const noise = randomBytes(2000);
    await write(zip => zip.file('noise.bin', noise));
    const bytes = await fs.readFile(archive);
    const at = bytes.indexOf(noise.subarray(0, 32));
    await fs.writeFile(archive, bytes.fill(bytes[at] ^ 1, at, at + 1));
    await expect(contents()).rejects.toThrow('This ZIP file is damaged or incomplete.');
    await fs.writeFile(archive, bytes.subarray(0, -30));
    await expect(contents()).rejects.toThrow('This ZIP file is damaged or incomplete.');
  });
});
