import React, { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import ModelTurnTimeline from '@/frontend/components/Chat/ModelTurnTimeline';
import type { ModelTurnIndexEntry } from '@/shared/types/modelTurn';

const turns: ModelTurnIndexEntry[] = [0, 1, 2].map(index => ({
  id: `dispatch_${index}`,
  conversationId: 'conversation_1',
  node: { nodeId: `node_${index}`, nodeName: `Node ${index + 1}` },
  modelId: 'model_1',
  modelName: 'Example Model',
  adapter: 'openai',
  operation: 'chat.completions.create',
  timestamp: 1_000 + index,
  outcome: 'completed',
  attempt: index + 1,
  canonicalMessageCount: 2,
  wireMessageCount: 2,
  mediaCount: 0,
  archiveVersion: 1,
}));

function Harness({ onSelect }: { onSelect?: (turn: ModelTurnIndexEntry) => void }) {
  const [selectedId, setSelectedId] = useState(turns[0].id);
  const [followLive, setFollowLive] = useState(false);
  return (
    <ModelTurnTimeline
      turns={turns}
      selectedId={selectedId}
      followLive={followLive}
      unseenCount={2}
      onSelect={(turn, atEnd) => {
        onSelect?.(turn);
        setSelectedId(turn.id);
        setFollowLive(atEnd);
      }}
    />
  );
}

describe('ModelTurnTimeline', () => {
  beforeAll(() => {
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: jest.fn(),
    });
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
      configurable: true,
      value: jest.fn(),
    });
  });

  it('steps by keyboard and automatically follows live at the final marker', () => {
    render(<Harness />);
    const timeline = screen.getByRole('listbox', { name: 'Model turn timeline' });

    expect(screen.getByText('2 new')).toBeInTheDocument();
    fireEvent.keyDown(timeline, { key: 'ArrowRight' });
    expect(screen.getByRole('option', { name: /2\. Node 2/ })).toHaveAttribute('aria-current', 'step');

    fireEvent.keyDown(timeline, { key: 'End' });
    expect(screen.getByRole('option', { name: /3\. Node 3/ })).toHaveAttribute('aria-current', 'step');
    expect(screen.getByText('Live')).toBeInTheDocument();
  });

  it('turns the mouse wheel into sideways steps and never scrolls the rail up or down', () => {
    render(<Harness />);
    const timeline = screen.getByRole('listbox', { name: 'Model turn timeline' });

    expect(fireEvent.wheel(timeline, { deltaY: 120 })).toBe(false);
    expect(screen.getByRole('option', { name: /2\. Node 2/ })).toHaveAttribute('aria-current', 'step');
    expect(fireEvent.wheel(timeline, { deltaX: -60, deltaY: 0 })).toBe(false);
    expect(screen.getByRole('option', { name: /1\. Node 1/ })).toHaveAttribute('aria-current', 'step');
    expect(timeline).toHaveStyle({ overflowY: 'hidden' });
    expect(HTMLElement.prototype.scrollIntoView).not.toHaveBeenCalled();
  });

  it('does nothing when the wheel or keys run past the first or last turn, so the open turn stays shown', () => {
    const onSelect = jest.fn();
    render(<Harness onSelect={onSelect} />);
    const timeline = screen.getByRole('listbox', { name: 'Model turn timeline' });

    fireEvent.wheel(timeline, { deltaY: -120 });
    fireEvent.keyDown(timeline, { key: 'ArrowLeft' });
    fireEvent.keyDown(timeline, { key: 'Home' });
    fireEvent.click(screen.getByRole('option', { name: /1\. Node 1/ }));
    expect(onSelect).not.toHaveBeenCalled();

    fireEvent.keyDown(timeline, { key: 'End' });
    expect(onSelect).toHaveBeenCalledTimes(1);
    fireEvent.wheel(timeline, { deltaY: 120 });
    fireEvent.keyDown(timeline, { key: 'ArrowRight' });
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('option', { name: /3\. Node 3/ })).toHaveAttribute('aria-current', 'step');
  });

  it('moves one turn per swipe-length of trackpad travel and leaves pinch zoom to the browser', () => {
    render(<Harness />);
    const timeline = screen.getByRole('listbox', { name: 'Model turn timeline' });

    for (let tick = 0; tick < 5; tick++) fireEvent.wheel(timeline, { deltaX: 12 });
    expect(screen.getByRole('option', { name: /2\. Node 2/ })).toHaveAttribute('aria-current', 'step');

    expect(fireEvent.wheel(timeline, { deltaY: 120, ctrlKey: true })).toBe(true);
    expect(screen.getByRole('option', { name: /2\. Node 2/ })).toHaveAttribute('aria-current', 'step');
  });
});

