/** Agents of other programs on the page Machines: connect one, agree when it answers somewhere else, check it, remove it. */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { answerOnce, choose, details, noRow, openedAt, row, showPage, t, writes } from '../../../fixtures/fleet/fleetPage';
import { showDetails } from '../../../helpers/showDetails';

const PEERS = '/api/a2a/peers';
const PAPERS = `${PEERS}/peer-papers`;

async function showAdd() {
  showPage({ empty: true, at: '?add=agent' });
  const sheet = await screen.findByRole('dialog', { name: t('fleet.outside.connect') });
  const field = (key: 'address' | 'name' | 'accessKey') => within(sheet).getByLabelText(t(`fleet.outside.${key}`), { exact: false });
  return {
    sheet,
    field,
    type: (key: 'address' | 'name' | 'accessKey', value: string) => fireEvent.change(field(key), { target: { value } }),
    connect: () => fireEvent.click(within(sheet).getByRole('button', { name: t('fleet.outside.connectButton') })),
  };
}

it('connects one by its address, with a name and an access key when they are given, and opens it', async () => {
  const { type, connect } = await showAdd();
  type('address', 'https://agents.example.test');
  type('name', 'Book reader');
  type('accessKey', 'secret');
  connect();
  expect(await details('Book reader')).toBeInTheDocument();
  expect(writes(PEERS)[0].body).toEqual({ url: 'https://agents.example.test', name: 'Book reader', authToken: 'secret' });
  expect(openedAt()).toBe('?outside=peer-new');
});

it('warns before an access key travels unencrypted', async () => {
  const { sheet, type } = await showAdd();
  const warning = () => within(sheet).queryByText(t('fleet.outside.notEncrypted'));
  type('address', 'http://192.168.0.7:4200');
  expect(warning()).toBeNull();
  type('accessKey', 'secret');
  expect(warning()).toBeInTheDocument();
  type('address', 'https://192.168.0.7:4200');
  expect(warning()).toBeNull();
});

it('uses another address only after the person agreed to it', async () => {
  const { sheet, type, connect } = await showAdd();
  const address = 'https://elsewhere.example.test/a2a';
  answerOnce(`POST ${PEERS}`, { status: 400, body: { error: 'This agent answers at another address.', code: 'a2a_other_address', address } });
  type('address', 'https://agents.example.test');
  connect();
  expect(await within(sheet).findByRole('alert')).toHaveTextContent(address);
  expect(writes(PEERS)).toHaveLength(0);
  fireEvent.click(within(sheet).getByRole('button', { name: t('fleet.outside.useAddress') }));
  await waitFor(() => expect(writes(PEERS)[0]?.body).toEqual({ url: 'https://agents.example.test', confirmedOrigin: address }));
});

it('keeps what was typed and says why when the address does not work', async () => {
  const { sheet, field, type, connect } = await showAdd();
  answerOnce(`POST ${PEERS}`, { status: 400, body: { error: 'No agent answers at this address.' } });
  type('address', 'nothing.example.test');
  connect();
  await showDetails(sheet);
  expect(within(sheet).getByText('No agent answers at this address.')).toBeInTheDocument();
  expect(field('address')).toHaveValue('nothing.example.test');
});

it('says what an agent can do, and whether it answers when it is asked', async () => {
  showPage({ at: '?outside=peer-papers' });
  const papers = await details('Paper reader');
  expect(papers).toHaveTextContent('Reads research papers and sums them up.');
  expect(within(papers).getByText('Sum up a paper')).toBeInTheDocument();
  answerOnce(`PATCH ${PAPERS}`, { status: 400, body: { error: 'The agent cannot be reached.' } });
  const check = () => fireEvent.click(within(papers).getByRole('button', { name: t('fleet.outside.check') }));
  check();
  await showDetails(papers);
  expect(within(papers).getByText('The agent cannot be reached.')).toBeInTheDocument();
  await waitFor(() => expect(within(papers).getByRole('button', { name: t('fleet.outside.check') })).toBeEnabled());
  check();
  expect(await within(papers).findByText(t('fleet.outside.checked', { name: 'Paper reader' }))).toBeInTheDocument();
  expect(within(papers).queryByText('The agent cannot be reached.')).toBeNull();
});

it('is deleted at once, comes back with Undo, and names the AIs that stay', async () => {
  showPage({ at: '?outside=peer-papers' });
  const remove = async () => choose(await details('Paper reader'), 'Paper reader', t('ui.delete'));
  await remove();
  await waitFor(() => expect(noRow('Paper reader')).toBeNull());
  await waitFor(() => expect(writes(PAPERS)).toHaveLength(1));
  fireEvent.click(await screen.findByRole('button', { name: t('ui.undo') }));
  fireEvent.click(await row('Paper reader'));
  answerOnce(`DELETE ${PAPERS}`, { status: 200, body: { trashId: 'trash-1', modelsLeft: ['Paper reader · Read'] } });
  await remove();
  expect(await screen.findByText(/Paper reader · Read/)).toBeInTheDocument();
});
