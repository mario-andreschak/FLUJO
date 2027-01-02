import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { FrameWithChats } from '@/frontend/chat/ChatFrame';
import { createChatStore } from '@/frontend/chat/store';
import { ChatStoreProvider } from '@/frontend/chat/store/react';
import { BIG_TUTORIAL_STEPS } from '@/frontend/components/Tour/bigTutorialSteps';
import { TOUR_STEPS } from '@/frontend/components/Tour/tourSteps';
import { FOLDED } from '@/frontend/components/ui/columnWidth';
import { letTheBrowserMeasure } from '../../../helpers/browserParts';
import { stubMatchMedia } from '../../../helpers/scrollStub';
import { StandInDevice, StandInNetwork, StandInServer } from '../../chat/standInServer';

beforeAll(letTheBrowserMeasure);

let tour: Record<string, unknown>;
jest.mock('@/frontend/contexts/TourContext', () => ({ useTour: () => tour }));
jest.mock('next/navigation', () => jest.requireActual('./navigation'));

const nothing = { isActive: false, stepIndex: 0, isBigTutorialActive: false, bigTutorialProgress: { status: 'active', stepId: 'intro' } };
const targets = [
  ...BIG_TUTORIAL_STEPS.map(({ id, path, target }) => ({
    id, path, target, guide: { ...nothing, isBigTutorialActive: true, bigTutorialProgress: { status: 'active', stepId: id } },
  })),
  ...TOUR_STEPS.map(({ id, path, target }, stepIndex) => ({ id, path, target, guide: { ...nothing, isActive: true, stepIndex } })),
].flatMap(({ target, ...step }) => typeof target === 'string' && target.includes('"nav-') ? [{ ...step, target }] : []);

async function openFrame({ path, isWide, isFolded }: { path: string; isWide: boolean; isFolded: boolean }) {
  tour = nothing;
  window.localStorage.clear();
  if (isFolded) window.localStorage.setItem(FOLDED, 'true');
  window.history.replaceState(null, '', path);
  stubMatchMedia(query => isWide && query.includes('min-width: 1000px'));
  const store = createChatStore(new StandInNetwork(new StandInServer()).api(), new StandInDevice().storage());
  const page = () => <ChatStoreProvider create={() => store}><FrameWithChats><p>The page</p></FrameWithChats></ChatStoreProvider>;
  const { rerender } = render(page());
  await act(async () => {});
  return async (guide: Record<string, unknown>) => {
    tour = guide;
    rerender(page());
    await act(async () => {});
  };
}

const click = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });

describe.each(targets)('the guide at "$id"', ({ path, target, guide }) => {
  it.each([
    ['the column is searched', true, false, () => click('Search chats')],
    ['the column is folded', true, true, async () => {}],
    ['the column lies behind the menu button', false, false, async () => {}],
    ['the column behind the menu button is searched', false, false, async () => {
      await click('Open the menu');
      await click('Search chats');
      await click('Close');
    }],
  ])('shows it when %s, and puts the column back', async (_, isWide, isFolded, prepare) => {
    const point = await openFrame({ path, isWide, isFolded });
    await prepare();
    await point(guide);
    const shown = document.querySelector<HTMLElement>(target)!;
    expect(within(shown).getByText(/./)).toBeTruthy();
    expect(screen.queryByRole('search')).toBeNull();
    await point(nothing);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(Boolean(screen.queryByRole('button', { name: 'Make the column wide' }))).toBe(isFolded);
  });

  it('opens the column behind the menu button once its page is there, not over the page before', async () => {
    const point = await openFrame({ path: '/docs', isWide: false, isFolded: false });
    await point(guide);
    expect(screen.queryByRole('dialog')).toBeNull();
    await act(async () => { window.history.pushState(null, '', path); });
    expect(screen.getByRole('dialog')).toContainElement(document.querySelector<HTMLElement>(target));
  });
});
