/** Somebody may go back to the version before at any time. An agent with memory then has to be able to go on working. */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { z } from 'zod';
import type { ApprovalLevel } from '@/shared/types/approval';
import { LeaseRecord, WorkRecord } from '../fixtures/release-3.51.4/agentRecords';
import { chatWithJim } from '../helpers/chatWithJim';

jest.setTimeout(120_000);

const jim = chatWithJim();

async function saved(collection: string): Promise<unknown[]> {
  const folder = jim.flujo.inDb(collection);
  const files = (await fs.readdir(folder, { recursive: true })).filter(name => name.endsWith('.json'));
  return Promise.all(files.map(async name => JSON.parse(await fs.readFile(path.join(folder, name), 'utf8')) as unknown));
}

async function canRead(record: z.ZodType, collection: string): Promise<void> {
  const records = await saved(collection);
  expect(records).not.toHaveLength(0);
  expect(records.flatMap(one => record.safeParse(one).error?.issues ?? [])).toEqual([]);
}

const allCanBeRead = async () => {
  await canRead(LeaseRecord, 'persona-leases');
  await canRead(LeaseRecord, 'persona-lease-history');
  await canRead(WorkRecord, 'persona-flow-dispatches');
};

it.each<ApprovalLevel>(['never', 'matters', 'ask'])('reads what an agent with memory works on and has done when its chat asks "%s"', async (level) => {
  jim.chat = `goes-back-${level}`;
  jim.setup = { ...jim.setups.queue, level };
  jim.flujo.ai.thinks = true;
  await jim.send(level);
  await jim.isThinkingAbout(`${level} for Jim`);
  await allCanBeRead();

  jim.flujo.ai.finishAll();
  await jim.isDone();
  await allCanBeRead();
  expect((await jim.open()).setup.level).toBe(level);
});
