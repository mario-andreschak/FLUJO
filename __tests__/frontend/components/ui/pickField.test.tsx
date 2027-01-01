import React from 'react';
import { render, screen } from '@testing-library/react';
import { PickField } from '@/frontend/components/ui';

const field = (options?: { id: string; name: string }[]) =>
  <PickField label="Helper" placeholder="Choose an agent" options={options} value="writer" onPick={() => undefined} />;

it('says that it loads until the choices are known, and only then that nothing is chosen', () => {
  const { rerender } = render(field());
  const input = screen.getByRole('combobox', { name: 'Helper' });
  expect(input).toHaveAttribute('placeholder', 'Loading…');
  rerender(field([]));
  expect(input).toHaveAttribute('placeholder', 'Choose an agent');
  rerender(field([{ id: 'writer', name: 'Writer' }]));
  expect(input).toHaveValue('Writer');
});
