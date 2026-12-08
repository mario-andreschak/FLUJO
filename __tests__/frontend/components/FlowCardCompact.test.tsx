/**
 * Agent cards on the dashboard (#1569): the compact list really is compact
 * (no step preview), and a card no longer shows "0 signals".
 */
import { render, screen } from '@testing-library/react';
import type { Flow } from '@/shared/types/flow';
import FlowCard from '@/frontend/components/Flow/FlowDashboard/FlowCard';

const flow = {
  id: 'flow-1',
  name: 'Morning report',
  nodes: [
    { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { type: 'start', label: 'Start', properties: {} } },
    { id: 'writer', type: 'process', position: { x: 240, y: 0 }, data: { type: 'process', label: 'Write the report', properties: {} } },
  ],
  edges: [{ id: 'e1', source: 'start', target: 'writer' }],
} as unknown as Flow;

describe('agent card', () => {
  it('shows the step preview, named by step, in the normal grid', () => {
    const { container } = render(<FlowCard flow={flow} selected={false} onSelect={jest.fn()} />);
    expect(screen.getByRole('button', { name: 'Open Morning report' })).toBeInTheDocument();
    const titles = [...container.querySelectorAll('svg g > title')].map((title) => title.textContent);
    expect(titles).toEqual(['Start', 'Write the report']);
    expect(container.querySelector('svg text')).toBeNull();
  });

  it('leaves the preview out in the compact list', () => {
    render(<FlowCard flow={flow} selected={false} onSelect={jest.fn()} compact />);
    expect(screen.getByText('Morning report')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open Morning report' })).not.toBeInTheDocument();
  });

  it('does not show a signal count of zero', () => {
    render(<FlowCard flow={flow} selected={false} onSelect={jest.fn()} />);
    expect(screen.queryByText(/\b0 signals\b/)).not.toBeInTheDocument();
  });
});
