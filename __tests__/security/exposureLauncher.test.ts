import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { SIGN_IN_NOTE_FILE, signInNoteFor } from '../../scripts/sign-in-note.mjs';
import { accountsFixture, ids } from '../accounts/fixtures';

const moduleUrl = pathToFileURL(path.join(process.cwd(), 'scripts', 'exposure-mode.mjs')).href;

function evaluate(env: Record<string, string>): {
  mode: string;
  source: string;
  heldBack?: string;
  args: string[];
} {
  const program = `
    import { applyExposureRuntimeEnv, withExposureHostname } from ${JSON.stringify(moduleUrl)};
    const env = applyExposureRuntimeEnv(JSON.parse(process.argv[1]), process.cwd());
    process.stdout.write(JSON.stringify({
      mode: env.FLUJO_EXPOSURE_MODE,
      source: env.FLUJO_EXPOSURE_MODE_SOURCE,
      heldBack: env.FLUJO_EXPOSURE_HELD_BACK,
      args: withExposureHostname(['start', '-p', '4200'], env),
    }));
  `;
  return JSON.parse(execFileSync(
    process.execPath,
    ['--input-type=module', '--eval', program, JSON.stringify(env)],
    { cwd: process.cwd(), encoding: 'utf8' },
  ));
}

describe('exposure-aware launcher', () => {
  let dataDir: string;

  const writeWorkspaceMarker = (version = 2) => {
    fs.mkdirSync(path.join(dataDir, 'workspaces'), { recursive: true });
    fs.writeFileSync(
      path.join(dataDir, 'workspaces', '.workspace-layout.json'),
      JSON.stringify({
        version,
        completedAt: new Date().toISOString(),
        defaultWorkspace: 'default-workspace',
        subtrees: {},
        ...(version === 2
          ? {
              transactionId: '00000000-0000-4000-8000-000000000000',
              manifestDigest: '0'.repeat(64),
            }
          : {}),
      }),
    );
  };

  const writeWorkspaceSettings = (network: Record<string, unknown>) => {
    const dbDir = path.join(dataDir, 'workspaces', 'default-workspace', 'db');
    fs.mkdirSync(dbDir, { recursive: true });
    fs.writeFileSync(
      path.join(dbDir, 'speech_settings.json'),
      JSON.stringify({ network }),
    );
  };

  const accountsFile = () => path.join(dataDir, 'accounts', 'accounts.json');
  const writeAccounts = (accounts: unknown) => {
    fs.mkdirSync(path.dirname(accountsFile()), { recursive: true });
    fs.writeFileSync(accountsFile(), typeof accounts === 'string' ? accounts : JSON.stringify(accounts));
  };

  const writeNote = (note: unknown) => {
    fs.mkdirSync(path.join(dataDir, 'workspaces'), { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'workspaces', SIGN_IN_NOTE_FILE), JSON.stringify(note));
  };

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flujo-exposure-'));
    fs.mkdirSync(path.join(dataDir, 'db'));
    writeAccounts(accountsFixture());
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('uses the secure loopback default', () => {
    expect(evaluate({ FLUJO_DATA_DIR: dataDir })).toMatchObject({
      mode: 'localhost',
      source: 'default',
      args: ['start', '-p', '4200', '-H', '127.0.0.1'],
    });
  });

  it('reads the one persisted Settings choice and widens the bind address', () => {
    fs.writeFileSync(
      path.join(dataDir, 'db', 'speech_settings.json'),
      JSON.stringify({ speech: { enabled: true }, network: { exposure: 'network' } }),
    );

    expect(evaluate({ FLUJO_DATA_DIR: dataDir })).toMatchObject({
      mode: 'network',
      source: 'settings',
      args: [
        'start',
        '-p',
        '4200',
        '-H',
        process.platform === 'win32' ? '::' : '0.0.0.0',
      ],
    });
  });

  it('prefers default-workspace settings during a pre-marker upgrade', () => {
    fs.writeFileSync(
      path.join(dataDir, 'db', 'speech_settings.json'),
      JSON.stringify({ network: { exposure: 'public' } }),
    );
    writeWorkspaceSettings({ exposure: 'network' });

    expect(evaluate({ FLUJO_DATA_DIR: dataDir })).toMatchObject({
      mode: 'network',
      source: 'settings',
    });
  });

  it('never falls back to a stale root setting after a durable marker', () => {
    fs.writeFileSync(
      path.join(dataDir, 'db', 'speech_settings.json'),
      JSON.stringify({ network: { exposure: 'public' } }),
    );
    writeWorkspaceMarker();

    expect(evaluate({ FLUJO_DATA_DIR: dataDir })).toMatchObject({
      mode: 'localhost',
      source: 'default',
    });
  });

  it.each([
    ['corrupt', '{not-json'],
    ['future', JSON.stringify({
      version: 999,
      completedAt: new Date().toISOString(),
      defaultWorkspace: 'default-workspace',
      subtrees: {},
    })],
  ])('fails closed for a %s workspace marker', (_label, marker) => {
    fs.mkdirSync(path.join(dataDir, 'workspaces'), { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'workspaces', '.workspace-layout.json'), marker);
    fs.writeFileSync(
      path.join(dataDir, 'db', 'speech_settings.json'),
      JSON.stringify({ network: { exposure: 'public' } }),
    );

    expect(evaluate({
      FLUJO_DATA_DIR: dataDir,
      FLUJO_EXTRA_LOCAL_HOSTS: '.tenants.internal',
    })).toMatchObject({
      mode: 'localhost',
      source: 'default',
    });
  });

  it('opens nothing for an address that was entered in Settings, only for one an old install was started with', () => {
    const name = 'FLUJO_MCP_APP_SANDBOX_PUBLIC_URL';
    const address = 'https://apps.example.com';
    const env = { FLUJO_DATA_DIR: dataDir, FLUJO_RUNTIME_ENV_DIR: dataDir, [name]: address };
    expect(evaluate(env)).toMatchObject({ mode: 'public', source: 'legacy' });
    fs.writeFileSync(path.join(dataDir, '.env.local'), `${name}="${address}"\n`);
    expect(evaluate(env)).toMatchObject({ mode: 'public', source: 'legacy' });
    fs.writeFileSync(path.join(dataDir, '.env.local'),
      `# --- FLUJO managed runtime environment ---\n${name}="${address}"\n# --- end FLUJO managed runtime environment ---\n`);
    expect(evaluate(env)).toMatchObject({ mode: 'localhost', source: 'default' });
    expect(evaluate({ ...env, [name]: 'https://other.example.com' })).toMatchObject({ mode: 'public', source: 'legacy' });
  });

  it('migrates old hosted configuration only when no Settings choice exists', () => {
    expect(evaluate({
      FLUJO_DATA_DIR: dataDir,
      FLUJO_EXTRA_LOCAL_HOSTS: '.tenants.internal',
    })).toMatchObject({
      mode: 'network',
      source: 'legacy',
    });
  });

  describe('lets other computers in only when people can sign in', () => {
    const open = (mode: string, env: Record<string, string> = {}) => evaluate({ FLUJO_DATA_DIR: dataDir, FLUJO_EXPOSURE_MODE: mode, ...env });
    const onlyHere = (heldBack: string) => ({ mode: 'localhost', heldBack, args: ['start', '-p', '4200', '-H', '127.0.0.1'] });
    const ownerFile = (credential: object) => {
      const file = path.join(dataDir, 'owner.json');
      fs.writeFileSync(file, JSON.stringify({ credentials: [{ revokedAt: null, issuedAt: 1, expiresAt: Date.now() + 60_000, ...credential }] }));
      return { FLUJO_OWNER_AUTH_FILE: file };
    };

    it.each(['network', 'public'])('%s: with people who sign in', mode => {
      expect(open(mode)).toMatchObject({ mode, args: expect.not.arrayContaining(['127.0.0.1']) });
      expect(open(mode).heldBack).toBeUndefined();
    });

    it.each(['network', 'public'])('%s: not with nothing set up or sign-in turned off', mode => {
      writeAccounts(accountsFixture({ enabled: false }));
      expect(open(mode)).toMatchObject(onlyHere(mode));
      fs.rmSync(accountsFile());
      expect(open(mode)).toMatchObject(onlyHere(mode));
      writeNote(signInNoteFor(accountsFixture({ enabled: false }), 1));
      expect(open(mode)).toMatchObject(onlyHere(mode));
    });

    it.each([
      ['missing', () => fs.rmSync(accountsFile())],
      ['damaged', () => writeAccounts('{not json')],
      ['another one', () => writeAccounts(JSON.stringify(accountsFixture()).replaceAll(ids.admin, 'u_somebodyElse000000'))],
    ])('stays open while the list of people is %s: the server lets nobody in until it is back, and then goes on without a new start', (_state, change) => {
      writeNote(signInNoteFor(accountsFixture(), 1));
      change();
      expect(open('network')).toMatchObject({ mode: 'network' });
      expect(open('network').heldBack).toBeUndefined();
    });

    it('goes by the last good copy of damaged accounts, as the server does', () => {
      writeAccounts('{not json');
      fs.writeFileSync(`${accountsFile()}.bak`, JSON.stringify(accountsFixture({ enabled: false })));
      expect(open('network')).toMatchObject(onlyHere('network'));
      fs.writeFileSync(`${accountsFile()}.bak`, JSON.stringify(accountsFixture()));
      expect(open('network')).toMatchObject({ mode: 'network' });
    });

    it('takes the file of the earlier sign-in only while something in it is valid', () => {
      fs.rmSync(accountsFile());
      expect(open('network', ownerFile({}))).toMatchObject({ mode: 'network' });
      expect(open('network', ownerFile({ expiresAt: 2 }))).toMatchObject(onlyHere('network'));
      expect(open('network', ownerFile({ revokedAt: 2 }))).toMatchObject(onlyHere('network'));
      expect(open('network', { FLUJO_OWNER_AUTH_FILE: path.join(dataDir, 'missing.json') })).toMatchObject(onlyHere('network'));
    });

    it('holds back a choice from Settings and one of an old install too, and says nothing when nobody else was meant', () => {
      fs.rmSync(accountsFile());
      writeWorkspaceSettings({ exposure: 'network' });
      expect(evaluate({ FLUJO_DATA_DIR: dataDir })).toMatchObject(onlyHere('network'));
      writeWorkspaceSettings({});
      expect(evaluate({ FLUJO_DATA_DIR: dataDir, FLUJO_EXTRA_LOCAL_HOSTS: '.tenants.internal' })).toMatchObject({ ...onlyHere('network'), source: 'default' });
      expect(evaluate({ FLUJO_DATA_DIR: dataDir }).heldBack).toBeUndefined();
    });

    it('keeps a container as it was chosen: it cannot tell this computer from others and answers nobody without a sign-in', () => {
      fs.rmSync(accountsFile());
      expect(open('network', { FLUJO_CONTAINER: '1' })).toMatchObject({ mode: 'network', args: ['start', '-p', '4200'] });
    });
  });
});
