/** @jest-environment ./jest.environment.jsdom.cjs */
import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import SetupWindow from '@/frontend/components/shared/setup/SetupWindow';
import { Field } from '@/frontend/components/ui';
import { I18nProvider } from '@/frontend/contexts/I18nContext';

const onCreate = jest.fn();

function New({ isNew = true }: { isNew?: boolean }) {
  const [name, setName] = useState('');
  const parts = [
    { key: 'name', label: 'Its name', icon: null, content: <Field label="Name" value={name} onChange={event => setName(event.target.value)} /> },
    { key: 'work', label: 'Its work', icon: null, content: 'Work' },
    { key: 'rest', label: 'The rest', icon: null, content: 'Rest' },
  ];
  const finish = { label: 'Create', isNew, missing: name ? undefined : 'Give it a name.', onFinish: () => { if (!name) return 'name'; onCreate(name); return undefined; } };
  return <I18nProvider><SetupWindow title="New" parts={parts} finish={finish} onClose={jest.fn()} /></I18nProvider>;
}

const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const shown = () => screen.getByRole('navigation').querySelector('[aria-current="step"]')?.textContent;

beforeEach(() => jest.clearAllMocks());

it('leads through the parts of something new and ends with what happens', () => {
  render(<New />);
  press('Next');
  press('Next');
  expect(shown()).toBe('The rest');
  expect(screen.queryByRole('button', { name: 'Next' })).toBeNull();
  press('Create');
  expect(onCreate).not.toHaveBeenCalled();
  expect(shown()).toBe('Its name');
  expect(screen.getByRole('alert').textContent).toBe('Give it a name.');
  fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Mail' } });
  expect(screen.queryByRole('alert')).toBeNull();
  press('Create');
  expect(onCreate).toHaveBeenCalledWith('Mail');
});

it('goes on with Enter while something new is made, and saves with it what is there already', () => {
  const { unmount } = render(<New />);
  fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Mail' } });
  fireEvent.submit(screen.getByRole('textbox', { name: 'Name' }));
  expect(shown()).toBe('Its work');
  expect(onCreate).not.toHaveBeenCalled();
  unmount();
  render(<New isNew={false} />);
  fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Mail' } });
  fireEvent.submit(screen.getByRole('textbox', { name: 'Name' }));
  expect(onCreate).toHaveBeenCalledWith('Mail');
});
