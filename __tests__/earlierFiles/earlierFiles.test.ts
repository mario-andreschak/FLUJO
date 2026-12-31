/**
 * FLUJO keeps how files were before a tool changes them, and brings them back: through the real way of a call and the
 * real tools of FLUJO's own apps, in an ordinary folder without git. Only the processes of the apps are replaced.
 */
jest.mock('@/backend/services/mcp/isolation', () => ({
  ...jest.requireActual('@/backend/services/mcp/isolation'),
  assertMcpIsolationDispatch: jest.fn(async () => undefined),
}));

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { bringBackFiles, changedFiles, countedFiles, stepsOfFile } from '@/backend/services/earlierFiles/changedFiles';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { flushConversationLog } from '@/backend/execution/flow/conversationLog';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { shownMessages } from '@/backend/execution/flow/shownMessages';
import { proxyCallTool } from '@/backend/services/mcp/proxyForward';
import { isAllBack } from '@/shared/utils/changedFilesInTalk';
import { withFiles } from '@/shared/utils/talkTurns';
import type { FileChange } from '@/shared/types/earlierFiles';
import { itWithRealShell } from '../helpers/childProcessCapability';
import { addApp, chatInFolder, restartKeepingFiles, startApps, type ChatInFolder } from '../helpers/chatInFolder';
import { keepLogsNextToChats, newChat, restartFlujo, addAndSave, says } from '../helpers/chatOnDisk';
import { changesOf } from '../helpers/changedFile';
import { holdFile } from '../helpers/heldFile';
import { waitUntil } from '../helpers/waitFor';

startApps();
beforeAll(keepLogsNextToChats);

let count = 0;
let chat: ChatInFolder;
beforeEach(async () => {
  chat = await chatInFolder(`files-${count += 1}`);
  await chat.write('Notiz.txt', 'Kerzen Meyer, 40 EUR\n');
  await chat.write('R-1001.pdf', Buffer.from([0x25, 0x50, 0x44, 0x46, 0, 1, 2, 3]));
  await chat.write('Fotos/Laden.jpg', Buffer.alloc(300 * 1024, 7));
});
afterEach(() => fs.rm(path.dirname(chat.folder), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const listed = async (selection: Parameters<typeof changedFiles>[0] = { chat: chat.id }) =>
  Object.fromEntries((await changedFiles(selection)).files.map(({ shown, kind }) => [shown, kind]));
const fileOf = async (name: string): Promise<FileChange> => (await countedFiles({ chat: chat.id })).files.find(({ shown }) => shown === name)!;
const back = async (...names: string[]) => (await bringBackFiles({ chat: chat.id }, { chat: chat.id, paths: names.map(chat.at) })).files.map(({ outcome }) => outcome);
/** What stands at the end of the turn in the talk. */
const talkFiles = async () => {
  await flushConversationLog(chat.id);
  return withFiles([], (await shownMessages(getConversationStates().get(chat.id)!)).flatMap(({ changedFiles: files }) => files ?? []));
};

describe('a chat in an ordinary folder', () => {
  it('lists what its tools wrote, overwrote, moved and deleted, and brings each file back', async () => {
    await chat.calls('filesystem', 'write_file', { path: 'Offene-Rechnungen.txt', content: 'Strom, 142,30 EUR\n' });
    await chat.calls('filesystem', 'write_file', { path: 'Notiz.txt', content: 'überschrieben\n', overwrite: true });
    await chat.calls('filesystem', 'move', { source: 'Fotos/Laden.jpg', destination: 'Laden 2026.jpg' });
    await chat.calls('filesystem', 'delete', { path: 'R-1001.pdf' });

    expect(await listed()).toEqual({ 'Offene-Rechnungen.txt': 'new', 'Notiz.txt': 'changed', 'Laden 2026.jpg': 'moved', 'R-1001.pdf': 'deleted' });
    expect(await fileOf('Laden 2026.jpg')).toMatchObject({ from: 'Fotos/Laden.jpg', canComeBack: true });
    expect(await fileOf('Notiz.txt')).toMatchObject({ added: 1, removed: 1 });
    expect((await talkFiles()).map(({ path: name, status }) => [name, status])).toEqual([
      ['Offene-Rechnungen.txt', 'A'], ['Notiz.txt', 'M'], ['Laden 2026.jpg', 'R'], ['R-1001.pdf', 'D'],
    ]);

    expect(await back('R-1001.pdf')).toEqual(['back']);
    expect((await fs.readFile(chat.at('R-1001.pdf'))).length).toBe(8);
    expect(await back('Laden 2026.jpg', 'Notiz.txt', 'Offene-Rechnungen.txt')).toEqual(expect.arrayContaining(['back', 'back', 'back']));
    expect(await chat.read('Notiz.txt')).toBe('Kerzen Meyer, 40 EUR\n');
    expect((await fs.stat(chat.at('Fotos/Laden.jpg'))).size).toBe(300 * 1024);
    expect(await chat.read('Offene-Rechnungen.txt')).toBeUndefined();
    expect(await listed()).toEqual({});
  });

  it('shows what every step made of a file, and takes back a taking back', async () => {
    await chat.calls('filesystem', 'write_file', { path: 'Notiz.txt', content: 'eins\n', overwrite: true });
    await chat.calls('filesystem', 'edit_file', { path: 'Notiz.txt', edits: [{ oldText: 'eins', newText: 'zwei' }] });
    const steps = await stepsOfFile({ chat: chat.id }, chat.at('Notiz.txt'));
    expect(steps.map(({ lines }) => lines.filter(({ kind }) => kind !== 'same').map(({ kind, text }) => `${kind} ${text}`))).toEqual([
      ['removed eins', 'added zwei'], ['removed Kerzen Meyer, 40 EUR', 'added eins'],
    ]);

    const undone = await bringBackFiles({ chat: chat.id }, { chat: chat.id, paths: [chat.at('Notiz.txt')] });
    expect(await chat.read('Notiz.txt')).toBe('Kerzen Meyer, 40 EUR\n');
    expect(await talkFiles()).toMatchObject([{ path: 'Notiz.txt', back: undone.id }]);
    await bringBackFiles({ chat: chat.id, calls: [undone.id] }, { chat: chat.id });
    expect(await chat.read('Notiz.txt')).toBe('zwei\n');
    expect((await talkFiles())[0]).not.toHaveProperty('back');
  });

  it('names the step only where several steps of an agent speak, as the talk does', async () => {
    chat.state.answer = { by: { kind: 'agent', id: 'agent', name: 'Buchhaltung', steps: { check: 'Prüfen' }, ais: [], apps: [], level: 'matters' } };
    await chat.calls('filesystem', 'write_file', { path: 'Notiz.txt', content: 'eins\n' }, chat.id, 'check');
    await chat.calls('filesystem', 'write_file', { path: 'Notiz.txt', content: 'zwei\n' }, chat.id, '9037be3e-dfae-4d89-bbc3-78b113c15397');
    expect((await stepsOfFile({ chat: chat.id }, chat.at('Notiz.txt'))).map(({ node }) => node)).toEqual([undefined, 'Prüfen']);
  });

  it('compares the lines of texts only, whatever a file is made of', async () => {
    await chat.write('Angebot.pdf', '%PDF-1.4\n1 0 obj\n');
    await chat.write('Von Windows.txt', Buffer.from('\uFEFFStrom\r\n', 'utf16le'));
    for (const name of ['Angebot.pdf', 'Von Windows.txt']) await chat.calls('filesystem', 'delete', { path: name });
    expect((await stepsOfFile({ chat: chat.id }, chat.at('Angebot.pdf')))[0]).toMatchObject({ noLines: 'binary', lines: [] });
    expect((await stepsOfFile({ chat: chat.id }, chat.at('Von Windows.txt')))[0].lines.map(({ text }) => text.trim())).toEqual(['Strom']);
    expect(await fileOf('Angebot.pdf')).not.toHaveProperty('removed');
  });

  it('does all of it after a restart too', async () => {
    await chat.calls('filesystem', 'delete', { path: 'R-1001.pdf' });
    await flushConversationLog(chat.id);
    await restartKeepingFiles();
    await restartFlujo(chat.id);
    await loadConversationState(chat.id);
    expect(await listed()).toEqual({ 'R-1001.pdf': 'deleted' });
    expect(await back('R-1001.pdf')).toEqual(['back']);
    expect((await fs.stat(chat.at('R-1001.pdf'))).size).toBe(8);
  });

  it('keeps both when the person changed a file since, and says what else could not come back', async () => {
    await chat.calls('filesystem', 'write_file', { path: 'Notiz.txt', content: 'von der KI\n', overwrite: true });
    await chat.calls('filesystem', 'write_file', { path: 'Neu.txt', content: 'von der KI\n' });
    await chat.write('Notiz.txt', 'von Lena\n');
    await chat.write('Neu.txt', 'von Lena ergänzt\n');
    expect(await fileOf('Notiz.txt')).toMatchObject({ isChangedSince: true });
    const { files } = await bringBackFiles({ chat: chat.id }, { chat: chat.id });
    const outcomes = Object.fromEntries(files.map(file => [file.shown, file]));
    expect(outcomes['Neu.txt'].outcome).toBe('stays');
    expect(outcomes['Notiz.txt']).toMatchObject({ outcome: 'beside', beside: expect.stringMatching(/^Notiz \(\d{4}-\d\d-\d\d \d\d\.\d\d\)\.txt$/) });
    expect([await chat.read('Notiz.txt'), await chat.read(outcomes['Notiz.txt'].beside!)]).toEqual(['von Lena\n', 'Kerzen Meyer, 40 EUR\n']);
  });

  it('makes no copy when somebody presses twice', async () => {
    await chat.calls('filesystem', 'write_file', { path: 'Notiz.txt', content: 'von der KI\n', overwrite: true });
    const [{ calls }] = await talkFiles();
    for (let press = 0; press < 2; press += 1) {
      const { files } = await bringBackFiles({ chat: chat.id, calls: calls! }, { chat: chat.id, paths: [chat.at('Notiz.txt')] });
      expect(files.map(({ outcome }) => outcome)).toEqual(['back']);
    }
    expect((await fs.readdir(chat.folder)).sort()).toEqual(['Fotos', 'Notiz.txt', 'R-1001.pdf']);
  });

  it('names a file another program holds, and another try does only that one', async () => {
    await chat.write('offen/a.txt', 'meins\n');
    await chat.calls('filesystem', 'write_file', { path: 'offen/a.txt', content: 'von der KI\n', overwrite: true });
    await chat.calls('filesystem', 'write_file', { path: 'Notiz.txt', content: 'von der KI\n', overwrite: true });
    const letGo = await holdFile(chat.at('offen/a.txt'));
    const first = await bringBackFiles({ chat: chat.id }, { chat: chat.id }).finally(letGo);
    expect(Object.fromEntries(first.files.map(({ shown, outcome }) => [shown, outcome]))).toEqual({ 'offen/a.txt': 'held', 'Notiz.txt': 'back' });
    await bringBackFiles({ chat: chat.id }, { chat: chat.id, paths: [chat.at('offen/a.txt')], again: first.id });
    expect(await chat.read('offen/a.txt')).toBe('meins\n');
  });
});

describe('a command', () => {
  itWithRealShell('that names what it deletes loses nothing, with a whole folder and its git history too', async () => {
    await chat.write('Projekt/.git/HEAD', 'ref: refs/heads/main\n');
    await chat.write('Projekt/.git/objects/ab/cd', 'x');
    await chat.write('Projekt/src/a.ts', 'export {};\n');
    await chat.write('Projekt/node_modules/x/index.js', '1');
    await chat.runs(process.platform === 'win32' ? 'rm -Recurse -Force Projekt; rm *.txt' : 'rm -rf Projekt && rm *.txt');
    expect(await listed()).toEqual({ 'Projekt/.git': 'deleted', 'Projekt/src/a.ts': 'deleted', 'Notiz.txt': 'deleted' });
    expect((await changedFiles({ chat: chat.id })).isElsewhere).toBe(false);
    await bringBackFiles({ chat: chat.id }, { chat: chat.id });
    expect([await chat.read('Projekt/.git/objects/ab/cd'), await chat.read('Projekt/src/a.ts'), await chat.read('Notiz.txt')]).toEqual(['x', 'export {};\n', 'Kerzen Meyer, 40 EUR\n']);
  });

  itWithRealShell('that runs a program is noted for everything it changed in the folder', async () => {
    await chat.write('auf.mjs', `import fs from 'node:fs'; fs.mkdirSync('src'); fs.writeFileSync('src/import.ts', 'x'); fs.appendFileSync('Notiz.txt', 'y'); fs.rmSync('R-1001.pdf');`);
    await chat.runs('node auf.mjs');
    expect(await listed()).toEqual({ 'src/import.ts': 'new', 'Notiz.txt': 'changed', 'R-1001.pdf': 'deleted' });
    expect((await changedFiles({ chat: chat.id })).isElsewhere).toBe(true);
    await bringBackFiles({ chat: chat.id }, { chat: chat.id });
    expect((await fs.readdir(chat.folder)).sort()).toEqual(['Fotos', 'Notiz.txt', 'R-1001.pdf', 'auf.mjs']);
    expect(await chat.read('Notiz.txt')).toBe('Kerzen Meyer, 40 EUR\n');
  });

  itWithRealShell('leaves no empty folder behind when what it made is taken back, however deep it lies', async () => {
    await chat.write('auf.mjs', `import fs from 'node:fs'; fs.mkdirSync('neu/tief/leer', { recursive: true }); fs.writeFileSync('neu/tief/a.txt', 'x');`);
    await chat.runs('node auf.mjs');
    expect(await listed()).toEqual({ 'neu/tief/a.txt': 'new', 'neu/tief/leer': 'new' });
    await bringBackFiles({ chat: chat.id }, { chat: chat.id });
    expect((await fs.readdir(chat.folder)).sort()).toEqual(['Fotos', 'Notiz.txt', 'R-1001.pdf', 'auf.mjs']);
  });

  itWithRealShell('that goes on after its call is followed until it ends, and what the person does beside it is left alone', async () => {
    const inTalk = (name: string) => waitUntil(async () => (await talkFiles()).some(({ path: file }) => file === name));
    await chat.write('bau.mjs', `import fs from 'node:fs'; fs.writeFileSync('bau.txt', 'a'); setTimeout(() => fs.writeFileSync('spät.txt', 'b'), 3000);`);
    await chat.calls('bash', 'start', { command: 'node bau.mjs', cwd: chat.folder, detached: true });
    await inTalk('bau.txt');
    expect((await changedFiles({ chat: chat.id })).goesOn).toBe(true);
    await chat.write('Brief.txt', 'von mir\n');
    await inTalk('spät.txt');
    await waitUntil(async () => !(await changedFiles({ chat: chat.id })).goesOn);
    const { files } = await changedFiles({ chat: chat.id });
    expect(Object.fromEntries(files.map(({ shown, isUnsure }) => [shown, isUnsure]))).toEqual({ 'bau.txt': expect.any(Boolean), 'Brief.txt': true, 'spät.txt': true });
    const calls = (await talkFiles()).flatMap(({ calls: made }) => made ?? []);
    const all = await bringBackFiles({ chat: chat.id, calls }, { chat: chat.id });
    expect(Object.fromEntries(all.files.map(({ shown, outcome }) => [shown, outcome]))).toMatchObject({ 'Brief.txt': 'unsure', 'spät.txt': 'unsure' });
    expect([await chat.read('Brief.txt'), await chat.read('spät.txt')]).toEqual(['von mir\n', 'b']);
    expect(await back('spät.txt')).toEqual(['back']);
    expect(await chat.read('spät.txt')).toBeUndefined();
  });
});

itWithRealShell('takes everything of an answer back but what a program did later, and the talk knows that this is all', async () => {
  await chat.calls('filesystem', 'write_file', { path: 'Notiz.txt', content: 'von der KI\n', overwrite: true });
  await chat.calls('bash', 'start', { command: `node -e "const fs=require('fs');const wait=setInterval(()=>{if(fs.existsSync('../late')&&Date.now()-fs.statSync('../late').mtimeMs>200){clearInterval(wait);fs.writeFileSync('spät.txt','b')}},20)"`, cwd: chat.folder, detached: true });
  await fs.writeFile(path.join(path.dirname(chat.folder), 'late'), '');
  await waitUntil(async () => (await talkFiles()).some(({ path: file }) => file === 'spät.txt'));
  const inTalk = await talkFiles();
  const calls = inTalk.flatMap(({ calls: made }) => made!);
  const all = await bringBackFiles({ chat: chat.id, calls }, { chat: chat.id });
  expect(all.files.map(({ shown, outcome }) => [shown, outcome]).sort()).toEqual([['Notiz.txt', 'back'], ['spät.txt', 'unsure']]);
  const taken = await talkFiles();
  expect(taken.map(({ path: file, back: by, leftBy }) => [file, by, leftBy]).sort()).toEqual([['Notiz.txt', all.id, undefined], ['spät.txt', undefined, all.id]]);
  expect(isAllBack(taken)).toBe(true);

  const rest = await bringBackFiles({ chat: chat.id, calls }, { chat: chat.id, paths: [chat.at('spät.txt')], again: all.id });
  expect([rest.id, rest.files.map(({ shown, outcome }) => [shown, outcome])]).toEqual([all.id, [['spät.txt', 'back']]]);
  expect([await chat.read('Notiz.txt'), await chat.read('spät.txt')]).toEqual(['Kerzen Meyer, 40 EUR\n', undefined]);

  await bringBackFiles({ chat: chat.id, calls: [all.id] }, { chat: chat.id });
  expect([await chat.read('Notiz.txt'), await chat.read('spät.txt')]).toEqual(['von der KI\n', 'b']);
  expect(await talkFiles()).toEqual(inTalk);

  const other = await chatInFolder(`${chat.id}-other`);
  await other.calls('filesystem', 'write_file', { path: 'Neu.txt', content: 'von der KI\n' });
  const elsewhere = await bringBackFiles({ chat: other.id }, { chat: other.id, again: all.id });
  await fs.rm(path.dirname(other.folder), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  expect(elsewhere.id).not.toBe(all.id);
});

itWithRealShell('every program that goes on is followed, also when another one of the same caller is at work already', async () => {
  const other = path.join(path.dirname(chat.folder), 'other');
  await fs.mkdir(other);
  const start = (cwd: string, text: string) => chat.calls('bash', 'start', { command: `node -e "${text}"`, cwd, detached: true });
  const wait = (file: string, then: string) => `const fs=require('fs');const wait=setInterval(()=>{if(fs.existsSync('${file}')){clearInterval(wait);${then}}},20)`;
  await start(chat.folder, wait('../both', ''));
  await start(other, wait('../second', `fs.writeFileSync('late.txt','b')`));
  await fs.writeFile(path.join(path.dirname(chat.folder), 'second'), '');
  await waitUntil(() => fs.access(path.join(other, 'late.txt')).then(() => true, () => false));
  expect((await changedFiles({ chat: chat.id })).goesOn).toBe(true);
  await fs.writeFile(path.join(path.dirname(chat.folder), 'both'), '');
  await waitUntil(async () => !(await changedFiles({ chat: chat.id })).goesOn);
  const { files } = await changedFiles({ chat: chat.id });
  expect(files.map(({ path: file }) => file)).toEqual([path.join(other, 'late.txt')]);
});

describe('whatever way a tool is called', () => {
  it('there is one place that asks an app, and it keeps the files before', async () => {
    const all = await fs.readdir(path.join(process.cwd(), 'src'), { recursive: true });
    const texts = await Promise.all(all.filter(name => name.endsWith('.ts')).map(async name => ({
      name: name.split(path.sep).join('/'), text: await fs.readFile(path.join(process.cwd(), 'src', name), 'utf8'),
    })));
    const filesWith = (pattern: RegExp) => texts.filter(({ text }) => pattern.test(text)).map(({ name }) => name).sort();
    expect(filesWith(/\b(client|modernTasks|session)\.callTool\(|method: 'tools\/call'/i)).toEqual(['backend/services/fleet/callAppThere.ts', 'backend/services/mcp/tools.ts']);
    expect(filesWith(/(?<!function )\bcallAppThere\(/)).toEqual(['backend/services/mcp/tools.ts']);
  });

  it('a helper changes files for its chat, which can take them back', async () => {
    const helper = { ...newChat(`${chat.id}-helper`), rootConversationId: chat.id };
    getConversationStates().set(helper.conversationId!, helper as never);
    await addAndSave(helper as never, [says('order')]);
    await chat.calls('filesystem', 'delete', { path: 'R-1001.pdf' }, helper.conversationId);
    expect(await listed()).toEqual({ 'R-1001.pdf': 'deleted' });
    expect(await listed({ chat: helper.conversationId! })).toEqual({ 'R-1001.pdf': 'deleted' });
    expect(await talkFiles()).toMatchObject([{ path: 'R-1001.pdf', status: 'D' }]);
    expect(await back('R-1001.pdf')).toEqual(['back']);
  });

  it('a program outside FLUJO changes files too, and they come back from the settings', async () => {
    const before = (await listed({ apart: true }));
    const answer = await proxyCallTool('filesystem', 'delete', { path: chat.at('Notiz.txt') });
    expect(answer.isError).not.toBe(true);
    expect(Object.keys(await listed({ apart: true }))).toEqual([...Object.keys(before), chat.at('Notiz.txt')]);
    await bringBackFiles({ apart: true }, { paths: [chat.at('Notiz.txt')] });
    expect(await chat.read('Notiz.txt')).toBe('Kerzen Meyer, 40 EUR\n');

    const undone = async () => (await changedFiles({ apart: true })).asBefore.find(file => file.path === chat.at('Notiz.txt'));
    const back = (await undone())?.back;
    expect(back).toEqual(expect.any(Number));
    await bringBackFiles({ calls: [back!] }, {});
    expect(await chat.read('Notiz.txt')).toBeUndefined();
    expect(await undone()).toBeUndefined();
    expect(await listed({ apart: true })).toMatchObject({ [chat.at('Notiz.txt')]: 'deleted' });
    await bringBackFiles({ apart: true }, { paths: [chat.at('Notiz.txt')] });
    expect(await chat.read('Notiz.txt')).toBe('Kerzen Meyer, 40 EUR\n');
  });

  it('an app of somebody else is believed about the files it names, and looked after in the folder of the chat', async () => {
    addApp('others', {
      delete_document: async ({ document }) => { await fs.rm(document as string); await fs.appendFile(chat.at('Fotos/liste.txt'), 'mehr'); },
    });
    await chat.write('../daneben.txt', 'nicht im Ordner\n');
    await chat.calls('others', 'delete_document', { document: chat.at('../daneben.txt') });
    expect(await listed()).toEqual({ [path.resolve(chat.folder, '../daneben.txt')]: 'deleted', 'Fotos/liste.txt': 'new' });
    await bringBackFiles({ chat: chat.id }, { chat: chat.id });
    expect(await chat.read('../daneben.txt')).toBe('nicht im Ordner\n');
  });

  it('an app that runs elsewhere changes nothing here, so nobody claims anything', async () => {
    addApp('cloud', { store: async () => undefined }, 'https://app.example');
    await chat.calls('cloud', 'store', { path: 'Notiz.txt' });
    expect(await changedFiles({ chat: chat.id })).toEqual(changesOf([]));
  });

  it('an app that was started by hand and is reached by an address of this computer is looked after too', async () => {
    addApp('by-hand', { overwrite: async ({ path: file }) => { await fs.writeFile(file as string, 'von der App'); } }, 'http://127.0.0.1:9000/mcp');
    await chat.calls('by-hand', 'overwrite', { path: chat.at('Notiz.txt') });
    expect(await listed()).toEqual({ 'Notiz.txt': 'changed' });
    expect(await back('Notiz.txt')).toEqual(['back']);
    expect(await chat.read('Notiz.txt')).toBe('Kerzen Meyer, 40 EUR\n');
  });
});
