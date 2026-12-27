import { Suspense, use, useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import SearchField from '@/frontend/components/ui/SearchField';
import { I18nProvider } from '@/frontend/contexts/I18nContext';

it('shows a letter at once, also while the list below still has to follow', async () => {
  const listed = new Map([['', Promise.withResolvers<string>()], ['b', Promise.withResolvers<string>()], ['be', Promise.withResolvers<string>()]]);
  const List = ({ search }: { search: string }) => <p>{use(listed.get(search)!.promise)}</p>;
  function Page() {
    const [search, setSearch] = useState('');
    return <><SearchField search={search} found={undefined} onSearch={setSearch} /><Suspense><List search={search} /></Suspense></>;
  }
  await act(async () => { render(<I18nProvider><Page /></I18nProvider>); listed.get('')!.resolve('everything'); });
  const field = screen.getByRole('searchbox');
  fireEvent.change(field, { target: { value: 'b' } });
  expect(field).toHaveValue('b');
  fireEvent.change(field, { target: { value: 'be' } });
  expect(field).toHaveValue('be');
  expect(screen.getByText('everything')).toBeInTheDocument();
  await act(async () => { listed.get('b')!.resolve('bees'); listed.get('be')!.resolve('bears'); });
  expect(screen.getByText('bears')).toBeInTheDocument();
  expect(field).toHaveValue('be');
});
