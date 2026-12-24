/** @jest-environment ./jest.environment.jsdom.cjs */
import React from 'react';
import { render, screen } from '@testing-library/react';
import { ItemRow } from '@/frontend/components/ui';

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ prefetch, children, ...rest }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { prefetch?: boolean }) => (
    <a {...rest} data-fetched-ahead={String(prefetch !== false)}>{children}</a>
  ),
}));

it('fetches a page ahead only when a click on the row leads there', () => {
  render(
    <>
      <ItemRow primary="Leads to a page" href="/mcp" />
      <ItemRow primary="Opens beside the list" href="/fleet?machine=a" onSelect={jest.fn()} />
    </>,
  );
  expect(screen.getByRole('link', { name: 'Leads to a page' })).toHaveAttribute('data-fetched-ahead', 'true');
  expect(screen.getByRole('link', { name: 'Opens beside the list' })).toHaveAttribute('data-fetched-ahead', 'false');
});
