import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { noteFileChanged, noteFileOfAnswer, UnchangedAnswers } from '@/utils/unchangedAnswer';
import { waitUntil } from '../helpers/waitFor';

let folder: string;
const file = (name = 'said') => path.join(folder, name);
const answers = new UnchangedAnswers<string>();
const read = jest.fn(async () => {
  noteFileOfAnswer(file());
  noteFileOfAnswer(file('missing'));
  return fs.readFile(file(), 'utf8');
});
const longAgo = new Date(Date.now() - 60_000);
/** The file is old enough that a change would show. */
const settle = () => waitUntil(async () => Date.now() - (await fs.stat(file())).ctimeMs > 60);
const ask = () => answers.ask('said', read);
const know = async () => { await settle(); await ask(); await ask(); read.mockClear(); };

beforeEach(async () => {
  folder = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-answer-'));
  await fs.writeFile(file(), 'one');
  read.mockClear();
});
afterEach(() => fs.rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

it('stands while none of its files changes, and counts again with each of them', async () => {
  await know();
  expect(await ask()).toBe('one');
  expect(read).not.toHaveBeenCalled();
  await fs.writeFile(file(), 'two');
  expect(await ask()).toBe('two');
  await know();
  await fs.writeFile(file('missing'), 'now there');
  await ask();
  expect(read).toHaveBeenCalledTimes(1);
});

it('is read again when a file of the same size and time took the place of the other', async () => {
  await fs.utimes(file(), longAgo, longAgo);
  await know();
  await fs.writeFile(file('other'), 'two');
  await fs.utimes(file('other'), longAgo, longAgo);
  await fs.rename(file('other'), file());
  expect(await ask()).toBe('two');
});

it('does not count on a file that has just been written', async () => {
  await fs.writeFile(file(), 'new');
  const { isWhole } = await answers.read('young', read);
  expect(isWhole).toBe(false);
  expect(await answers.standing('young')).toBeUndefined();
});

it('is looked at once under one lock, unless this FLUJO changed one of its files', async () => {
  const lock = {};
  await know();
  expect(await answers.standing('said', lock)).toMatchObject({ answer: 'one' });
  const looks = jest.spyOn(fs, 'lstat');
  expect(await answers.standing('said', lock)).toMatchObject({ answer: 'one' });
  expect(looks).not.toHaveBeenCalled();
  looks.mockRestore();
  await fs.writeFile(file(), 'two');
  noteFileChanged(folder);
  expect(await answers.standing('said', lock)).toBeUndefined();
});

it('does not stand when its files cannot be looked at just now, also for the next one under the same lock', async () => {
  const lock = {};
  await know();
  const looks = jest.spyOn(fs, 'lstat').mockRejectedValue(Object.assign(new Error('denied'), { code: 'EPERM' }));
  expect(await answers.standing('said', lock)).toBeUndefined();
  expect(await answers.standing('said', lock)).toBeUndefined();
  expect(await answers.read('said', read)).toEqual({ answer: 'one', isWhole: false });
  looks.mockRestore();
  await know();
  expect(await answers.standing('said', lock)).toMatchObject({ answer: 'one' });
});

it('counts on files from a time to come, after the clock was set back', async () => {
  await ask();
  const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.now() - 3_600_000);
  expect((await answers.read('said', read)).isWhole).toBe(true);
  clock.mockRestore();
});
