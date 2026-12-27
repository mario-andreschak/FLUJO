/** Copying what is here to another machine (#1888): what travels, what stays here and what happened to each item. */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { IDS } from '../../../fixtures/fleet/fleetFixture';
import { answerOnce, choose, details, sentTo, showPage, speak, t, writes } from '../../../fixtures/fleet/fleetPage';

const COPY = `/api/fleet/machines/${IDS.laptop}/copy`;
const OPEN = `/api/fleet/machines/${IDS.laptop}/open`;

async function openCopy() {
  showPage({ at: `?machine=${IDS.laptop}` });
  await choose(await details('Travel laptop'), 'Travel laptop', t('fleet.control.copy'));
  return screen.findByRole('dialog', { name: t('fleet.copy.title', { name: 'Travel laptop' }) });
}

it('offers an agent with memory once, not the parts it is made of (#1916)', async () => {
  answerOnce('GET /api/flow', { status: 200, body: [{ id: 'flow-review', name: 'Code reviewer' }, { id: 'flow-core', name: 'Travel planner Core', personaOwnership: { personaId: 'p-travel', kind: 'core' } }] });
  const sheet = await openCopy();
  await openKind(sheet, 'machines.has.agents', 1);
  expect((await within(sheet).findAllByRole('checkbox')).map((box) => box.getAttribute('aria-label'))).toEqual(['Code reviewer']);
});

it('words the note on a copied Antigravity model in the language of the person', async () => {
  const said = { notice: 'Antigravity sign-ins are never copied (Google\'s terms). Sign in on that machine.', note: { code: 'antigravity-login' } };
  const es = speak('es');
  answerOnce(`POST ${COPY}`, { status: 200, body: { results: [{ item: { kind: 'model', id: 'mdl-agy' }, ok: true, ...said }] } });
  showPage({ at: `?machine=${IDS.laptop}` });
  fireEvent.click(within(await details('Travel laptop')).getByRole('button', { name: es('machines.more', { name: 'Travel laptop' }) }));
  fireEvent.click(await screen.findByRole('menuitem', { name: es('fleet.control.copy') }));
  const sheet = await screen.findByRole('dialog', { name: es('fleet.copy.title', { name: 'Travel laptop' }) });
  fireEvent.click(await within(sheet).findByRole('button', { name: `${es('machines.has.models')} (4)` }));
  fireEvent.click(await within(sheet).findByRole('checkbox', { name: /Gemini/ }));
  fireEvent.click(within(sheet).getByRole('button', { name: /^Copiar 1/ }));
  expect(await within(sheet).findByText(es('fleet.copy.antigravityModelNotice'))).toBeInTheDocument();
  expect(within(sheet).queryByText(said.notice)).toBeNull();
});

async function openKind(sheet: HTMLElement, kind: Parameters<typeof t>[0], count: number) {
  fireEvent.click(await within(sheet).findByRole('button', { name: `${t(kind)} (${count})` }));
}
async function chooseModelAndLogin() {
  const sheet = await openCopy();
  await openKind(sheet, 'machines.has.models', 4);
  fireEvent.click(await within(sheet).findByRole('checkbox', { name: /GPT 6\.1/ }));
  await openKind(sheet, 'fleet.copy.logins', 2);
  fireEvent.click(await within(sheet).findByRole('checkbox', { name: /Codex \(ChatGPT\)/ }));
  return sheet;
}

it('names the keys and sign-ins that would leave this computer, then says what happened to each item', async () => {
  const sheet = await chooseModelAndLogin();
  expect(within(sheet).getByRole('switch', { name: t('fleet.copy.withSecrets') })).toBeChecked();
  expect(within(sheet).getByRole('button', { name: t('machines.copy.chosenOf', { kind: t('machines.has.models'), chosen: 1, count: 4 }) })).toBeInTheDocument();
  fireEvent.click(within(sheet).getByRole('button', { name: 'Copy 2 items' }));
  expect(await within(sheet).findByText(t('fleet.copy.secretsLogins', { list: 'Codex (ChatGPT)' }))).toBeInTheDocument();
  expect(within(sheet).getByText(t('fleet.copy.secretsModels', { list: 'GPT 6.1' }))).toBeInTheDocument();
  expect(writes(COPY)).toHaveLength(0);
  fireEvent.click(within(sheet).getByRole('button', { name: t('fleet.copy.secretsSend') }));

  await waitFor(() => expect(writes(COPY)).toHaveLength(1));
  expect(writes(COPY)[0]).toMatchObject({ body: { withSecrets: true, items: [{ kind: 'model', id: 'mdl-gpt' }, { kind: 'login', id: 'codex' }] }, ownerHeader: true });
  const results = await within(sheet).findByRole('list', { name: t('fleet.copy.results') });
  expect(within(results).getByText(t('fleet.copy.itemDone'))).toBeInTheDocument();
  expect(within(results).getByText(t('machines.copy.signIn'))).toBeInTheDocument();
  fireEvent.click(within(results).getByRole('button', { name: t('fleet.copy.signInThere', { name: 'Travel laptop' }) }));
  await waitFor(() => expect(writes(OPEN).map((call) => call.body)).toEqual([{ path: '/models' }]));
});

it('leaves the keys here when asked, and says the sign-ins stayed', async () => {
  const sheet = await chooseModelAndLogin();
  fireEvent.click(within(sheet).getByRole('button', { name: 'Copy 2 items' }));
  fireEvent.click(await within(sheet).findByRole('button', { name: t('fleet.copy.secretsWithout') }));
  await waitFor(() => expect(writes(COPY)[0]?.body).toEqual({ withSecrets: false, items: [{ kind: 'model', id: 'mdl-gpt' }] }));
  expect(await within(sheet).findByText(t('fleet.copy.loginsStayed'))).toBeInTheDocument();
  expect(within(sheet).getByText('GPT 6.1')).toBeInTheDocument();
  expect(within(sheet).queryByText('mdl-gpt')).toBeNull();
});

it('copies an agent with what it remembers, or without', async () => {
  const sheet = await openCopy();
  await openKind(sheet, 'machines.has.memories', 1);
  fireEvent.click(await within(sheet).findByRole('checkbox', { name: 'Travel planner' }));
  const memories = within(sheet).getByRole('switch', { name: t('fleet.copy.withMemories') });
  expect(memories).toBeChecked();
  fireEvent.click(memories);
  fireEvent.click(within(sheet).getByRole('button', { name: 'Copy 1 item' }));
  await waitFor(() => expect(writes(COPY)[0]?.body).toEqual({ withSecrets: false, withMemories: false, items: [{ kind: 'persona', id: 'p-travel' }] }));
});

it('copies the settings that have a value here, named in plain words', async () => {
  const sheet = await openCopy();
  await openKind(sheet, 'fleet.copy.settings', 2);
  expect((await within(sheet).findAllByRole('checkbox')).map((box) => box.getAttribute('aria-label'))).toEqual([t('fleet.copy.setting.theme'), t('fleet.copy.setting.speech_settings')]);
  fireEvent.click(within(sheet).getByRole('checkbox', { name: t('fleet.copy.setting.theme') }));
  fireEvent.click(within(sheet).getByRole('button', { name: 'Copy 1 item' }));
  await waitFor(() => expect(writes(COPY)[0]?.body).toEqual({ withSecrets: false, items: [{ kind: 'setting', id: 'theme' }] }));
  expect(await within(await within(sheet).findByRole('list', { name: t('fleet.copy.results') })).findByText(t('fleet.copy.setting.theme'))).toBeInTheDocument();
  expect(within(sheet).queryByText(t('fleet.copy.someListsFailed'))).toBeNull();
});

it('offers to sign in to Antigravity on that machine, since its sign-in never travels', async () => {
  const sheet = await openCopy();
  await openKind(sheet, 'fleet.copy.logins', 2);
  expect(await within(sheet).findByText(t('fleet.copy.antigravityNote'))).toBeInTheDocument();
  fireEvent.click(within(sheet).getByRole('button', { name: t('fleet.copy.signInThere', { name: 'Travel laptop' }) }));
  await waitFor(() => expect(writes(OPEN)[0]?.body).toEqual({ path: '/models' }));
});

it('says that a copy without keys left something as it was there because of a key typed in there, and replaces it when asked', async () => {
  const sheet = within(await openCopy());
  const item = { kind: 'model', id: 'mdl-gpt' };
  const other = { item: { kind: 'model', id: 'mdl-agy' }, ok: true };
  answerOnce(`POST ${COPY}`,
    { status: 200, body: { results: [{ item, ok: false, problem: { code: 'KEY_STAYS', message: 'A key was typed in there.', at: '' } }, other], problem: { code: 'COPY_PARTIAL', message: '1 of 2', at: '' } } },
    { status: 200, body: { results: [{ item, ok: true }] } });
  await openKind(sheet.getByRole('button', { name: `${t('machines.has.models')} (4)` }).closest<HTMLElement>('[role="dialog"]')!, 'machines.has.models', 4);
  fireEvent.click(await sheet.findByRole('checkbox', { name: /GPT 6\.1/ }));
  fireEvent.click(sheet.getByRole('button', { name: 'Copy 1 item' }));
  expect(await sheet.findByText(t('machines.copy.different'))).toBeInTheDocument();
  expect(sheet.getByText('A key was typed in there.')).toBeInTheDocument();
  fireEvent.click(sheet.getByRole('button', { name: t('fleet.inStep.replaceNamed', { item: 'GPT 6.1' }) }));
  await waitFor(() => expect(sheet.getAllByText(t('fleet.copy.itemDone'))).toHaveLength(2));
  expect(sentTo(`POST ${COPY}`)[1]).toEqual({ items: [item], withSecrets: false, replace: true });
  expect(sheet.queryByText('1 of 2')).toBeNull();
});

it('chooses a whole kind at once', async () => {
  const sheet = await openCopy();
  await openKind(sheet, 'machines.has.apps', 3);
  fireEvent.click(await within(sheet).findByRole('button', { name: t('fleet.copy.selectAll') }));
  expect(within(sheet).getByRole('button', { name: 'Copy 3 items' })).toBeEnabled();
  fireEvent.click(within(sheet).getByRole('button', { name: t('fleet.copy.selectNone') }));
  expect(within(sheet).getByRole('button', { name: /^Copy/ })).toBeDisabled();
});
