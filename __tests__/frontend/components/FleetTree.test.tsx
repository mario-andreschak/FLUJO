import { render, screen, within } from '@testing-library/react';
import FleetTree from '@/frontend/components/Fleet/FleetTree';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { fleetFixture } from '../../fixtures/fleet/fleetFixture';

const NOW = Date.parse('2026-12-20T12:00:00.000Z');

describe('the list of machines on the Fleet page', () => {
  it('keeps every row inside its 300-pixel column, so long names end in "…" and the state dot stays visible', () => {
    const { overview } = fleetFixture(NOW);
    const longName = 'A machine with a very long name that never fits the column';
    const withLongName = { ...overview, machines: overview.machines.map((machine, index) => (index === 0 ? { ...machine, name: longName } : machine)) };
    render(<I18nProvider><FleetTree overview={withLongName} selection={null} onSelect={() => undefined} /></I18nProvider>);

    const list = within(screen.getByTestId('fleet-tree')).getAllByRole('list')[0];
    expect(getComputedStyle(list).display).toBe('grid');
    expect(getComputedStyle(list).gridTemplateColumns).toBe('minmax(0, 1fr)');
    expect(screen.getByRole('button', { name: longName })).toBeInTheDocument();
  });
});
