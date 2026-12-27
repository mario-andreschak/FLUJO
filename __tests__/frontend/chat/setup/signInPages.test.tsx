/** @jest-environment ./jest.environment.jsdom.cjs */
import { RequestError } from '@/frontend/utils/request';
import { refusal } from '@/shared/refusal';
import '@testing-library/jest-dom';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { ConnectMenu, ConnectPage } from '@/frontend/chat/setup/ConnectPages';
import { ConnectSheet } from '@/frontend/chat/setup/ConnectSheet';
import { createConnecting, type SetupComputer } from '@/frontend/chat/setup/connecting';
import type { SetupServices } from '@/frontend/chat/setup/services';
import { knownWorkspaces } from '@/frontend/utils/knownWorkspaces';
import type { ChatGptSignInNow } from '@/shared/types/model/chatGptSignIn';
import type { Model } from '@/shared/types/model';
import { heldAnswer, showPart } from './setupPage';
import { thisComputer as here, waitingFor } from './standInServices';
import { showDetails } from '../../../helpers/showDetails';

let mockIsOpenedHere = true;
jest.mock('@/shared/utils/elicitationUrl', () => ({ ...jest.requireActual<object>('@/shared/utils/elicitationUrl'), isLocalHost: () => mockIsOpenedHere }));
beforeEach(() => { mockIsOpenedHere = true; });

const chatgpt: Model = { id: 'gpt', name: 'gpt', displayName: 'GPT', ApiKey: '' };
const claude: Model = { id: 'claude', name: 'sonnet', displayName: 'Claude Sonnet', ApiKey: '' };

const button = (name: string | RegExp) => screen.findByRole('button', { name });
const link = (name: string) => screen.findByRole('link', { name });
const codeIsShown = () => waitFor(() => expect(screen.getByRole('status', { name: 'Code for the sign-in' })).toHaveTextContent('ABCD-12345'));

describe('ChatGPT', () => {
  /** Codex as the test lets it answer. */
  function codex() {
    const attempts: Array<{ way: string; say(now: ChatGptSignInNow): void; isLeft(): boolean }> = [];
    let isSignedIn = false;
    const services: Partial<SetupServices> = {
      connectSubscription: async () => isSignedIn ? chatgpt : undefined,
      signInToChatGpt: (way, onNow, signal) => new Promise(resolve => {
        signal.addEventListener('abort', () => resolve(false));
        attempts.push({
          way,
          isLeft: () => signal.aborted,
          say: now => act(() => {
            onNow(now);
            if (now.state === 'signedIn') isSignedIn = true;
            if (now.state !== 'waiting') resolve(now.state === 'signedIn');
          }),
        });
        onNow(waitingFor(way));
      }),
    };
    return { attempts, services, signInElsewhere: () => { isSignedIn = true; } };
  }

  const open = async (services: Partial<SetupServices>, more: { isAgain?: boolean } = {}) => {
    const onConnected = jest.fn();
    const page = await showPart(<ConnectPage connection="chatgpt" onConnected={onConnected} {...more} />, { services });
    return { ...page, onConnected };
  };

  test('one click opens the page of OpenAI, and FLUJO goes on by itself', async () => {
    const { attempts, services } = codex();
    const { onConnected } = await open(services);
    const signIn = await link('Sign in with ChatGPT');
    expect(signIn).toHaveAttribute('href', 'https://auth.openai.com/oauth/authorize?state=made-up');
    expect(signIn).toHaveAttribute('target', '_blank');
    expect(signIn).toHaveAttribute('rel', expect.stringContaining('noopener'));
    expect(screen.queryByText('codex login')).not.toBeInTheDocument();
    fireEvent.click(signIn);
    expect(screen.getByRole('status')).toHaveTextContent(/^FLUJO waits for your sign-in/);
    expect(await link('Open the page again')).toHaveAttribute('href', signIn.getAttribute('href'));
    attempts[0].say({ state: 'signedIn' });
    await waitFor(() => expect(onConnected).toHaveBeenCalledWith({ kind: 'ai', id: 'gpt', name: 'GPT' }));
    expect(onConnected).toHaveBeenCalledTimes(1);
  });

  test('somebody who is signed in already is asked nothing', async () => {
    const { attempts, services, signInElsewhere } = codex();
    signInElsewhere();
    const { onConnected } = await open(services);
    await waitFor(() => expect(onConnected).toHaveBeenCalledWith({ kind: 'ai', id: 'gpt', name: 'GPT' }));
    expect(attempts).toEqual([]);
  });

  test('somebody whose sign-in has run out gets a new one, whatever is there', async () => {
    const { attempts, services, signInElsewhere } = codex();
    signInElsewhere();
    const { onConnected } = await open(services, { isAgain: true });
    await link('Sign in with ChatGPT');
    expect(onConnected).not.toHaveBeenCalled();
    attempts[0].say({ state: 'signedIn' });
    await waitFor(() => expect(onConnected).toHaveBeenCalled());
  });

  test('Cancel ends it, and the next one is ready at once', async () => {
    const { attempts, services } = codex();
    await open(services);
    fireEvent.click(await link('Sign in with ChatGPT'));
    fireEvent.click(await button('Cancel'));
    expect(attempts[0].isLeft()).toBe(true);
    await link('Sign in with ChatGPT');
    expect(attempts).toHaveLength(2);
    expect(attempts[1].isLeft()).toBe(false);
  });

  test('closing the page ends it', async () => {
    const { attempts, services } = codex();
    const { unmount } = await open(services);
    await link('Sign in with ChatGPT');
    unmount();
    expect(attempts[0].isLeft()).toBe(true);
  });

  test.each([
    ['notFinished', /^The sign-in was not finished/],
    ['notStarted', /^The sign-in did not work/],
    ['keychain', /keeps its sign-in in the computer’s key store/],
    ['gone', /^This sign-in is not running any more/],
  ] as const)('an end without a sign-in says what to do (%s), and trying again works', async (reason, words) => {
    const { attempts, services } = codex();
    await open(services);
    await link('Sign in with ChatGPT');
    attempts[0].say({ state: 'ended', reason, details: 'In the words of Codex' });
    expect(await screen.findByRole('alert')).toHaveTextContent(words);
    await showDetails();
    expect(screen.getByText('In the words of Codex')).toBeInTheDocument();
    fireEvent.click(await button('Try again'));
    await link('Sign in with ChatGPT');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  test('a server that does not answer is said too', async () => {
    const signInToChatGpt = jest.fn().mockRejectedValueOnce(new Error('HTTP 500')).mockImplementation(codex().services.signInToChatGpt!);
    await open({ connectSubscription: async () => undefined, signInToChatGpt });
    expect(await screen.findByRole('alert')).toHaveTextContent(/^The sign-in did not work/);
    fireEvent.click(await button('Try again'));
    await link('Sign in with ChatGPT');
  });

  test('the way with a code shows it large, says where to type it, and leads back', async () => {
    const { attempts, services } = codex();
    await open(services);
    await link('Sign in with ChatGPT');
    fireEvent.click(await button('Another way'));
    fireEvent.click(await button('Sign in with a code'));
    await codeIsShown();
    expect(await link('Open OpenAI’s page')).toHaveAttribute('href', 'https://auth.openai.com/codex/device');
    expect(await button('Copy ABCD-12345')).toHaveTextContent('Copy');
    expect(screen.getByText(/“Enable device code login”/)).toBeInTheDocument();
    expect(attempts.map(({ way, isLeft }) => [way, isLeft()])).toEqual([['browser', true], ['code', false]]);
    fireEvent.click(await button('Sign in without a code'));
    await link('Sign in with ChatGPT');
  });

  test('somebody who opened FLUJO from a phone or another computer gets a code at once', async () => {
    mockIsOpenedHere = false;
    const { attempts, services } = codex();
    const { onConnected } = await open(services);
    await codeIsShown();
    fireEvent.click(await button('Another way'));
    expect(await button('I am signed in')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign in without a code' })).not.toBeInTheDocument();
    attempts[0].say({ state: 'signedIn' });
    await waitFor(() => expect(onConnected).toHaveBeenCalled());
  });

  test('a FLUJO in a container shows the code from the start, and offers no way that cannot work', async () => {
    const { attempts, services } = codex();
    const computer = heldAnswer<SetupComputer>();
    await open({ ...services, computer: () => computer.answer });
    expect(screen.getByRole('status')).toHaveTextContent('Loading…');
    expect(attempts).toEqual([]);
    await computer.give({ ...here, isContainer: true });
    await codeIsShown();
    fireEvent.click(await button('Another way'));
    expect(screen.queryByRole('button', { name: /^Sign in with(out)? a code$/ })).not.toBeInTheDocument();
    expect(attempts.map(({ way }) => way)).toEqual(['code']);
  });

  test('where Codex shows a code instead of the page, no second code is offered', async () => {
    const { attempts, services } = codex();
    await open(services);
    await link('Sign in with ChatGPT');
    attempts[0].say(waitingFor('code'));
    fireEvent.click(await button('Another way'));
    expect(screen.queryByRole('button', { name: 'Sign in with a code' })).not.toBeInTheDocument();
    expect(await button('Sign in without a code')).toBeInTheDocument();
  });

  test('the keyboard stays at the button that takes the place of the pressed one', async () => {
    const { attempts, services } = codex();
    await open(services);
    fireEvent.click(await link('Sign in with ChatGPT'));
    expect(await link('Open the page again')).toHaveFocus();
    fireEvent.click(await button('Cancel'));
    await waitFor(async () => expect(await link('Sign in with ChatGPT')).toHaveFocus());
    attempts[1].say({ state: 'ended', reason: 'notFinished' });
    expect(await button('Try again')).toHaveFocus();
  });

  test('the terminal is another way, with the command of this computer', async () => {
    const { services, signInElsewhere } = codex();
    const { onConnected } = await open({ ...services, computer: async () => ({ ...here, codexLogin: '/opt/codex login' }) });
    fireEvent.click(await button('Another way'));
    expect(await screen.findByText('/opt/codex login')).toBeInTheDocument();
    fireEvent.click(await button('I am signed in'));
    expect(await screen.findByText(/does not see your sign-in yet/)).toBeInTheDocument();
    signInElsewhere();
    fireEvent.click(await button('I am signed in'));
    await waitFor(() => expect(onConnected).toHaveBeenCalled());
  });
});

describe('Claude', () => {
  /** Claude Code as the test lets it be. */
  const open = async (services: Partial<SetupServices> = {}, { isSignedIn = false, isAgain }: { isSignedIn?: boolean; isAgain?: boolean } = {}) => {
    const claudeCode = { isSignedIn };
    const onConnected = jest.fn();
    const onOpen = jest.fn();
    await showPart(<ConnectPage connection="claude" isAgain={isAgain} onOpen={isAgain ? undefined : onOpen} onConnected={onConnected} />, { services: {
      computer: async () => here,
      isSignedIn: async () => claudeCode.isSignedIn,
      connectSubscription: async () => claudeCode.isSignedIn ? claude : undefined,
      ...services,
    } });
    return { onConnected, onOpen, claudeCode };
  };

  beforeEach(() => { jest.useFakeTimers({ advanceTimers: true }); });
  afterEach(() => { jest.useRealTimers(); });
  const aMoment = () => act(() => jest.advanceTimersByTimeAsync(5000));

  test('the sign-in of Claude Code comes first, and FLUJO notices by itself when it is done', async () => {
    const { onConnected, claudeCode } = await open();
    expect(await screen.findByText('claude auth login')).toBeInTheDocument();
    expect(screen.queryByText('claude setup-token')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Install Claude Code' })).not.toBeInTheDocument();
    await aMoment();
    expect(onConnected).not.toHaveBeenCalled();
    claudeCode.isSignedIn = true;
    await aMoment();
    expect(onConnected.mock.calls).toEqual([[{ kind: 'ai', id: 'claude', name: 'Claude Sonnet' }]]);
  });

  test('a sign-in that is there already is offered, and the page stays open for a token or a key', async () => {
    const connectWithKey = jest.fn(async () => claude);
    const { onConnected } = await open({ connectWithKey }, { isSignedIn: true });
    expect(await screen.findByText('Your sign-in was found there.')).toBeInTheDocument();
    await aMoment();
    expect(onConnected).not.toHaveBeenCalled();
    expect(screen.queryByText('claude auth login')).not.toBeInTheDocument();
    expect(await button('Or use a key from the Claude Console')).toBeInTheDocument();
    fireEvent.click(await button('Use a token instead'));
    fireEvent.change(screen.getByLabelText('Token that “claude setup-token” gave you'), { target: { value: 'another plan' } });
    fireEvent.click(await button('Connect'));
    await waitFor(() => expect(connectWithKey).toHaveBeenCalledWith('claude-subscription', { apiKey: 'another plan' }));
  });

  test('one click uses the sign-in that was found', async () => {
    const { onConnected } = await open({}, { isSignedIn: true });
    fireEvent.click(await button('Use'));
    await waitFor(() => expect(onConnected.mock.calls).toEqual([[{ kind: 'ai', id: 'claude', name: 'Claude Sonnet' }]]));
  });

  test('a sign-in that has run out counts only after it was gone, or when the person says so', async () => {
    const isSignedIn = jest.fn(async () => true);
    const { onConnected } = await open({ isSignedIn, connectSubscription: async () => claude }, { isAgain: true });
    await button('I am signed in');
    await aMoment();
    expect(isSignedIn.mock.calls.length).toBeGreaterThan(1);
    expect(onConnected).not.toHaveBeenCalled();
    fireEvent.click(await button('I am signed in'));
    await waitFor(() => expect(onConnected).toHaveBeenCalledTimes(1));
  });

  test('a new sign-in that could not be used says why and can be used by hand', async () => {
    let isThere = false;
    const connectSubscription = jest.fn(async () => claude);
    connectSubscription.mockRejectedValueOnce(new RequestError(refusal('old-token-kept', 'No', { names: 'Opus' }), 200));
    const { onConnected } = await open({ isSignedIn: async () => isThere, connectSubscription });
    isThere = true;
    await aMoment();
    expect(await screen.findByRole('alert')).toHaveTextContent(/^This worked, but not for Opus/);
    await aMoment();
    expect(connectSubscription).toHaveBeenCalledTimes(1);
    fireEvent.click(await button('Use'));
    await waitFor(() => expect(onConnected).toHaveBeenCalledTimes(1));
  });

  test('without Claude Code the key comes first, and its installation is the first of the steps', async () => {
    const { onOpen } = await open({ computer: async () => ({ ...here, hasClaude: false }) });
    const mainButtons = () => screen.getAllByRole('button').filter(({ classList }) => classList.contains('MuiButton-contained')).map(({ textContent }) => textContent);
    fireEvent.click(await button('Use a key'));
    expect(onOpen).toHaveBeenCalledWith('anthropic');
    expect(mainButtons()).toEqual(['Use a key']);
    const steps = screen.getAllByRole('listitem').map(({ textContent }) => textContent);
    expect(steps[0]).toBe('Install Claude Code');
    expect(steps[1]).toMatch(/^Open a new terminal: press the Windows key/);
    expect(steps[2]).toContain('claude auth login');
    fireEvent.click(await button('Install Claude Code'));
    expect(await screen.findByText('Claude Code is installed.')).toBeInTheDocument();
    expect(mainButtons()).toEqual(['Use a key']);
  });

  test('where FLUJO cannot install it, the command for this computer does, and FLUJO notices', async () => {
    let hasClaude = false;
    let claudeLogin = 'claude auth login';
    await open({ computer: async () => ({ ...here, platform: 'darwin', hasClaude, claudeLogin, canInstall: false }) });
    expect(await screen.findByText('curl -fsSL https://claude.ai/install.sh | bash')).toBeInTheDocument();
    expect(screen.getByText(/^Open a terminal: press ⌘/)).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    hasClaude = true;
    claudeLogin = '~/.local/bin/claude auth login';
    await aMoment();
    expect(screen.getByText('Claude Code is installed.')).toBeInTheDocument();
    expect(screen.getByText('~/.local/bin/claude auth login')).toBeInTheDocument();
  });

  test('says that the sign-in counts for all with the same token, where several have one', async () => {
    const withToken = (id: string): Model => ({ ...claude, id, provider: 'claude-subscription', ApiKey: 'masked' });
    await open({ ais: async () => [withToken('one'), claude] });
    await aMoment();
    expect(screen.queryByText(/for all of them with the same token/)).not.toBeInTheDocument();
    cleanup();
    await open({ ais: async () => [withToken('one'), withToken('two')] });
    expect(await screen.findByText(/for all of them with the same token/)).toBeInTheDocument();
  });

  test('a FLUJO on another computer takes a token', async () => {
    const connectWithKey = jest.fn(async () => claude);
    const { onConnected } = await open({ connectWithKey });
    fireEvent.click(await button('FLUJO runs on another computer'));
    expect(screen.getByText('claude setup-token')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Token that “claude setup-token” gave you'), { target: { value: ' a token ' } });
    fireEvent.click(await button('Connect'));
    await waitFor(() => expect(onConnected).toHaveBeenCalled());
    expect(connectWithKey).toHaveBeenCalledWith('claude-subscription', { apiKey: 'a token' });
  });

  test.each([
    ['somebody who may not use the sign-in there', { maySignIn: false }],
    ['a FLUJO in a container', { isContainer: true, hasClaude: false }],
  ])('%s gets the token as the main way, and nothing looks for a sign-in', async (_who, more) => {
    const isSignedIn = jest.fn(async () => false);
    await open({ isSignedIn, computer: async () => ({ ...here, ...more }) });
    expect(await screen.findByLabelText('Token that “claude setup-token” gave you')).toBeInTheDocument();
    expect(await button('Connect')).toHaveClass('MuiButton-contained');
    expect(screen.queryByText('claude auth login')).not.toBeInTheDocument();
    expect(screen.queryByText(/Install Claude Code/)).not.toBeInTheDocument();
    expect(isSignedIn).not.toHaveBeenCalled();
  });

  test('a key of the Claude Console is one click away, but not where an AI is signed in again', async () => {
    const { onOpen } = await open();
    fireEvent.click(await button('Or use a key from the Claude Console'));
    expect(onOpen).toHaveBeenCalledWith('anthropic');
    cleanup();
    await open({}, { isAgain: true });
    await button('I am signed in');
    expect(screen.queryByRole('button', { name: 'Or use a key from the Claude Console' })).not.toBeInTheDocument();
  });

  test('while a key is typed over this page nothing goes on by itself, and Back leads here', async () => {
    const isSignedIn = jest.fn(async () => false);
    const onConnected = jest.fn();
    await showPart(<ConnectSheet at="claude" isSending={false} onClose={jest.fn()} onConnected={onConnected} />, { services: { isSignedIn, connectSubscription: async () => claude } });
    fireEvent.click(await button('Or use a key from the Claude Console'));
    expect(await screen.findByLabelText('Claude Console key')).toBeVisible();
    isSignedIn.mockResolvedValue(true);
    await aMoment();
    expect(onConnected).not.toHaveBeenCalled();
    fireEvent.click((await screen.findAllByRole('button', { name: 'Back' }))[0]);
    expect(await screen.findByText('claude auth login')).toBeVisible();
    await aMoment();
    expect(onConnected).toHaveBeenCalledTimes(1);
  });

  test('a wrong key is said at the field', async () => {
    const connectWithKey = jest.fn<Promise<Model | undefined>, unknown[]>().mockResolvedValueOnce(undefined).mockResolvedValue(claude);
    const onConnected = jest.fn();
    await showPart(<ConnectPage connection="anthropic" onConnected={onConnected} />, { services: { connectWithKey } });
    const field = screen.getByLabelText('Claude Console key');
    fireEvent.change(field, { target: { value: 'wrong' } });
    fireEvent.click(await button('Connect'));
    await waitFor(() => expect(field).toHaveAccessibleDescription(/^platform\.claude\.com does not know this key/));
    expect(onConnected).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: 'right' } });
    expect(field).not.toHaveAccessibleDescription(/does not know this key/);
    fireEvent.click(await button('Connect'));
    await waitFor(() => expect(onConnected).toHaveBeenCalled());
    expect(connectWithKey).toHaveBeenLastCalledWith('anthropic', { apiKey: 'right' });
  });
});

test('a member is offered keys, and not what belongs to the computer or its machines', async () => {
  const [everything] = knownWorkspaces.get();
  knownWorkspaces.set([{ ...everything, may: ['read', 'edit', 'run'] }]);
  await showPart(<ConnectMenu onOpen={() => undefined} />, { services: { computer: createConnecting().computer } });
  await waitFor(() => expect(screen.queryByRole('button', { name: /^ChatGPT/ })).not.toBeInTheDocument());
  expect(screen.getAllByRole('region').map(({ ariaLabel }) => ariaLabel)).toEqual(['With a key']);
  act(() => knownWorkspaces.set([everything]));
  expect(screen.getAllByRole('region').length).toBeGreaterThan(1);
});
