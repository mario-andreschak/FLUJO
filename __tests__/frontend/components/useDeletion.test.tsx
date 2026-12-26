import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useDeletion } from '@/frontend/components/trash/useDeletion';
import { UndoToast } from '@/frontend/components/ui';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { DELETABLE_KINDS, type DeletableKind } from '@/shared/types/deletion';
import { standInDeletions } from '../../helpers/standInDeletions';

const names = Array.from({ length: 12 }, (_, index) => `Thing ${index + 1}`);

/** A list like the ones of agents, automations, apps and AI models. */
function List({ kind }: { kind: DeletableKind }) {
  const [things] = useState(names);
  const { remove, leaving, question, toasts, dismiss } = useDeletion<string>({
    kinds: [kind], kindOf: () => kind, idOf: name => name, nameOf: name => name,
    countText: count => `${count} things`, severalText: count => `${count} things deleted`, failedText: 'Not deleted', reload: () => undefined,
  });
  return (
    <>
      <ul>{things.filter(name => !leaving.has(name)).map(name => <li key={name}>{name}</li>)}</ul>
      {[1, 10, 11].map(count => <button key={count} onClick={() => void remove(names.slice(0, count))}>{`Delete ${count}`}</button>)}
      {question}
      <UndoToast items={toasts} onDismiss={dismiss} />
    </>
  );
}
const show = (kind: DeletableKind) => render(<I18nProvider><List kind={kind} /></I18nProvider>);
const left = () => screen.queryAllByRole('listitem').map(({ textContent }) => textContent).filter(text => names.includes(text!));

afterEach(() => jest.restoreAllMocks());

it.each(DELETABLE_KINDS)('asks before it deletes eleven of the kind "%s", and not before ten', async kind => {
  const server = standInDeletions({ take: () => undefined, putBack: () => undefined });
  show(kind);
  fireEvent.click(screen.getByRole('button', { name: 'Delete 11' }));
  expect(await screen.findByRole('dialog')).toHaveTextContent('Delete 11 things?');
  expect(document.querySelectorAll('li')).toHaveLength(12);
  expect(server.follow).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Keep them' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  fireEvent.click(screen.getByRole('button', { name: 'Delete 10' }));
  await waitFor(() => expect(left()).toEqual(['Thing 11', 'Thing 12']));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(server.follow.mock.calls.map(([, things]) => things.map(thing => thing.kind))).toEqual([Array(10).fill(kind)]);
});
