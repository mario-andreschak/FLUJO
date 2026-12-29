import { afterFilesBack, carriesFilesOf, isAllBack, withChangedFiles, withoutWayBack } from '@/shared/utils/changedFilesInTalk';
import { countOfFiles, withFiles } from '@/shared/utils/talkTurns';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ChangedFileInTalk } from '@/shared/types/earlierFiles';

const change = (path: string, status: string, call: number, facts: Partial<ChangedFileInTalk> = {}): ChangedFileInTalk => ({ path, file: `/work/${path}`, status, call, ...facts });
const message = (facts: Partial<FlujoChatMessage> = {}) => ({ id: 'm', role: 'assistant', content: '', timestamp: 1, ...facts }) as FlujoChatMessage;
const endOf = (...changes: ChangedFileInTalk[]) => withFiles([], changes).map(({ path, status, from, calls, back }) => [path, status, ...(from ? [from] : []), ...(calls ?? []), ...(back ? ['back'] : [])]);

it('puts what a tool changed at the message that called it, and what a helper changed at the newest one of the talk', () => {
  const asking = message({ tool_calls: [{ id: 'write', type: 'function', function: { name: 'write_file', arguments: '{}' } }] });
  expect([asking, message(), message({ depth: 1 })].map(carriesFilesOf('write'))).toEqual([true, false, false]);
  expect([asking, message(), message({ depth: 1 })].map(carriesFilesOf(undefined))).toEqual([true, true, false]);
});

it('replaces what a program that went on had changed so far, and adds what another call changed', () => {
  const first = withChangedFiles(message(), [change('a.ts', 'A', 1)]);
  const again = withChangedFiles(first, [change('a.ts', 'A', 1), change('b.ts', 'A', 1)]);
  expect(withChangedFiles(again, [change('a.ts', 'M', 2)]).changedFiles?.map(({ path, call }) => [path, call])).toEqual([['a.ts', 1], ['b.ts', 1], ['a.ts', 2]]);
});

it('says what a turn made of a file in the end', () => {
  expect(endOf(change('new.ts', 'A', 1), change('new.ts', 'M', 2))).toEqual([['new.ts', 'A', 1, 2]]);
  expect(endOf(change('gone.ts', 'A', 1), change('gone.ts', 'D', 2))).toEqual([]);
  expect(endOf(change('again.ts', 'D', 1), change('again.ts', 'A', 2))).toEqual([['again.ts', 'M', 1, 2]]);
  expect(endOf(change('c.ts', 'R', 1, { from: 'a.ts' }), change('c.ts', 'M', 2))).toEqual([['c.ts', 'R', 'a.ts', 1, 2]]);
  expect(endOf(change('a.ts', 'M', 1), change('b.ts', 'R', 2, { from: 'a.ts' }))).toEqual([['b.ts', 'R', 'a.ts', 1, 2]]);
});

it('counts the files it does not name, as long as they are not all back', () => {
  const talk = message({ changedFiles: [change('a.ts', 'D', 1, { others: { count: 2 } }), change('a.ts', 'A', 2)] });
  const count = (of: FlujoChatMessage) => countOfFiles(withFiles([], of.changedFiles));
  const all = ['/work/a.ts', '/work/b.ts', '/work/c.ts'];
  expect(count(talk)).toBe(3);
  expect(count(afterFilesBack(talk, { files: all.slice(0, 2), calls: [1, 2], by: 9 }))).toBe(2);
  const taken = afterFilesBack(talk, { files: all, calls: [1, 2], by: 9 });
  expect(count(taken)).toBe(0);
  expect(count(afterFilesBack(taken, { files: all, calls: [9], by: 10 }))).toBe(3);
});

it('tells in another chat what was done, without what takes it back here', () => {
  expect(withoutWayBack(message({ changedFiles: [change('b.ts', 'R', 1, { from: 'a.ts', back: 9 })] })).changedFiles).toEqual([{ path: 'b.ts', status: 'R', from: 'a.ts', back: 9 }]);
});

it('has everything back as soon as only files are left that stay without being named', () => {
  const talk = message({ changedFiles: [change('a.ts', 'M', 1), change('b.ts', 'A', 2), change('c.ts', 'A', 2, { others: { count: 2 } })] });
  const files = ['/work/a.ts', '/work/c.ts', '/work/d.ts'];
  const marks = (of: FlujoChatMessage) => of.changedFiles!.map(({ back }) => back);
  const some = afterFilesBack(talk, { files, calls: [1, 2], by: 9 });
  expect([isAllBack(talk.changedFiles!), isAllBack(some.changedFiles!)]).toEqual([false, false]);

  const taken = afterFilesBack(talk, { files, calls: [1, 2], by: 9, left: { files: ['/work/b.ts', '/work/e.ts'], calls: [1, 2] } });
  expect([isAllBack(taken.changedFiles!), marks(taken), countOfFiles(withFiles([], taken.changedFiles))]).toEqual([true, [9, undefined, 9], 2]);

  expect(afterFilesBack(taken, { files, calls: [9], by: 11 }).changedFiles).toEqual(talk.changedFiles);

  const rest = afterFilesBack(taken, { files: ['/work/b.ts', '/work/e.ts'], calls: [2], by: 9 });
  expect([isAllBack(rest.changedFiles!), marks(rest), countOfFiles(withFiles([], rest.changedFiles))]).toEqual([true, [9, 9, 9], 0]);
  expect(afterFilesBack(rest, { files: [...files, '/work/b.ts', '/work/e.ts'], calls: [9], by: 12 }).changedFiles).toEqual(talk.changedFiles);
});

it('counts the files it does not name also when some of them stayed', () => {
  const talk = message({ changedFiles: [change('a.ts', 'A', 1, { others: { count: 3 } })] });
  const taken = afterFilesBack(talk, { files: ['/work/a.ts', '/work/b.ts'], calls: [1], by: 9, left: { files: ['/work/c.ts', '/work/d.ts'], calls: [1] } });
  expect(countOfFiles(withFiles([], taken.changedFiles))).toBe(2);
  expect(countOfFiles(withFiles([], afterFilesBack(taken, { files: ['/work/c.ts', '/work/d.ts'], calls: [1], by: 9 }).changedFiles))).toBe(0);
});

it('marks only the changes that were taken back, and gives them back when the person keeps them after all', () => {
  const talk = message({ changedFiles: [change('a.ts', 'M', 1), change('b.ts', 'M', 1), change('a.ts', 'M', 2)] });
  const marks = (of: FlujoChatMessage) => of.changedFiles?.map(({ back }) => back);
  const taken = afterFilesBack(talk, { files: ['/work/a.ts'], calls: [1, 2], by: 9 });
  expect(marks(taken)).toEqual([9, undefined, 9]);
  expect(marks(afterFilesBack(taken, { files: ['/work/a.ts'], calls: [9], by: 10 }))).toEqual([undefined, undefined, undefined]);
  expect(afterFilesBack(talk, { files: ['/work/c.ts'], calls: [1], by: 9 })).toBe(talk);
  expect(endOf(...taken.changedFiles!)).toEqual([['b.ts', 'M', 1], ['a.ts', 'M', 1, 2, 'back']]);
});
