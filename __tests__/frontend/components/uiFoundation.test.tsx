import React, { useEffect, useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { CssBaseline, IconButton, MenuItem, Switch } from '@mui/material';
import { ThemeProvider } from '@mui/material/styles';
import { createAppTheme } from '@/frontend/utils/muiTheme';
import { stubMatchMedia } from '../../helpers/scrollStub';
import {
  ButtonRow,
  ChoiceRow,
  CutText,
  DetailsHead,
  EmptyState,
  Field,
  Fold,
  ItemRow,
  ListAndDetails,
  LongList,
  MainButton,
  MoreMenu,
  PageHead,
  PageLayout,
  Question,
  QuietButton,
  SecondButton,
  SettingRow,
  Sheet,
  SheetFooter,
  StatusLabel,
  UndoToast,
} from '@/frontend/components/ui';

const resizeCallbacks = new Set<() => void>();
const broughtIntoView = jest.fn();

beforeAll(() => {
  global.ResizeObserver = class {
    private readonly notify: () => void;
    constructor(callback: ResizeObserverCallback) {
      this.notify = () => callback([], this as unknown as ResizeObserver);
    }
    observe() { resizeCallbacks.add(this.notify); }
    unobserve() {}
    disconnect() { resizeCallbacks.delete(this.notify); }
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView = broughtIntoView;
});

function setTextWidth(element: HTMLElement, needed: number, available: number) {
  Object.defineProperty(element, 'scrollWidth', { configurable: true, value: needed });
  Object.defineProperty(element, 'clientWidth', { configurable: true, value: available });
  act(() => resizeCallbacks.forEach((notify) => notify()));
}

function renderUi(children: React.ReactNode) {
  return render(<ThemeProvider theme={createAppTheme('light')}>{children}</ThemeProvider>);
}

describe('the theme', () => {
  it('sets the box of every element itself, because inheriting it makes the browser style each element anew', () => {
    renderUi(<><CssBaseline /><div style={{ boxSizing: 'content-box' }}><span>Row</span></div></>);
    expect(screen.getByText('Row')).toHaveStyle({ boxSizing: 'border-box' });
  });
});

describe('PageLayout', () => {
  it('keeps the page title in the shared frame and limits only what comes below it', () => {
    renderUi(<PageLayout title="Help" width={760}><div data-testid="page-body">Answers</div></PageLayout>);
    const layout = screen.getByRole('heading', { level: 1, name: 'Help' }).closest('[data-page-layout]');
    expect(layout).not.toBeNull();
    expect(screen.getByTestId('page-body').closest('[data-page-content]')).toHaveAttribute('data-page-width', '760');
    expect(screen.getByTestId('page-body').closest('[data-page-content]')).not.toContainElement(screen.getByRole('heading', { name: 'Help' }));
  });
});

describe('PageHead', () => {
  it('renders one page heading, with the way back and the state beside it, and an action', () => {
    renderUi(
      <PageHead
        title="Apps"
        leading={<button>Back to apps</button>}
        badge={<span>Draft</span>}
        action={<MainButton>Connect an app</MainButton>}
      />,
    );
    const heading = screen.getByRole('heading', { level: 1, name: 'Apps' });
    expect(heading).not.toContainElement(screen.getByRole('button', { name: 'Back to apps' }));
    expect(heading).not.toContainElement(screen.getByText('Draft'));
    expect(screen.getByRole('button', { name: 'Connect an app' })).toBeInTheDocument();
  });
});

describe('DetailsHead', () => {
  it('keeps the state and actions in the same order for every kind of item', () => {
    renderUi(
      <DetailsHead
        id="calendar"
        name="Calendar"
        about="Ready"
        menu={<button>More</button>}
        switcher={<label>Agents may use it <input type="checkbox" /></label>}
      >
        <MainButton>Open</MainButton>
        <SecondButton>Edit</SecondButton>
      </DetailsHead>,
    );
    expect(screen.getByRole('button', { name: 'Edit' })).toHaveClass('MuiButton-outlined');
    const words = screen.getByText('Calendar').closest('div')?.parentElement?.textContent ?? '';
    expect(['Calendar', 'Ready', 'Open', 'Edit', 'More', 'Agents may use it'].map(word => words.indexOf(word))).toEqual([0, 8, 13, 17, 21, 25]);
  });
});

describe('MoreMenu', () => {
  it('keeps the shared actions in one order, however a page supplied them', () => {
    renderUi(<MoreMenu label="More for Calendar" items={[
      { key: 'delete', label: 'Delete', onSelect: jest.fn() },
      { key: 'link', label: 'Copy link', onSelect: jest.fn() },
      { key: 'share', label: 'Share', onSelect: jest.fn() },
      { key: 'duplicate', label: 'Duplicate', onSelect: jest.fn() },
      { key: 'folder', label: 'Folder', onSelect: jest.fn() },
      { key: 'star', label: 'Star', onSelect: jest.fn() },
    ]} />);
    fireEvent.click(screen.getByRole('button', { name: 'More for Calendar' }));
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Star', 'Folder', 'Duplicate', 'Share', 'Copy link', 'Delete',
    ]);
  });
});

describe('ButtonRow', () => {
  it('puts all buttons below each other as soon as one has no room beside the others', () => {
    renderUi(<ButtonRow data-testid="row"><button>Allow</button><button>Not now</button></ButtonRow>);
    const row = screen.getByTestId('row');
    const [first, second] = screen.getAllByRole('button');
    Object.defineProperty(first, 'offsetHeight', { value: 44 });
    const secondStandsAt = (offsetTop: number) => {
      Object.defineProperty(second, 'offsetTop', { configurable: true, value: offsetTop });
      act(() => resizeCallbacks.forEach((notify) => notify()));
    };
    secondStandsAt(52);
    expect(row).toHaveAttribute('data-below-each-other');
    secondStandsAt(0);
    expect(row).not.toHaveAttribute('data-below-each-other');
  });
});

describe('ListAndDetails', () => {
  function Example({ openAtFirst = false }: { openAtFirst?: boolean }) {
    const [open, setOpen] = React.useState(openAtFirst);
    return (
      <PageLayout title="Agents">
        <ListAndDetails
          list={<><button>First</button><button aria-current={open} onClick={() => setOpen(true)}>Second</button></>}
          details={<><DetailsHead id="second-title" name="Second" /><div>Details</div></>}
          detailsOpen={open}
          onBack={() => setOpen(false)}
        />
      </PageLayout>
    );
  }

  it('moves the focus into the details in the narrow form and back to the row on Back', () => {
    renderUi(<Example />);
    const row = screen.getByRole('button', { name: 'Second' });
    row.focus();
    fireEvent.click(row);
    expect(screen.getByText('Details').closest('[tabindex="-1"]')).toHaveFocus();
    expect(row).not.toBeVisible();
    expect(screen.getByRole('heading', { name: 'Second' }).closest('[data-details-title]')).toContainElement(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByText('Details').closest('[data-details-open]')).toHaveAttribute('data-details-open', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(row).toHaveFocus();
  });

  it('gets wider and narrower with the keys, and keeps that on this device until the edge is clicked twice', () => {
    renderUi(<Example openAtFirst />);
    const edge = screen.getByRole('separator', { name: 'Width of the details', hidden: true });
    const details = edge.closest<HTMLElement>('[data-pane="details"]')!;
    const sizes = (width: number) => () => ({ width }) as DOMRect;
    details.getBoundingClientRect = sizes(400);
    details.parentElement!.getBoundingClientRect = sizes(1_000);
    const kept = () => window.localStorage.getItem('flujo-ui:details:width');
    fireEvent.keyDown(edge, { key: 'ArrowLeft' });
    expect(kept()).toBe('424');
    fireEvent.keyDown(edge, { key: 'End' });
    expect(kept()).toBe('760');
    fireEvent.keyDown(edge, { key: 'Home' });
    expect(kept()).toBe('300');
    fireEvent.doubleClick(edge);
    expect(kept()).toBe('null');
  });

  describe('in a list that is longer than the window', () => {
    /** The second row stands 3,000 px below the top of the list. */
    function openPage(openAtFirst = false) {
      renderUi(<Example openAtFirst={openAtFirst} />);
      const row = screen.getByRole('button', { name: 'Second', hidden: true });
      const list = row.closest<HTMLElement>('[data-pane="list"]')!;
      list.getBoundingClientRect = () => new DOMRect(0, -window.scrollY, 360, 6_000);
      row.getBoundingClientRect = () => new DOMRect(0, 3_000 - window.scrollY, 360, 40);
      return { row, list };
    }

    const openFrom = (place: number, row: HTMLElement) => {
      window.scrollY = place;
      fireEvent.click(row);
    };

    const goBack = () => {
      const button = screen.getByRole('button', { name: 'Back' });
      button.focus();
      fireEvent.click(button);
    };

    beforeEach(() => {
      broughtIntoView.mockClear();
      window.scrollY = 0;
      window.scrollTo = ((_left: number, top: number) => { window.scrollY = top; }) as typeof window.scrollTo;
    });

    it('stands where it stood after Back', () => {
      const { row } = openPage();
      openFrom(2_800, row);
      expect(window.scrollY).toBe(0);
      goBack();
      expect(row).toHaveFocus();
      expect(window.scrollY).toBe(2_800);
      expect(broughtIntoView).not.toHaveBeenCalled();
    });

    it('shows the row that gets the focus on Back when the page began with the details', () => {
      const { row } = openPage(true);
      goBack();
      expect(row).toHaveFocus();
      expect(broughtIntoView.mock.contexts).toEqual([row]);
    });

    it('returns to a place only once', () => {
      const { row, list } = openPage();
      openFrom(2_800, row);
      goBack();
      list.style.display = 'block';
      openFrom(2_900, row);
      goBack();
      expect(row).toHaveFocus();
      expect(window.scrollY).toBe(2_900);
    });
  });
});

describe('ListAndDetails whose details have no head of their own', () => {
  it('still shows one way back', () => {
    const onBack = jest.fn();
    const page = (details: React.ReactNode) => <ListAndDetails list="List" details={details} detailsOpen onBack={onBack} />;
    const { rerender } = renderUi(page(<div key="step">A step</div>));
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(onBack).toHaveBeenCalledTimes(1);
    rerender(<ThemeProvider theme={createAppTheme('light')}>{page(<DetailsHead key="agent" id="agent" name="An agent" />)}</ThemeProvider>);
    expect(screen.getAllByRole('button', { name: 'Back' })).toHaveLength(1);
    rerender(<ThemeProvider theme={createAppTheme('light')}>{page(<div key="step">A step</div>)}</ThemeProvider>);
    expect(screen.getAllByRole('button', { name: 'Back' })).toHaveLength(1);
  });
});

describe('ListAndDetails when the open row goes away', () => {
  it('gives the focus to the row that is shown now, never to the whole list', () => {
    const page = (names: string[], open?: string) => (
      <ThemeProvider theme={createAppTheme('light')}>
        <ListAndDetails
          list={names.map(name => <ItemRow key={name} selected={name === (open ?? names[1])} onSelect={jest.fn()} primary={name} />)}
          details={<input key={open ?? names[1]} aria-label="Name" />}
          detailsOpen={open !== undefined}
          suggested
          onBack={jest.fn()}
        />
      </ThemeProvider>
    );
    const { rerender } = render(page(['First', 'Second', 'Third'], 'Second'));
    screen.getByRole('button', { name: 'Second', hidden: true }).focus();
    screen.getByRole('textbox', { name: 'Name' }).focus();
    rerender(page(['First', 'Third']));
    expect(screen.getByRole('button', { name: 'Third' })).toHaveFocus();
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

  it('keeps room for secondary facts that are still being read', () => {
    const { rerender } = renderUi(<ItemRow roomy primary="Calendar" secondaryLines={2} />);
    expect(screen.getByText('Calendar').closest('[data-row-text]')?.querySelector('[data-row-secondary]')).toHaveStyle({ minHeight: '2.86em' });
    rerender(<ThemeProvider theme={createAppTheme('light')}><ItemRow roomy primary="Calendar" secondary="Used by five agents" secondaryLines={2} /></ThemeProvider>);
    expect(screen.getByText('Used by five agents')).toHaveAttribute('data-row-secondary');
  });

  it('keeps a menu button of its own beside the clickable part', () => {
    const onSelect = jest.fn();
    const onMenu = jest.fn();
    renderUi(
      <ItemRow
        onSelect={onSelect}
        primary="Calendar"
        trailing={<IconButton aria-label="More for Calendar" onClick={onMenu}>...</IconButton>}
      />,
    );
    const menu = screen.getByRole('button', { name: 'More for Calendar' });
    expect(screen.getByRole('button', { name: 'Calendar' })).not.toContainElement(menu);
    fireEvent.click(menu);
    expect(onMenu).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('is a link when it leads to a page', () => {
    renderUi(<ItemRow href="/mcp?server=calendar" primary="Calendar" />);
    expect(screen.getByRole('link', { name: 'Calendar' })).toHaveAttribute('href', '/mcp?server=calendar');
  });
});

describe('ItemRow with an address and a choice', () => {
  it('chooses on a plain click and leaves the address to a new tab', () => {
    const onSelect = jest.fn();
    renderUi(<ItemRow primary="Claude" state={<span>41 % left</span>} href="/models?edit=claude" onSelect={onSelect} />);
    const row = screen.getByRole('link', { name: 'Claude 41 % left' });
    expect(fireEvent.click(row, { ctrlKey: true })).toBe(true);
    expect(onSelect).not.toHaveBeenCalled();
    expect(fireEvent.click(row)).toBe(false);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });
});

describe('Fold', () => {
  it('makes its content when it opens, and says whether it is open', () => {
    const Folded = () => {
      const [open, setOpen] = React.useState(false);
      return <Fold title="Technical details" open={open} onToggle={setOpen}><p>Address</p></Fold>;
    };
    renderUi(<Folded />);
    const head = screen.getByRole('button', { name: 'Technical details' });
    expect(head).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Address')).not.toBeInTheDocument();
    fireEvent.click(head);
    expect(head).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Address')).toBeInTheDocument();
  });
});

describe('LongList', () => {
  it('makes the first rows, the wanted one, and more when the end comes near', () => {
    let reachEnd: () => void = () => undefined;
    global.IntersectionObserver = class {
      constructor(callback: IntersectionObserverCallback) {
        reachEnd = () => callback([{ isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
      }
      observe() {}
      disconnect() {}
    } as unknown as typeof IntersectionObserver;
    const items = Array.from({ length: 2_000 }, (_, index) => index);
    const view = renderUi(<LongList main items={items} itemKey={String}>{item => item}</LongList>);
    expect(screen.getAllByRole('listitem')).toHaveLength(100);
    act(() => reachEnd());
    expect(screen.getAllByRole('listitem')).toHaveLength(200);
    view.unmount();
    renderUi(<LongList main items={items} itemKey={String} atLeast={1_500}>{item => item}</LongList>);
    expect(screen.getByText('1500')).toBeInTheDocument();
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
    const status = screen.getByText(label).parentElement!;
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(status.querySelector('[aria-hidden="true"]')?.textContent).not.toBe('');
    unmount();
  });
});

describe('Field', () => {
  it('associates its label, help, and error with the input', () => {
    renderUi(<Field label="Name" help="People will see this" error="Try another name" />);
    const input = screen.getByRole('textbox', { name: 'Name' });
    expect(input).toHaveAccessibleDescription(/Try another name.*People will see this/);
    expect(input).toBeInvalid();
    expect(screen.getByRole('alert')).toHaveTextContent('Try another name');
  });

  it('keeps required fields required without putting an asterisk beside the name', () => {
    renderUi(<Field required label="Name" />);
    expect(screen.getByRole('textbox', { name: 'Name' })).toBeRequired();
    expect(screen.getByText('Name')).not.toHaveTextContent('*');
  });

  it('keeps what the caller sets on the input', () => {
    renderUi(<Field label="Name" help="Short" slotProps={{ htmlInput: { maxLength: 80, 'data-kind': 'name' } }} />);
    const input = screen.getByRole('textbox', { name: 'Name' });
    expect(input).toHaveAttribute('maxlength', '80');
    expect(input).toHaveAttribute('data-kind', 'name');
    expect(input).toHaveAccessibleDescription('Short');
  });

  it('names a choice list by its label', () => {
    renderUi(<Field select label="Colour" defaultValue="red"><MenuItem value="red">Red</MenuItem></Field>);
    expect(screen.getByRole('combobox', { name: /Colour/ })).toHaveTextContent('Red');
  });
});

describe('SettingRow', () => {
  it('names and describes the switch in its row, and a click on the words flips it', () => {
    const onChange = jest.fn();
    renderUi(
      <SettingRow label="Allow notifications" description="Tell me when work needs me">
        {({ id, descriptionId }) => (
          <Switch onChange={onChange} slotProps={{ input: { id, 'aria-describedby': descriptionId } }} />
        )}
      </SettingRow>,
    );
    const control = screen.getByRole('switch', { name: 'Allow notifications' });
    expect(control).toHaveAccessibleDescription('Tell me when work needs me');
    fireEvent.click(screen.getByText('Allow notifications'));
    expect(onChange).toHaveBeenCalledTimes(1);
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
  const NAME = 'A very long project name that must remain available';

  it('shows the full name on hover and focus when it is cut, and Escape closes it', async () => {
    renderUi(<CutText>{NAME}</CutText>);
    const text = screen.getByText(NAME);
    setTextWidth(text, 400, 120);
    expect(text).toHaveAttribute('tabindex', '0');
    expect(text).not.toHaveAttribute('title');
    expect(text).not.toHaveAttribute('aria-label');

    fireEvent.mouseOver(text);
    expect(await screen.findByRole('tooltip')).toHaveTextContent(NAME);
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument());
  });

  it('can keep the end of a name, where similar names differ, and still tells the whole one', async () => {
    renderUi(<CutText keepEnd={3} data-testid="name">Worker of the night shift 07</CutText>);
    const text = screen.getByTestId('name');
    expect(text).toHaveTextContent(/^Worker of the night shift 07$/);
    expect(text.lastElementChild).toHaveTextContent('07');
    setTextWidth(text.firstElementChild as HTMLElement, 400, 120);
    fireEvent.mouseOver(text);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Worker of the night shift 07');
  });

  it('is ordinary text when the name fits', () => {
    jest.useFakeTimers();
    renderUi(<CutText>{NAME}</CutText>);
    const text = screen.getByText(NAME);
    setTextWidth(text, 120, 120);
    expect(text).not.toHaveAttribute('tabindex');
    fireEvent.mouseOver(text);
    act(() => { jest.advanceTimersByTime(5_000); });
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    jest.useRealTimers();
  });

  it('adds no second stop inside a row: focus on the row shows the name, and the hint lets clicks through', async () => {
    const onSelect = jest.fn();
    renderUi(<ItemRow onSelect={onSelect} primary={<CutText>{NAME}</CutText>} />);
    const text = screen.getByText(NAME);
    setTextWidth(text, 400, 120);
    expect(text).not.toHaveAttribute('tabindex');
    const row = screen.getByRole('button', { name: NAME });
    jest.spyOn(row, 'matches').mockReturnValue(true);
    act(() => row.focus());
    const hint = await screen.findByRole('tooltip');
    expect(hint).toHaveTextContent(NAME);
    expect(hint).not.toHaveClass('MuiTooltip-popperInteractive');
    act(() => row.blur());
    await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument());
    fireEvent.click(text);
    expect(onSelect).toHaveBeenCalledTimes(1);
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

  function renderToasts() {
    const onUndo = jest.fn();
    const onDismiss = jest.fn();
    const { container } = renderUi(
      <UndoToast
        items={[
          { id: 'first', message: 'Deleted calendar', onUndo },
          { id: 'second', message: 'Deleted notes', onUndo },
        ]}
        onDismiss={onDismiss}
      />,
    );
    return { onUndo, onDismiss, container, first: screen.getByText('Deleted calendar').parentElement! };
  }
  const pass = (ms: number) => act(() => { jest.advanceTimersByTime(ms); });
  const goOn = () => fireEvent.pointerDown(document.body);

  it('stacks messages in one announced place, offers Undo and Close, and goes after ten seconds', () => {
    const { onUndo, onDismiss } = renderToasts();
    goOn();
    expect(document.querySelectorAll('[aria-live], [role="status"]')).toHaveLength(1);

    fireEvent.click(screen.getAllByRole('button', { name: 'Undo' })[1]);
    expect(onUndo).toHaveBeenCalledWith('second');
    expect(screen.getByText('Brought back').closest('[aria-live]')).not.toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[1]);
    expect(onDismiss).toHaveBeenCalledWith('second');

    pass(9_999);
    expect(onDismiss).not.toHaveBeenCalledWith('first');
    pass(1);
    expect(onDismiss).toHaveBeenCalledWith('first');
  });

  it('stays until the person did something else, and Tab or an arrow is nothing else', () => {
    const { onDismiss } = renderToasts();
    fireEvent.keyDown(document.body, { key: 'Tab' });
    fireEvent.keyDown(document.body, { key: 'ArrowDown' });
    pass(60_000);
    expect(onDismiss).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: 'a' });
    pass(1);
    expect(onDismiss).toHaveBeenCalledTimes(2);
  });

  it('says in one line what was done, and below it what else is to know', () => {
    const show = (more?: string) => <UndoToast items={[{ id: 'one', message: '“Weekly report” deleted', more, onUndo: jest.fn() }]} onDismiss={jest.fn()} />;
    const { rerender } = render(show('One chat keeps its copy.'));
    expect(screen.getByText('One chat keeps its copy.').previousElementSibling).toHaveTextContent(/^“Weekly report” deleted$/);
    rerender(show());
    expect(screen.getByText('“Weekly report” deleted').nextElementSibling).toBeNull();
  });

  it('is undone with the key it names, except where a field has its own Undo', () => {
    const { onUndo } = renderToasts();
    expect(screen.getAllByText('Ctrl+Z')).toHaveLength(2);
    const field = document.body.appendChild(document.createElement('textarea'));
    field.value = 'Something typed';
    fireEvent.keyDown(field, { key: 'z', ctrlKey: true });
    expect(onUndo).not.toHaveBeenCalled();
    field.remove();
    expect(fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true })).toBe(false);
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(onUndo).toHaveBeenCalledWith('second');
  });

  it('is undone with the key while a box to tick has the focus', () => {
    const { onUndo } = renderToasts();
    const box = document.body.appendChild(document.createElement('input'));
    box.type = 'checkbox';
    fireEvent.keyDown(box, { key: 'z', ctrlKey: true });
    box.remove();
    expect(onUndo).toHaveBeenCalledWith('second');
  });

  it('makes one pile of all that is offered on the page, and the key takes the newest first', () => {
    const undone: string[] = [];
    function Part({ name }: { name: string }) {
      const [items, setItems] = useState<string[]>([]);
      return (
        <>
          <button onClick={() => setItems(all => [...all, `${name} ${all.length + 1}`])}>{name}</button>
          <UndoToast
            items={items.map(id => ({ id, message: `Deleted ${id}`, onUndo: () => { undone.push(id); setItems(all => all.filter(item => item !== id)); } }))}
            onDismiss={() => {}}
          />
        </>
      );
    }
    renderUi(<><Part name="app" /><Part name="chat" /></>);
    for (const name of ['chat', 'app', 'chat']) fireEvent.click(screen.getByRole('button', { name }));
    const said = document.querySelectorAll('[aria-live]');
    expect(said).toHaveLength(1);
    expect([...said[0].children].map(({ firstChild }) => firstChild?.textContent)).toEqual(['Deleted chat 1', 'Deleted app 1', 'Deleted chat 2']);
    for (let presses = 0; presses < 3; presses += 1) fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
    expect(undone).toEqual(['chat 2', 'app 1', 'chat 1']);
  });

  it('stays while the focus is inside, also when the pointer leaves', () => {
    const { onDismiss, first } = renderToasts();
    goOn();
    pass(6_000);
    fireEvent.mouseEnter(first);
    act(() => screen.getAllByRole('button', { name: 'Undo' })[0].focus());
    fireEvent.mouseLeave(first);
    pass(20_000);
    expect(onDismiss).not.toHaveBeenCalledWith('first');

    act(() => (document.activeElement as HTMLElement).blur());
    pass(3_999);
    expect(onDismiss).not.toHaveBeenCalledWith('first');
    pass(1);
    expect(onDismiss).toHaveBeenCalledWith('first');
  });

  it('stays while the pointer is on it, also when the focus leaves', () => {
    const { onDismiss, first } = renderToasts();
    goOn();
    act(() => screen.getAllByRole('button', { name: 'Undo' })[0].focus());
    fireEvent.mouseEnter(first);
    act(() => (document.activeElement as HTMLElement).blur());
    pass(20_000);
    expect(onDismiss).not.toHaveBeenCalledWith('first');
    fireEvent.mouseLeave(first);
    pass(10_000);
    expect(onDismiss).toHaveBeenCalledWith('first');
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

  it('is a window of its own, not a panel at the edge', () => {
    renderUi(<Sheet open title="App details" onClose={jest.fn()}>Details</Sheet>);
    expect(document.querySelector('.MuiDrawer-root')).toBeNull();
    expect(screen.getByRole('dialog', { name: 'App details' })).toHaveClass('MuiDialog-paper');
  });

  it('gives every form one last row with its main action at the end', () => {
    renderUi(<Sheet open title="New app" onClose={jest.fn()}><SheetFooter><MainButton>Add</MainButton></SheetFooter></Sheet>);
    const footer = screen.getByRole('button', { name: 'Add' }).closest('[data-sheet-footer]');
    expect(footer).toHaveStyle({ justifyContent: 'flex-end' });
    expect(screen.getByRole('dialog', { name: 'New app' })).toContainElement(footer as HTMLElement);
  });
});

describe('ChoiceRow', () => {
  it('always has a sign, a name, one line, and the arrow that opens it', () => {
    renderUi(<ChoiceRow icon={<span data-testid="choice-sign">+</span>} name="Another provider" about="Use its address" onChoose={jest.fn()} />);
    const row = screen.getByRole('button', { name: /Another provider Use its address/ }).parentElement!;
    expect(row).toContainElement(screen.getByTestId('choice-sign'));
    expect(row.querySelector('[data-choice-arrow]')).toBeInTheDocument();
  });
});

it.each([['left'], [undefined]] as const)('shows a message inside the open sheet (%s), where the page behind it cannot be reached', side => {
  const items = [{ id: 'a', message: 'Removed', onUndo: jest.fn() }];
  const view = (open: boolean) => (
    <ThemeProvider theme={createAppTheme('light')}>
      <Sheet open={open} side={side} title="App details" onClose={jest.fn()}>Details</Sheet>
      <UndoToast items={items} onDismiss={jest.fn()} />
    </ThemeProvider>
  );
  const { rerender } = render(view(true));
  expect(screen.getByRole('dialog', { name: 'App details' })).toContainElement(screen.getByRole('button', { name: 'Undo' }));
  rerender(view(false));
  expect(screen.getByText('Removed').closest('[role="dialog"]')).toBeNull();
});

const windows = Object.entries({
  'a sheet at the left': (open: boolean, content?: React.ReactNode) => <Sheet open={open} side="left" title="App details" onClose={() => {}}>{content}</Sheet>,
  'a sheet at the right': (open: boolean, content?: React.ReactNode) => <Sheet open={open} title="App details" onClose={() => {}}>{content}</Sheet>,
  'a question': (open: boolean, content?: React.ReactNode) => (
    <Question open={open} title="App details" actionLabel="Remove" safeLabel="Keep it" onAction={() => {}} onClose={() => {}}>{content}</Question>
  ),
});

it('takes a window away at once from somebody who wants less motion', async () => {
  const view = (open: boolean) => <ThemeProvider theme={createAppTheme('light')}><Sheet open={open} title="App details" onClose={() => {}}>Details</Sheet></ThemeProvider>;
  const { rerender } = render(view(true));
  rerender(view(false));
  await act(async () => { await new Promise(done => setTimeout(done)); });
  expect(screen.queryByText('Details')).toBeNull();
});

describe('windows that fade away', () => {
  let asBefore: () => void;
  beforeEach(() => { asBefore = stubMatchMedia(() => false, { withMotion: true }); });
  afterEach(() => asBefore());

  it.each(windows)('have a new content when %s opens again while it still fades away', (_, draw) => {
    function Note() {
      const [words, setWords] = useState('');
      return <input aria-label="Note" value={words} onChange={({ target }) => setWords(target.value)} />;
    }
    const view = (open: boolean) => <ThemeProvider theme={createAppTheme('light')}>{draw(open, <Note />)}</ThemeProvider>;
    const { rerender } = render(view(true));
    fireEvent.change(screen.getByLabelText('Note'), { target: { value: 'The first one' } });
    rerender(view(false));
    expect(screen.getByLabelText('Note')).toHaveValue('The first one');
    rerender(view(true));
    expect(screen.getByLabelText('Note')).toHaveValue('');
  });

  it.each(windows)('give the page back when %s closes before it was drawn', async (_, draw) => {
    function ClosesAtOnce() {
      const [open, setOpen] = useState(false);
      useEffect(() => { if (open) setOpen(false); }, [open]);
      return <><QuietButton onClick={() => setOpen(true)}>Open</QuietButton>{draw(open)}</>;
    }
    renderUi(<ClosesAtOnce />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open' })); });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Open' })).toBeInTheDocument();
  });

  it.each(windows)('give the page back while %s still fades away', (_, draw) => {
    const view = (open: boolean) => <ThemeProvider theme={createAppTheme('light')}><QuietButton>Open</QuietButton>{draw(open)}</ThemeProvider>;
    const { rerender } = render(view(true));
    expect(screen.queryByRole('button', { name: 'Open' })).toBeNull();
    rerender(view(false));
    expect(screen.getByRole('button', { name: 'Open' })).toBeInTheDocument();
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
