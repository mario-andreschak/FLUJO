/** @jest-environment jsdom */

import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { ThemeProvider } from '@mui/material/styles';
import { createAppTheme } from '@/frontend/utils/muiTheme';
import PageHeader from '@/frontend/components/shared/PageHeader';
import {
  CutText,
  EmptyState,
  Field,
  ItemRow,
  ListAndDetails,
  MainButton,
  PageHead,
  Question,
  QuietButton,
  SettingRow,
  Sheet,
  StatusLabel,
  UndoToast,
} from '@/frontend/components/ui';

function renderUi(children: React.ReactNode) {
  return render(<ThemeProvider theme={createAppTheme('light')}>{children}</ThemeProvider>);
}

describe('PageHead', () => {
  it('renders one page heading and an upper action', () => {
    renderUi(<PageHead title="Apps" action={<MainButton>Connect an app</MainButton>} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Apps' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Connect an app' })).toBeInTheDocument();
  });

  it('wraps several actions within a narrow page', () => {
    renderUi(
      <PageHead
        title="Apps"
        action={(
          <>
            <QuietButton>Import</QuietButton>
            <QuietButton>Export</QuietButton>
            <MainButton>Connect an app</MainButton>
          </>
        )}
      />,
    );
    const actions = screen.getByTestId('page-head-actions');
    expect(actions).toHaveStyle('display: flex; flex-wrap: wrap; width: 100%');
    expect(actions.parentElement).toHaveStyle('flex-direction: column');
  });
});

describe('PageHeader compatibility', () => {
  it('uses PageHead and does not render the old eyebrow line', () => {
    renderUi(<PageHeader title="Models" eyebrow="Step 1" actions={<MainButton>Add a model</MainButton>} />);
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.queryByText('Step 1')).not.toBeInTheDocument();
  });
});

describe('ListAndDetails', () => {
  it('uses its own width and Back closes the details', () => {
    const onBack = jest.fn();
    renderUi(
      <ListAndDetails
        list={<div>List</div>}
        details={<div>Details</div>}
        detailsOpen
        onBack={onBack}
      />,
    );
    expect(screen.getByTestId('list-and-details')).toHaveStyle({ containerType: 'inline-size' });
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});

describe('ItemRow', () => {
  it('is keyboard reachable and marks the selected item', () => {
    const onSelect = jest.fn();
    renderUi(<ItemRow selected onSelect={onSelect} primary="Calendar" secondary="Ready" />);
    const row = screen.getByRole('button', { name: /Calendar/ });
    expect(row).toHaveAttribute('aria-current', 'true');
    fireEvent.click(row);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });
});

describe('StatusLabel', () => {
  it.each([
    ['needs-you', 'Needs you'],
    ['working', 'Working'],
    ['paused', 'Paused'],
    ['done', 'Done'],
    ['failed', 'Failed'],
  ] as const)('shows a sign and word for %s', (state, label) => {
    const { unmount } = renderUi(<StatusLabel state={state} label={label} />);
    const status = screen.getByRole('status', { name: label });
    expect(status.textContent).toContain(label);
    expect(status.querySelector('[aria-hidden="true"]')?.textContent).not.toBe('');
    unmount();
  });
});

describe('Field', () => {
  it('associates its label, help, and error with the input', () => {
    renderUi(<Field label="Name" help="People will see this" error="Try another name" />);
    const input = screen.getByRole('textbox', { name: 'Name' });
    expect(input).toHaveAccessibleDescription(/People will see this.*Try another name/);
  });
});

describe('SettingRow', () => {
  it('keeps a wrapping label and description next to its control', () => {
    renderUi(
      <SettingRow label="Allow notifications" description="Tell me when work needs me">
        <input type="checkbox" aria-label="Allow notifications" />
      </SettingRow>,
    );
    expect(screen.getByText('Tell me when work needs me')).toBeInTheDocument();
    expect(screen.getByRole('checkbox')).toBeInTheDocument();
  });
});

describe('QuietButton and MainButton', () => {
  it('render ordinary named buttons', () => {
    renderUi(
      <>
        <QuietButton>Cancel</QuietButton>
        <MainButton>Save changes</MainButton>
      </>,
    );
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeInTheDocument();
  });
});

describe('CutText', () => {
  it('keeps the full value available on hover, focus, and touch while clamping lines', async () => {
    renderUi(<CutText lines={2}>A very long project name that must remain available</CutText>);
    const text = screen.getByText('A very long project name that must remain available');
    expect(text).toHaveAttribute('tabindex', '0');
    expect(text).toHaveAttribute('title', 'A very long project name that must remain available');
    expect(text).toHaveStyle({ WebkitLineClamp: '2' });
    fireEvent.touchStart(text);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('A very long project name that must remain available');
  });
});

describe('EmptyState', () => {
  it('requires a title and an action in its rendered contract', () => {
    renderUi(<EmptyState title="No apps yet" action={<MainButton>Connect an app</MainButton>} />);
    expect(screen.getByRole('heading', { name: 'No apps yet' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Connect an app' })).toBeInTheDocument();
  });
});

describe('UndoToast', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('stacks messages, offers Undo, and closes each after ten active seconds', () => {
    const onUndo = jest.fn();
    const onDismiss = jest.fn();
    renderUi(
      <UndoToast
        items={[
          { id: 'first', message: 'Deleted calendar', onUndo },
          { id: 'second', message: 'Deleted notes', onUndo },
        ]}
        onDismiss={onDismiss}
      />,
    );

    expect(screen.getAllByRole('status')).toHaveLength(2);
    const first = screen.getByText('Deleted calendar').closest('[data-undo-toast]');
    fireEvent.mouseEnter(first!);
    act(() => jest.advanceTimersByTime(10_000));
    expect(onDismiss).not.toHaveBeenCalledWith('first');
    fireEvent.mouseLeave(first!);
    act(() => jest.advanceTimersByTime(10_000));
    expect(onDismiss).toHaveBeenCalledWith('first');

    fireEvent.click(screen.getAllByRole('button', { name: 'Undo' })[1]);
    expect(onUndo).toHaveBeenCalledWith('second');
  });
});

describe('Sheet', () => {
  it('is a named dialog with a catalog Close action', () => {
    const onClose = jest.fn();
    renderUi(<Sheet open title="App details" onClose={onClose}>Details</Sheet>);
    expect(screen.getByRole('dialog', { name: 'App details' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('Question', () => {
  it('opens as a small dialog with focus on the safe choice', () => {
    renderUi(
      <Question
        open
        title="Remove this machine?"
        description="It cannot be brought back."
        actionLabel="Remove"
        safeLabel="Keep it"
        onAction={jest.fn()}
        onClose={jest.fn()}
      />,
    );
    expect(screen.getByRole('dialog', { name: 'Remove this machine?' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Keep it' })).toHaveFocus();
  });
});
