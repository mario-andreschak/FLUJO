import { fireEvent, render, screen } from '@testing-library/react';
import type { Flow } from '@/shared/types/flow';
import FlowCard from '@/frontend/components/Flow/FlowDashboard/FlowCard';

jest.mock('@/frontend/components/shared/AllowanceBar', () => ({ __esModule: true, default: () => null }));

const agent = { id: 'a', name: 'Morning report', description: 'Reads the news', nodes: [], edges: [] } as unknown as Flow;

it('picks an agent with one click, and its star does not pick it', () => {
  const [onSelect, onToggleFavorite] = [jest.fn(), jest.fn()];
  render(<FlowCard flow={agent} selected={false} onSelect={onSelect} onToggleFavorite={onToggleFavorite} />);
  fireEvent.click(screen.getByRole('button', { name: 'Add to favorites' }));
  expect(onToggleFavorite).toHaveBeenCalledWith('a');
  expect(onSelect).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Morning report Reads the news' }));
  expect(onSelect).toHaveBeenCalledWith('a');
});
