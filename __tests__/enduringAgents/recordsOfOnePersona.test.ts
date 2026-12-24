/** What is asked about one Persona opens its own records, however many Personas there are. */
import { promises as fs } from 'fs';
import path from 'path';
import { ENDURING_AGENT_COLLECTIONS } from '@/backend/services/enduringAgents/collections';
import { listBehaviorBindings, listBehaviorRevisions } from '@/backend/services/enduringAgents/store';
import { allowanceEntityModels } from '@/backend/services/model/allowance/entities';
import { getWorkspaceDataDir, runWithWorkspace } from '@/utils/workspace';
import { createPersonaFromRole } from './fixtures/personaFactory';

const RECORDS = [ENDURING_AGENT_COLLECTIONS.behaviorBindings, ENDURING_AGENT_COLLECTIONS.behaviorRevisions];
let workspaces = 0;
const inFreshWorkspace = (task: () => Promise<void>) => runWithWorkspace(`one-persona-${process.pid}-${workspaces += 1}`, task);

/** How many records of behaviors `task` opens. */
async function recordsOpenedBy(task: () => Promise<unknown>): Promise<number> {
  const spies = [jest.spyOn(fs, 'open'), jest.spyOn(fs, 'readFile')];
  try {
    await task();
    return spies.flatMap((spy) => spy.mock.calls.map(([file]) => String(file).replace(/\\/g, '/')))
      .filter((file) => RECORDS.some((collection) => file.includes(`/${collection}/`))).length;
  } finally {
    spies.forEach((spy) => spy.mockRestore());
  }
}

const everythingOf = async (personaId: string) => ({ bindings: await listBehaviorBindings(personaId), revisions: await listBehaviorRevisions(personaId) });

it('opens the same records again however many other Personas there are', async () => {
  await inFreshWorkspace(async () => {
    await createPersonaFromRole({ id: 'persona_first', name: 'Ada' });
    const alone = await everythingOf('persona_first');
    expect(alone.bindings.length).toBeGreaterThan(0);
    const own = await recordsOpenedBy(() => everythingOf('persona_first'));

    for (let index = 0; index < 5; index += 1) await createPersonaFromRole({ id: `persona_${index}`, name: `Other ${index}` });
    expect(await everythingOf('persona_first')).toEqual(alone);
    expect(await recordsOpenedBy(() => everythingOf('persona_first'))).toBe(own);
  });
});

it('reads the models of all Personas with work that grows with their number and not with its square', async () => {
  await inFreshWorkspace(async () => {
    await createPersonaFromRole({ id: 'persona_0', name: 'Ada' });
    await allowanceEntityModels();
    const one = await recordsOpenedBy(allowanceEntityModels);
    for (let index = 1; index < 6; index += 1) await createPersonaFromRole({ id: `persona_${index}`, name: `Other ${index}` });
    await allowanceEntityModels();
    expect(await recordsOpenedBy(allowanceEntityModels)).toBe(6 * one);
  });
});

it('still stops at a damaged record, because nobody can tell whose it is', async () => {
  await inFreshWorkspace(async () => {
    await createPersonaFromRole({ id: 'persona_first', name: 'Ada' });
    expect(await listBehaviorBindings('persona_first')).not.toEqual([]);
    await fs.writeFile(path.join(getWorkspaceDataDir(), 'db', ENDURING_AGENT_COLLECTIONS.behaviorBindings, 'behavior_damaged.json'), '{"id":', 'utf8');
    await expect(listBehaviorBindings('persona_first')).rejects.toThrow();
  });
});
