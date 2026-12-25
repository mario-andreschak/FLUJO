import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';

jest.mock('@mui/material', () => {
  const actual = jest.requireActual('@mui/material');
  return { ...actual, useMediaQuery: () => true };
});

jest.mock('@/frontend/contexts/StorageContext', () => ({
  useStorage: () => ({ settings: {}, globalEnvVars: {} }),
}));

jest.mock('@/frontend/components/shared/GlobalReferenceEditor', () => ({
  __esModule: true,
  default: ({
    value,
    onChange,
    placeholder,
    ariaLabel,
    disabled,
  }: {
    value: string;
    onChange: (value: string) => void;
    placeholder: string;
    ariaLabel: string;
    disabled?: boolean;
  }) => (
    <textarea
      aria-label={ariaLabel}
      value={value}
      placeholder={placeholder}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
}));

jest.mock('@/frontend/components/Chat/FlowNodePicker', () => ({
  __esModule: true,
  default: () => null,
}));

import ChatInput from '@/frontend/components/Chat/ChatInput';

describe('ChatInput phone layout', () => {
  it('moves advanced run controls into a bottom sheet', async () => {
    const onApprovalLevelChange = jest.fn();
    const onToggleDebugger = jest.fn();

    render(
      <ChatInput
        onSendMessage={() => undefined}
        onApprovalLevelChange={onApprovalLevelChange}
        onToggleDebugger={onToggleDebugger}
      />,
    );

    expect(screen.queryByLabelText('When it asks you')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Run options' }));

    const sheet = await screen.findByRole('dialog', { name: 'Run options' });
    expect(within(sheet).getByLabelText('When it asks you')).toBeInTheDocument();
    // The debugger is now ONE toggle (no "run in debugger" checkbox): pressing
    // it opens the debugger panel straight away.
    const debuggerChip = within(sheet).getByText(
      'Open the debugger: pauses the next step, or attaches to the run in progress',
    );
    expect(debuggerChip).toBeInTheDocument();

    fireEvent.change(within(sheet).getByLabelText('When it asks you'), { target: { value: 'ask' } });
    expect(onApprovalLevelChange).toHaveBeenCalledWith('ask');

    fireEvent.click(debuggerChip);
    expect(onToggleDebugger).toHaveBeenCalled();
  });

  it.each(['Attach files', 'Record audio', 'Run options', 'Send message'])('lets a click through the hint of "%s", which can lie on the button', async (name) => {
    render(<ChatInput onSendMessage={() => undefined} onApprovalLevelChange={() => undefined} />);

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Hello' } });
    fireEvent.mouseOver(screen.getByRole('button', { name }));

    expect(await screen.findByRole('tooltip')).not.toHaveClass('MuiTooltip-popperInteractive');
  });
});
