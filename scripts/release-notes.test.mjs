import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changesForPeople } from '../bin/versions.mjs';
import { notesForPeople } from './release-notes.mjs';

const GENERATED = `## What's Changed
* Tests: the shutdown test uses its own exit hook by @a in https://github.com/x/y/pull/1
* Chat: answers are saved in one step by @a in https://github.com/x/y/pull/2

## New Contributors
* @b made their first contribution in https://github.com/x/y/pull/2`;

test('a release starts with what its pull requests say to the people who use FLUJO, and FLUJO reads the same lines', () => {
  const texts = {
    1: '## How I tested it\n\n* the suite',
    2: '## What is new for you\r\n\r\n<!-- One line for each change -->\r\n- Chats answer faster\r\n* A full disk loses nothing\r\n\r\n## How I tested it\r\n- by hand',
  };
  const notes = notesForPeople(GENERATED, (number) => texts[number]);
  assert.equal(notes, '## What is new for you\n\n* Chats answer faster\n* A full disk loses nothing\n');
  assert.deepEqual(changesForPeople(`${notes}\n${GENERATED}`), ['Chats answer faster', 'A full disk loses nothing']);
});

test('a release without such a part says nothing to people instead of titles about the making of FLUJO', () => {
  assert.equal(notesForPeople(GENERATED, () => ''), '');
  assert.deepEqual(changesForPeople(GENERATED), []);
});
