/**
 * @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
import '../../jest.setup.jsdom';
import { newBrowser, openPage, pageSays, press } from '../helpers/pageBesideServer';
import { act, cleanup, configure, fireEvent, screen } from '@testing-library/react';
import { wordsOf } from '../helpers/browserParts';
import { RealChatServer } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';



jest.setTimeout(60_000);
configure({ asyncUtilTimeout: 20_000 });

let flujo: RealChatServer;
let saved: Blob | undefined;

beforeEach(async () => {
  newBrowser();
  URL.createObjectURL = blob => { saved = blob as Blob; return 'blob:saved'; };
  URL.revokeObjectURL = () => undefined;
  HTMLAnchorElement.prototype.click = () => undefined;
  flujo = await RealChatServer.start();
});

afterEach(async () => {
  cleanup();
  await flujo.close();
});

describe('an agent for somebody else', () => {
  it('goes along as a file, works in the other FLUJO, and is taken back with everything it brought', async () => {
    await openPage('flows/page', '/flows?flow=agent&mode=edit&tab=share');
    await press('Export or publish…');
    const share = await screen.findByRole('dialog', { name: 'Share as a package' });
    await press('Next', share);
    await press('Next', share);
    await press('Save as a file', share);
    await waitUntil(() => saved !== undefined, { waitingFor: 'the file' });
    const words = await wordsOf(saved!);
    const file = Object.assign(new File([words], 'Agent-1.0.0.flujo-package.json'), { text: async () => words });
    cleanup();
    await flujo.close();

    flujo = await RealChatServer.start();
    newBrowser();
    const noDirectory = await fetch('/api/registry/settings', { method: 'POST', body: JSON.stringify({ baseUrl: flujo.address }) });
    expect(noDirectory.ok).toBe(true);
    await openPage('flows/page', '/flows');
    await press('New agent');
    const choose = await screen.findByLabelText('From a file', { selector: 'input' });
    await act(async () => { fireEvent.change(choose, { target: { files: [file] } }); });
    await press('Install');
    await pageSays('Agent is installed.');
    const agents = (await (await fetch('/api/flow')).json()) as Array<{ id: string }>;
    const brought = agents.find(({ id }) => id !== 'agent')!.id;

    cleanup();
    await openPage('(chats)/layout', `/?flow=${brought}`);
    fireEvent.change(await screen.findByLabelText('Message'), { target: { value: 'Water the roses' } });
    await press('Send');
    await pageSays('Done.');
    expect(flujo.ai.told.at(-1)).toContain('You help.');
    const [chat] = (await (await fetch('/v1/chat/conversations')).json()) as Array<{ flowId: string }>;
    expect(chat.flowId).toBe(brought);

    cleanup();
    await flujo.restart();
    await openPage('flows/page', '/flows?new=package');
    await pageSays('Already installed');
    await press('More for Agent');
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    await pageSays('“Agent” deleted');
    await pageSays('Nothing from the directory is installed yet.');
    await press('Undo');
    await press('More for Agent');
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    await pageSays('Nothing from the directory is installed yet.');

    cleanup();
    await flujo.restart();
    await openPage('flows/page', '/flows?new=package');
    await press('Recently deleted');
    const trash = await screen.findByRole('dialog', { name: /Recently deleted/ });
    await press('Restore', trash);
    await pageSays('Nothing was deleted recently.');
    cleanup();
    await openPage('flows/page', '/flows?new=package');
    await pageSays('1 agent · version 1.0.0');
  });
});
