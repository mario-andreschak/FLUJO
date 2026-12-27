import { stateOf } from '@/frontend/components/mcp/page/appFacts';
import { changesFrom, questionAbout } from '@/frontend/components/mcp/page/appHelp';
import { sectionsOf } from '@/frontend/components/mcp/page/appOrder';
import { connectionChanges, connectionDraftOf, keysToEnterAgain, problemsOf } from '@/frontend/components/mcp/page/connectionDraft';
import { offerFromAi, offerFromMarket } from '@/frontend/components/mcp/page/add/offers';
import { app } from './app';

const web = (more: Record<string, unknown> = {}) => app('web', { transport: 'streamable', command: undefined, args: undefined, serverUrl: 'https://web.example/mcp', ...more });

describe('how an app is doing', () => {
  it('tells a missing key from a missing sign-in', () => {
    const waits = { status: 'requires_authentication', message: 'Who are you?' };
    expect(stateOf(app('mail', { requiredValues: ['KEY'] }), waits, false)).toEqual({ kind: 'needsValues', names: ['KEY'] });
    expect(stateOf(web(), waits, false)).toEqual({ kind: 'signIn', isAgain: false });
    expect(stateOf(web({ oauthTokens: { access_token: 'old' } }), waits, false)).toMatchObject({ isAgain: true });
  });

  it('says nothing before FLUJO knows, and an app that is off is off whatever it did last', () => {
    expect(stateOf(app('mail'), undefined, false)).toBeUndefined();
    expect(stateOf(app('mail', { disabled: true }), { status: 'error' }, true)).toEqual({ kind: 'off' });
  });

  it('says what an installation does first, also for an app that is off', () => {
    const during = (installation: object) => stateOf(app('mail', { disabled: true }), { status: 'disconnected', installation: { id: '1', kind: 'update', ...installation } as never }, false);
    expect(during({ state: 'waiting', step: 'download' })).toEqual({ kind: 'installing', step: undefined });
    expect(during({ state: 'waiting', step: 'download', isInUse: true })).toEqual({ kind: 'installing', step: undefined, isInUse: true });
    expect(during({ state: 'running', step: 'build' })).toEqual({ kind: 'installing', step: 'build' });
    expect(during({ state: 'failed', needsInstall: true })).toEqual({ kind: 'notInstalled', isUpdate: true, hasFailed: true });
    expect(during({ state: 'failed' })).toEqual({ kind: 'off' });
  });

  it('says when nobody knows how a downloaded app starts', () => {
    const downloaded = app('mail', { command: '', source: { type: 'github', repositoryUrl: 'https://github.com/acme/mail' } } as never);
    expect(stateOf(downloaded, { status: 'error' }, false)).toEqual({ kind: 'startUnknown' });
  });

  it('says what is missing in an app that came back from a backup without its start or address', () => {
    expect(stateOf(app('mail', { command: undefined, args: undefined }), { status: 'error' }, false)).toEqual({ kind: 'startUnknown' });
    expect(stateOf(web({ serverUrl: undefined }), { status: 'error' }, false)).toEqual({ kind: 'noAddress' });
  });
});

it('puts starred apps first, then folders in the order of the alphabet', () => {
  const names = sectionsOf([app('b2'), app('b10'), app('a', { folder: 'Zoo' }), app('c', { folder: 'Bar' }), app('z', { favorite: true })], 'folders', {
    stateOf: () => undefined, stateTitle: String, placeTitle: String,
  }).map(({ title, apps }) => [title, ...apps.map(({ name }) => name)]);
  expect(names).toEqual([[undefined, 'z', 'b2', 'b10'], ['Bar', 'c'], ['Zoo', 'a']]);
});

describe('the technical form', () => {
  it('names what is missing and lets a program answer over HTTP on a free port', () => {
    expect(problemsOf(connectionDraftOf({}))).toEqual(['command']);
    const http = connectionDraftOf(app('http', { http: { url: 'http://127.0.0.1:${port}/mcp' } }));
    expect(problemsOf(http)).toEqual([]);
    expect(problemsOf({ ...http, programAddress: 'somewhere' })).toEqual(['programAddress']);
    expect(problemsOf({ ...connectionDraftOf({}), way: 'websocket', address: 'https://no.example' })).toEqual(['address']);
  });

  it('keeps arguments with spaces as they were typed, one per line', () => {
    const draft = { ...connectionDraftOf(app('mail')), arguments: 'server.js\n--title=Two words\n\n' };
    expect(connectionChanges(app('mail'), draft)).toMatchObject({ command: 'npx', args: ['server.js', '--title=Two words'] });
  });

  it('does not send the key of one address to another', () => {
    const saved = web({ headers: { Authorization: { value: '********', metadata: { isSecret: true } }, Region: { value: 'eu', metadata: { isSecret: false } } } });
    const moved = { ...connectionDraftOf(saved), address: 'https://elsewhere.example/mcp' };
    expect(keysToEnterAgain(saved, moved)).toEqual(['Authorization']);
    expect(connectionChanges(saved, moved)).toMatchObject({
      headers: { Authorization: { value: '' }, Region: { value: 'eu' } }, requiredValues: ['Authorization'],
    });
    expect(keysToEnterAgain(saved, connectionDraftOf(saved))).toEqual([]);
  });

  it('knows who signs people in for a provider that is known, and asks for any other', () => {
    const slack = { ...connectionDraftOf(web({ serverUrl: 'https://mcp.slack.com/mcp' })), clientId: 'mine' };
    expect(problemsOf(slack)).toEqual([]);
    expect(connectionChanges(web(), slack)).toMatchObject({ oauthIssuer: expect.stringMatching(/^https:\/\//) });
    expect(problemsOf({ ...connectionDraftOf(web()), clientId: 'mine' })).toEqual(['issuer']);
  });
});

describe('help from an AI', () => {
  const broken = app('mail', { env: { KEY: { value: 'very secret', metadata: { isSecret: true } } } });

  it('tells it names only', () => {
    const question = questionAbout(broken, { reason: 'No key', output: 'stack' });
    expect(question.config).toMatchObject({ command: 'npx', envNames: ['KEY'] });
    expect(JSON.stringify(question)).not.toContain('very secret');
  });

  it('asks the person for a new value and keeps the ones that are there', () => {
    expect(changesFrom(broken, { command: 'uvx', addEnvNames: ['REGION', 'KEY'] })).toEqual({
      command: 'uvx',
      env: { REGION: { value: '', metadata: { isSecret: true } }, KEY: { value: 'very secret', metadata: { isSecret: true } } },
      requiredValues: ['REGION', 'KEY'],
    });
  });
});

describe('offers', () => {
  const server = {
    name: 'io.example/tools', title: 'Tools', description: 'Useful', version: '1.0.0', repository: { url: 'https://github.com/example/tools' },
    packages: [{ registryType: 'npm', identifier: '@example/tools', version: '1.0.0', transport: { type: 'stdio' } }],
    remotes: [{ type: 'streamable-http', url: 'https://tools.example/mcp' }],
  };

  it('shows every way an app of the market can run, and where', () => {
    const offer = offerFromMarket({ server } as never);
    expect(offer).toMatchObject({ title: 'Tools', origin: 'io.example/tools', repositoryUrl: 'https://github.com/example/tools' });
    expect(offer.choices.map(({ isHere, config }) => [isHere, config.transport]).sort()).toEqual([[false, 'streamable'], [true, 'stdio']]);
  });

  it('shows a page as source code only when it is on GitHub', () => {
    expect(offerFromMarket({ server: { ...server, repository: { url: 'https://github.com.evil.example/x' } } } as never).repositoryUrl).toBeUndefined();
  });

  it('opens an app that is here already instead of adding it a second time', () => {
    const candidate = {
      id: 'x', title: 'Browser', description: '', registryName: 'browser', reasons: [], freeNote: '', warnings: [], requiredInputs: ['KEY'],
      plan: { transport: 'stdio' }, config: { name: 'browser' }, action: 'configure-existing', existingServerName: 'browser',
    };
    expect(offerFromAi(candidate as never)).toMatchObject({ existingName: 'browser', choices: [{ config: { requiredValues: ['KEY'] } }] });
    expect(offerFromAi({ ...candidate, action: 'install' } as never).existingName).toBeUndefined();
  });
});
