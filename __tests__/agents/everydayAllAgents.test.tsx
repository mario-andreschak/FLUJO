/**
 * @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fireEvent, screen, within } from '@testing-library/react';
import { askIn, fieldOf, flujo, found, gone, idOf, isThinkingAbout, makeAgent, open, press, roleOf, sheetIsClosed, type, undo, words } from '../helpers/agentPages';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(180_000);

const ALL = '/personas';
const cards = (name: string | RegExp) => screen.queryAllByRole('article', { name });
const parts = (card: string | RegExp, part: string) => cards(card).flatMap((one) => within(one).queryAllByRole('region', { name: part }));
const roleIn = (where: () => HTMLElement[], role: string, name: string | RegExp, what: string) => found(
  () => where().flatMap((one) => within(one).queryAllByRole<HTMLInputElement>(role, { name })).find(({ disabled }) => !disabled), `the ${role} "${name}" ${what}`);
const cardOf = (name: string | RegExp) => roleOf('article', name);
const inCard = (card: string | RegExp, role: string, name: string | RegExp) => roleIn(() => cards(card), role, name, `on the card "${card}"`);
const inPart = (card: string | RegExp, part: string, role: string, name: string | RegExp) => (
  roleIn(() => parts(card, part), role, name, `under "${part}" on the card "${card}"`));
const saysIn = (card: string | RegExp, text: string | RegExp) => found(
  () => cards(card).flatMap((one) => within(one).queryAllByText(text))[0], `"${text}" on the card "${card}"`);
const partIsGone = (card: string, part: string) => waitUntil(
  () => cards(card).length > 0 && parts(card, part).length === 0, { waitingFor: `"${part}" to leave the card "${card}"` });
const cardIsGone = (name: string | RegExp) => waitUntil(() => cards(name).length === 0, { waitingFor: `the card "${name}" to be gone` });
const numberOf = (group: string) => found(
  () => /\d+$/.exec(screen.queryAllByRole('button', { name: new RegExp(`^${group} \\d+$`) })[0]?.textContent ?? '')?.[0], `the number of "${group}"`);
const menuOf = async (name: string, item: string) => {
  await press(`More for ${name}`);
  fireEvent.click(await roleOf('menuitem', item));
};
const personas = () => (require('@/frontend/services/personas') as typeof import('@/frontend/services/personas')).personasService;
const question = [{ name: 'question', args: { questions: [{ prompt: 'Which color?', options: ['Red', 'Blue'] }] } }];

/** Puts agents there without going through the page that makes them. */
async function putThere(names: readonly string[]): Promise<string[]> {
  const agents = flujo.part<typeof import('@/backend/services/enduringAgents')>('backend/services/enduringAgents');
  const { currentVersionId } = await agents.createPublicRole({ name: `Helper of ${names[0]}`, prompt: 'Helps.' });
  return Promise.all(names.map(async (name) => (await agents.createPersonaFromRole({ name, mission: `Looks after ${name}`, roleVersionId: currentVersionId })).persona.id));
}

describe('all agents with memory on one page', () => {
  it('says what such an agent is while there is none, and makes an example with one click', async () => {
    await open(ALL);
    await words('No agent with memory yet.');
    fireEvent.click(await inCard('Project keeper', 'button', 'Make this one'));
    await inCard('Project keeper', 'button', 'Give a task');
    await saysIn('Project keeper', /^Knows where my project stands/);
    await gone('No agent with memory yet.');
    await menuOf('Project keeper', 'Delete agent');
    await words('No agent with memory yet.');
  });

  it('shows what an agent asks, takes the answer on its card, and then what was done', async () => {
    const quin = await makeAgent('Quin', 'Paints the house.');
    await makeAgent('Rae', 'Reads the letters.');
    await open(ALL);
    await cardOf('Rae');
    await askIn('quin', quin, 'Paint the door');
    await isThinkingAbout('Paint the door');
    await inPart('Quin', 'Now', 'link', 'Paint the door');
    expect(await numberOf('At work')).toBe('1');
    await flujo.ai.goOn('Paint the door', question);
    await saysIn('Quin', 'Asks you something');
    expect(await numberOf('Need you')).toBe('1');
    expect(screen.queryByRole('button', { name: /^At work/ })).toBeNull();
    fireEvent.click(await inPart('Quin', 'Needs you', 'radio', 'Blue'));
    await found(() => parts('Quin', 'Needs you').flatMap((one) => within(one).queryAllByRole<HTMLInputElement>('radio', { name: 'Blue', checked: true }))[0], 'the choice');
    fireEvent.click(await inPart('Quin', 'Needs you', 'button', 'Send'));
    await flujo.ai.goOn('Blue', 'Painted it blue.');
    await inPart('Quin', 'Done lately', 'link', /./);
    await waitUntil(() => screen.queryByRole('button', { name: /^Need you/ }) === null, { waitingFor: 'nobody to need the person' });
    await partIsGone('Quin', 'Needs you');
    expect(await cardOf('Rae')).not.toHaveTextContent(/Done lately|Now|0 /);
  });

  it('lets an agent use an app when its card is answered with "Allow"', async () => {
    const ria = await makeAgent('Ria', 'Sends the letters.');
    await flujo.withApps((apps) => apps.updateServerConfig('letters', {
      name: 'letters', transport: 'stdio', command: process.execPath, args: [path.resolve('__tests__/mcp/fixtures/classicStdioServer.mjs')],
      env: { ECHO: 'The letter is sent.' }, disabled: false,
    } as never, { add: true }));
    await personas().grantApp(idOf(ria), { mcpServerName: 'letters', enabledTools: ['echo'] });
    await open(ALL);
    await askIn('ria', ria, 'Send the letter', 'ask');
    const { encodeToolName } = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>('backend/execution/flow/handlers/toolNamespace');
    await flujo.ai.goOn('Send the letter', [{ name: encodeToolName('letters', 'echo'), args: {} }]);
    fireEvent.click(await inPart('Ria', 'Needs you', 'button', 'Allow'));
    await flujo.ai.goOn('The letter is sent.', 'It is on its way.');
    await inPart('Ria', 'Done lately', 'link', /./);
    await partIsGone('Ria', 'Needs you');
  });

  it('gives a task on the card, which is paused, goes on and is done', async () => {
    await makeAgent('Tom', 'Keeps the house.');
    await open(ALL);
    fireEvent.click(await inCard('Tom', 'button', 'Give a task'));
    await type(/What is to be done/, 'Order the paint');
    await press('Start');
    await sheetIsClosed();
    await inPart('Tom', 'Now', 'link', 'Order the paint');
    await isThinkingAbout('Order the paint');
    fireEvent.click(await inPart('Tom', 'Now', 'button', 'Pause'));
    fireEvent.click(await inPart('Tom', 'Next', 'button', 'Go on'));
    await isThinkingAbout('Order the paint');
    await partIsGone('Tom', 'Next');
    flujo.ai.finishAll();
    await saysIn('Tom', 'Does not get any further');
    flujo.ai.thinks = true;
    fireEvent.click(await inPart('Tom', 'Needs you', 'button', 'Go on'));
    await flujo.ai.goOn('Order the paint', [{ name: 'report_activity_outcome', args: { resolution: 'succeeded', summary: 'Ordered it.' } }]);
    await isThinkingAbout('Ordered it.');
    flujo.ai.finishAll();
    await inPart('Tom', 'Done lately', 'link', 'Order the paint');
    await partIsGone('Tom', 'Needs you');
  });

  it('is paused and turned on again, gets a star, and comes back after it was deleted', async () => {
    await putThere(['Ada', 'Ben']);
    await open(ALL);
    await menuOf('Ben', 'Star');
    await found(() => {
      const names = screen.queryAllByRole('article').map((one) => one.getAttribute('aria-label'));
      return names.indexOf('Ben') < names.indexOf('Ada') && names;
    }, 'the one with a star to stand first');
    await menuOf('Ben', 'Pause');
    await saysIn('Ben', 'Paused');
    expect(await numberOf('Paused')).toBe('1');
    await menuOf('Ben', 'Turn on');
    await waitUntil(() => screen.queryByRole('button', { name: /^Paused/ }) === null, { waitingFor: 'nobody to be paused' });
    await menuOf('Ben', 'Delete agent');
    await cardIsGone('Ben');
    await undo(/Ben.* deleted/);
    await cardOf('Ben');
  });

  it('keeps what was searched for and chosen after a reload', async () => {
    const [cleo] = await putThere(['Cleo', 'Dora']);
    await personas().update(cleo, { lifecycleState: 'sleeping' });
    await open(ALL);
    await cardOf('Dora');
    await press(/^Paused \d/);
    await cardIsGone('Dora');
    await type('Search agents', 'cleo');
    await waitUntil(() => window.location.search.includes('cleo'), { waitingFor: 'the address' });
    await open(`${window.location.pathname}${window.location.search}`);
    await cardOf('Cleo');
    expect(await fieldOf('Search agents')).toHaveValue('cleo');
    expect(await roleOf('button', /^Paused 1$/)).toHaveAttribute('aria-pressed', 'true');
    await type('Search agents', 'nobody has this name');
    await words('Nothing found.');
    await press('Clear the search');
    await cardOf('Dora');
  });

  it('shows every one of thirty, also when the files of one are damaged', async () => {
    const names = Array.from({ length: 30 }, (_, place) => `Worker ${String(place + 1).padStart(2, '0')}`);
    const ids = await putThere(names);
    await fs.writeFile(flujo.inDb('personas', `${ids[3]}.json`), '{ damaged');
    await flujo.restart();
    await open(`${ALL}?search=worker`);
    await waitUntil(() => cards(/^Worker/).length === 24, { waitingFor: 'the first of them' });
    expect(await numberOf('All')).toBe('29');
    await press('Show more (5)');
    await waitUntil(() => cards(/^Worker/).length === 29, { waitingFor: 'all that can be read' });
    await open(ALL);
    await words('This agent cannot be read right now.');
    await cardOf(/^Worker/);
  });

  it('goes on with an agent that was left unfinished, or discards it', async () => {
    await putThere(['Eve']);
    await open('/flows?new=memory');
    await type('Name', 'Half an idea');
    await press('Close');
    await words(/not finished/);
    await open(ALL);
    await saysIn('Half an idea', /^Not finished yet/);
    fireEvent.click(await inCard('Half an idea', 'link', 'Go on making it'));
    expect(await fieldOf('Name')).toHaveValue('Half an idea');
    await open(ALL);
    fireEvent.click(await inCard('Half an idea', 'button', 'Discard'));
    await cardIsGone('Half an idea');
    await undo(/Half an idea.* deleted/);
    await cardOf('Half an idea');
  });

  it('leads to the page of one agent, and from there back to all of them', async () => {
    await putThere(['Finn']);
    await open(ALL);
    fireEvent.click(await inCard('Finn', 'link', 'Finn'));
    await roleOf('tab', 'Overview');
    fireEvent.click(await roleOf('tab', 'Tasks'));
    fireEvent.click(await roleOf('link', 'All agents with memory'));
    await cardOf('Finn');
  });
});
