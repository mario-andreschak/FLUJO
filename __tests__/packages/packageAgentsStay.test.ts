/** What a person changed in the agents of a package stays when the package is updated, one update after the other. */
import { flowService } from '@/backend/services/flow';
import { changeInstallRecords } from '@/backend/services/packages/installRecords';
import { installPackage } from '@/backend/services/packages/installPackage';
import { fetchPackageManifest } from '@/backend/services/packages/packageRegistry';
import type { Flow } from '@/shared/types/flow';
import { installPrivateProfileFixture } from '../utils/privateProfileFixture';

jest.mock('@/backend/services/packages/packageRegistry', () => ({
  ...jest.requireActual('@/backend/services/packages/packageRegistry'),
  fetchPackageManifest: jest.fn(),
}));

const READ = 'Read the mail. Answer in English.';
const SORT = 'Sort by urgency. Put bills first.';
interface Shape { texts?: Record<string, string>; way?: string[]; name?: string }

/** An agent whose steps come one after the other. */
function agent({ texts = {}, way = ['start', 'read', 'sort', 'finish'], name = 'Mail helper' }: Shape = {}) {
  const all: Record<string, string> = { read: READ, sort: SORT, ...texts };
  return {
    id: 'helper', name, description: 'Looks after the mail',
    nodes: way.map((id, index) => ({
      id, type: id === 'start' || id === 'finish' ? id : 'process', position: { x: index * 100, y: 0 },
      data: { label: id, type: id === 'start' || id === 'finish' ? id : 'process', properties: all[id] ? { promptTemplate: all[id] } : {} },
    })),
    edges: way.slice(1).map((target, index) => ({ id: `${way[index]}-${target}`, source: way[index], target })),
  };
}

let fixture: Awaited<ReturnType<typeof installPrivateProfileFixture>>;
let agentId: string;
let packageName: string;
beforeAll(async () => { fixture = await installPrivateProfileFixture(); });
afterAll(() => fixture.restore());
let count = 0;
beforeEach(() => { packageName = `mail-${count += 1}`; });

const publish = async (version: string, shape?: Shape, renames?: { flows: Record<string, string> }) => {
  jest.mocked(fetchPackageManifest).mockResolvedValue({
    schemaVersion: 1, id: `acme/${packageName}`, name: packageName, version, secrets: [], mcpServers: [], models: [], plannedExecutions: [], flows: [{ flow: agent(shape) }],
  } as never);
  const summary = await installPackage({ source: 'registry', packageId: `acme/${packageName}`, consentGranted: true, ...(renames ? { renames } : {}) });
  expect(summary.errors).toEqual([]);
  agentId = [...summary.created, ...summary.updated].find(({ type }) => type === 'flow')!.id!;
  return summary;
};
const here = async () => (await flowService.getFlow(agentId))!;
const textOf = (flow: Flow, step: string) => flow.nodes.find(({ id: node }) => node === step)?.data.properties?.promptTemplate;
const wayOf = (flow: Flow) => flow.edges.map(({ source, target }) => `${source}>${target}`).sort();
const change = async (how: (flow: Flow) => void) => {
  const mine = structuredClone(await here());
  how(mine);
  expect((await flowService.saveFlow(mine)).success).toBe(true);
};
const write = (step: string, text: string) => change(flow => { flow.nodes.find(({ id: node }) => node === step)!.data.properties!.promptTemplate = text; });
const versionsHave = async (step: string, text: string) => {
  const versions = await flowService.listFlowVersions(agentId);
  const flows = await Promise.all(versions.map(({ versionId }) => flowService.getFlowVersion(agentId, versionId)));
  return flows.some(version => version && textOf(version.flow, step) === text);
};

it('keeps texts, name, folder and star of the person, and brings what is new in the package, update after update', async () => {
  await publish('1.0.0');
  await write('read', 'Read the mail. Answer in English. Sign as Mina.');
  await change(flow => { flow.name = 'My Mail'; flow.folder = 'Office'; flow.favorite = true; flow.description = 'For the office'; });

  const first = await publish('1.1.0', { texts: { read: 'Read all the mail. Answer in English.', sort: 'Sort by date.' }, way: ['start', 'read', 'sort', 'tell', 'finish'] });
  expect(first.agents).toBeUndefined();
  expect(first.updated).toEqual([expect.objectContaining({ type: 'flow', name: 'My Mail' })]);
  const now = await here();
  expect(textOf(now, 'read')).toBe('Read all the mail. Answer in English. Sign as Mina.');
  expect(textOf(now, 'sort')).toBe('Sort by date.');
  expect(wayOf(now)).toEqual(['read>sort', 'sort>tell', 'start>read', 'tell>finish']);
  expect(now).toMatchObject({ name: 'My Mail', folder: 'Office', favorite: true, description: 'For the office' });

  for (const version of ['1.2.0', '1.2.0', '1.3.0']) {
    expect((await publish(version, { texts: { sort: `Sort for ${version}.` } })).agents).toBeUndefined();
    const later = await here();
    expect(textOf(later, 'read')).toBe('Read the mail. Answer in English. Sign as Mina.');
    expect(textOf(later, 'sort')).toBe(`Sort for ${version}.`);
    expect(later).toMatchObject({ name: 'My Mail', folder: 'Office', favorite: true });
  }
});

it('leaves an agent nobody changed exactly as the package has it, without a version of its own', async () => {
  await publish('1.0.0');
  await publish('1.1.0', { texts: { read: 'Read everything.' } });
  expect(textOf(await here(), 'read')).toBe('Read everything.');
  expect(await flowService.listFlowVersions(agentId)).toHaveLength(1);
});

it('keeps the sentence of the person where both changed the same, says so, and the package has its own under Versions', async () => {
  await publish('1.0.0');
  await write('read', 'Read the mail. Answer in Spanish.');
  await write('sort', 'Sort by urgency. Put bills first. Leave out adverts.');
  const { agents } = await publish('1.1.0', { texts: { read: 'Read the mail. Answer in French.', sort: 'Sort by date. Put bills first.' } });
  expect(agents).toEqual([{ id: agentId, name: 'Mail helper', isBoth: true }]);
  expect(textOf(await here(), 'read')).toBe('Read the mail. Answer in Spanish.');
  expect(textOf(await here(), 'sort')).toBe('Sort by date. Put bills first. Leave out adverts.');
  expect(await versionsHave('read', 'Read the mail. Answer in French.')).toBe(true);

  expect((await publish('1.2.0', { texts: { read: 'Read the mail. Answer in French.', sort: 'Sort by date. Put bills first.' } })).agents).toBeUndefined();
  expect(textOf(await here(), 'read')).toBe('Read the mail. Answer in Spanish.');
});

it('keeps a step the person put in while the package only changes texts', async () => {
  await publish('1.0.0');
  await change(flow => {
    const { nodes, edges } = agent({ texts: { ask: 'Ask me first.' }, way: ['start', 'read', 'ask', 'sort', 'finish'] });
    Object.assign(flow, { nodes, edges });
  });
  expect((await publish('1.1.0', { texts: { read: 'Read everything.' } })).agents).toBeUndefined();
  const now = await here();
  expect(wayOf(now)).toEqual(['ask>sort', 'read>ask', 'sort>finish', 'start>read']);
  expect([textOf(now, 'ask'), textOf(now, 'read')]).toEqual(['Ask me first.', 'Read everything.']);
});

it('takes the agent of the package when both connected the steps in a new way, and the one of the person is under Versions', async () => {
  await publish('1.0.0');
  await change(flow => {
    const { nodes, edges } = agent({ texts: { ask: 'Ask me first.' }, way: ['start', 'read', 'ask', 'sort', 'finish'] });
    Object.assign(flow, { nodes, edges });
  });
  const { agents } = await publish('2.0.0', { way: ['start', 'sort', 'read', 'finish'] });
  expect(agents).toEqual([{ id: agentId, name: 'Mail helper', isRebuilt: true }]);
  expect(wayOf(await here())).toEqual(['read>finish', 'sort>read', 'start>sort']);
  expect(await versionsHave('ask', 'Ask me first.')).toBe(true);
});

it('says so when the package took out a step the person had changed, and keeps the rest', async () => {
  await publish('1.0.0');
  await write('sort', 'Sort by my own rule.');
  await write('read', 'Read the mail. Answer in English. Sign as Mina.');
  const { agents } = await publish('2.0.0', { way: ['start', 'read', 'finish'] });
  expect(agents).toEqual([{ id: agentId, name: 'Mail helper', goneSteps: ['sort'] }]);
  const now = await here();
  expect(now.nodes.map(({ id: node }) => node)).toEqual(['start', 'read', 'finish']);
  expect(textOf(now, 'read')).toBe('Read the mail. Answer in English. Sign as Mina.');
  expect(await versionsHave('sort', 'Sort by my own rule.')).toBe(true);
});

it('knows what the person changed in a package an older FLUJO installed', async () => {
  await publish('1.0.0');
  await changeInstallRecords(records => { delete records[packageName].agentsSavedAt; });
  await write('read', 'Read the mail. Answer in English. Sign as Mina.');
  await publish('1.1.0', { texts: { sort: 'Sort by date.' } });
  expect([textOf(await here(), 'read'), textOf(await here(), 'sort')]).toEqual(['Read the mail. Answer in English. Sign as Mina.', 'Sort by date.']);
});

it('keeps a name chosen on install across updates, and takes a name typed for an update across later ones', async () => {
  await publish('1.0.0', {}, { flows: { helper: 'Custom Mail' } });
  await publish('1.1.0', { texts: { sort: 'Sort by date.' } });
  expect([textOf(await here(), 'sort'), (await here()).name]).toEqual(['Sort by date.', 'Custom Mail']);

  await publish('1.2.0', {}, { flows: { helper: 'Office Mail' } });
  expect((await here()).name).toBe('Office Mail');
  await publish('1.3.0', { texts: { read: 'Read everything.' } });
  expect([textOf(await here(), 'read'), (await here()).name]).toEqual(['Read everything.', 'Office Mail']);
});
