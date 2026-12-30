/** @jest-environment node */
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import {
  MemoryItemSchema, PersonaActivitySchema, PersonaMailboxItemSchema, PersonaSchema, PersonaWorkItemSchema, RoleDefinitionSchema, RoleVersionSchema,
} from '@/shared/types/enduringAgent';

const SCRIPT = pathToFileURL(path.resolve(__dirname, '../../scripts/at-rest-acceptance.mjs')).href;

let folder: string;

beforeAll(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), 'flujo-at-rest-data-'));
  await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', `
    const { seedFinishedWork } = await import(${JSON.stringify(SCRIPT)});
    await seedFinishedWork(${JSON.stringify(folder)}, 0.005);
  `]);
});

afterAll(() => rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

test.each([
  ['role-definitions', RoleDefinitionSchema],
  ['role-versions', RoleVersionSchema],
  ['personas', PersonaSchema],
  ['persona-activities/persona_rest_0000', PersonaActivitySchema],
  ['persona-work-items/persona_rest_0000', PersonaWorkItemSchema],
  ['persona-mailbox/persona_rest_0000', PersonaMailboxItemSchema],
  ['persona-memories/persona_rest_0000', MemoryItemSchema],
])('the finished work FLUJO is watched with can be opened: %s', async (collection, schema) => {
  const saved = path.join(folder, 'workspaces', 'default-workspace', 'db', collection);
  const names = await readdir(saved);
  expect(names).not.toHaveLength(0);
  for (const name of names) {
    const { error } = schema.safeParse(JSON.parse(await readFile(path.join(saved, name), 'utf8')));
    expect(error?.issues ?? []).toEqual([]);
  }
});
