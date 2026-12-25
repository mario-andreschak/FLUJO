/** @jest-environment node */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { NoExportError, objectsIn, openExport } from '@/backend/services/otherChats/exportFile';
import type { ChatSource, TalkPart } from '@/backend/services/otherChats/types';
import { linesOf, partsOf } from './look';
import { ofChatGpt, ofClaude } from './exports';

let folder: string;
beforeEach(async () => { folder = await fs.mkdtemp(path.join(os.tmpdir(), 'export-file-')); });
afterEach(() => fs.rm(folder, { recursive: true, force: true }));

async function chatsOf(bytes: Buffer | string): Promise<Array<{ source?: ChatSource; parts: TalkPart[] }>> {
  const file = path.join(folder, 'export');
  await fs.writeFile(file, bytes);
  const opened = await openExport(file);
  if (!('chats' in opened)) throw new Error('This is a backup.');
  const chats = [];
  for await (const { source } of opened.chats()) chats.push({ source, parts: source ? await partsOf(source) : [] });
  await opened.close();
  return chats;
}

const zipped = (files: Record<string, string | Buffer>) => {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(files)) zip.file(name, content);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
};

it('takes a list apart wherever its pieces end', async () => {
  const list = [{ a: '}]"\\', b: [{ c: 1 }] }, { d: 'ü{' }];
  const bytes = Buffer.from(JSON.stringify(list, null, 1));
  for (const size of [1, 3, 7, bytes.length]) {
    const objects = [];
    const pieces = async function* () { for (let at = 0; at < bytes.length; at += size) yield bytes.subarray(at, at + size); };
    for await (const object of objectsIn(pieces())) objects.push(JSON.parse(object.toString()));
    expect(objects).toEqual(list);
  }
});

it('reads the export of ChatGPT with the way the person saw last, a tool, a picture and what is hidden left out', async () => {
  const picture = Buffer.from('picture');
  const [{ source, parts }, other] = await chatsOf(await zipped({
    'conversations-000.json': JSON.stringify([ofChatGpt()]),
    'conversations-001.json': JSON.stringify([{ ...ofChatGpt(), conversation_id: 'second', title: 'Second' }]),
    'file-abc123-photo.png': picture, 'user.json': '{}',
  }));
  expect(source).toMatchObject({ app: 'chatgpt', session: 'gpt-1', title: 'A page for the shop', at: 1_700_000_100_000 });
  expect(other.source).toMatchObject({ session: 'second' });
  expect(linesOf(parts)).toEqual([
    'person: Look at this <photo.png>', 'ai: [python]', 'step: 42', 'ai: It is a shop.', 'person: Thanks (plan.pdf)',
  ]);
  expect(parts[3]).toMatchObject({ ai: 'gpt-5' });
});

it('reads the export of Claude with attached texts and steps', async () => {
  const [{ source, parts }] = await chatsOf(JSON.stringify([ofClaude()]));
  expect(source).toMatchObject({ app: 'claude', session: 'claude-1', title: 'Tea' });
  expect(linesOf(parts)).toEqual(['person: What is in it? (cup.png) <list.txt>', 'ai: I look. [search]', 'step: green tea', 'ai: Green tea.']);
});

it('names a chat it does not know, and refuses what is no export', async () => {
  expect((await chatsOf('[{"new":"kind"}]'))[0].source).toBeUndefined();
  await expect(chatsOf(await zipped({ 'readme.txt': 'x' }))).rejects.toThrow(NoExportError);
  await expect(chatsOf(Buffer.from('PK broken'))).rejects.toThrow(NoExportError);
});
