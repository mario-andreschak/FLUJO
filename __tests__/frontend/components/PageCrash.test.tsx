import { fireEvent, render, screen } from '@testing-library/react';
import { ErrorBoundaryHandler } from 'next/dist/client/components/error-boundary';

const logged: unknown[][] = [];
jest.mock('@/utils/logger', () => ({
  createLogger: () => ({
    error: (...args: unknown[]) => logged.push(args),
    warn: jest.fn(), info: jest.fn(), debug: jest.fn(), verbose: jest.fn(),
  }),
}));

import { I18nProvider } from '@/frontend/contexts/I18nContext';
import PageError from '@/app/error';

let broken = true;
function RolesWidget() {
  if (broken) throw new Error('widget broke');
  return <p>Roles list</p>;
}

const shell = (pathname: string) => (
  <I18nProvider>
    <nav aria-label="Main menu"><a href="/flows">Flows</a></nav>
    <main>
      <ErrorBoundaryHandler pathname={pathname} errorComponent={PageError}>
        <RolesWidget />
      </ErrorBoundaryHandler>
    </main>
  </I18nProvider>
);

describe('a page that crashes while drawing (#1578)', () => {
  beforeEach(() => {
    broken = true;
    logged.length = 0;
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => jest.restoreAllMocks());

  it('keeps the menu, logs the error and offers Try again and the start page', () => {
    render(shell('/roles'));
    expect(screen.getByRole('navigation', { name: 'Main menu' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'This page ran into a problem' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to the start page' })).toHaveAttribute('href', '/');
    expect(logged).toContainEqual([expect.any(String), expect.objectContaining({ message: 'widget broke' })]);

    broken = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByText('Roles list')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('clears the crash screen when the user goes to another page', () => {
    const { rerender } = render(shell('/roles'));
    expect(screen.getByRole('alert')).toBeInTheDocument();
    broken = false;
    rerender(shell('/flows'));
    expect(screen.getByText('Roles list')).toBeInTheDocument();
  });
});
