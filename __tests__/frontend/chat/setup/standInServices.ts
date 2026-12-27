import type { ProjectGitInfo, ProjectInfo } from '@/frontend/chat/setup/projects';
import { MODEL_CATALOG_CHANGED_EVENT } from '@/frontend/services/model';
import type { Model } from '@/shared/types/model';
import type { ModelConfigurationCapabilities } from '@/shared/types/model/provider';
import type { DetectedSubscription, SubscriptionProvider } from '@/shared/types/model/subscriptions';
import type { ChatGptSignInNow, ChatGptSignInWay } from '@/shared/types/model/chatGptSignIn';
import type { LocalAiCapability } from '@/shared/types/model/localAis';
import type { SetupComputer } from '@/frontend/chat/setup/connecting';
import type { SetupServices } from '@/frontend/chat/setup/services';

const model = (id: string, displayName: string, more: Partial<Model> = {}): Model =>
  ({ id, name: id, displayName, ApiKey: '', ...more });

const claude = model('claude', 'Claude Sonnet', { provider: 'claude-subscription', favorite: true });
const chatgpt = model('chatgpt', 'ChatGPT', { provider: 'codex' });
const local = model('local', 'A model with a rather long name that runs on this computer', { provider: 'ollama' });

const bySubscription: Record<SubscriptionProvider, Model> = {
  'claude-subscription': claude,
  codex: chatgpt,
  'antigravity-cli': model('antigravity', 'Gemini', { provider: 'antigravity-cli' }),
};

const found: DetectedSubscription[] = [
  { provider: 'codex', found: true, ready: false, next: 'check-sign-in' },
  { provider: 'claude-subscription', found: true, ready: true },
  { provider: 'antigravity-cli', found: true, ready: false, next: 'check-sign-in' },
];

const website = '/home/person/projects/website';

type Copy = ProjectGitInfo['worktrees'][number];

const copyOn = (branch: string, more: Partial<Copy> = {}): Copy =>
  ({ path: website, branch, head: '3f1c2ab', main: true, managed: false, ...more });

const projectOn = (branch: string, branches: string[], copies: Copy[]): ProjectInfo => ({
  path: website,
  name: 'website',
  git: {
    repoRoot: website, branch, head: '3f1c2ab', changes: 0, upstream: null, ahead: 0, behind: 0,
    branches, remoteBranches: [], worktrees: [copyOn(branch), ...copies],
  },
});

const tools = ['search_files', 'read_file', 'write_file', 'send_message'];

const options: ModelConfigurationCapabilities = { maxOutputTokens: true, effortLevels: ['low', 'medium', 'high'] };

/** What Codex answers when somebody begins to sign in. */
export const waitingFor = (way: ChatGptSignInWay): ChatGptSignInNow => way === 'browser'
  ? { state: 'waiting', way, address: 'https://auth.openai.com/oauth/authorize?state=made-up' }
  : { state: 'waiting', way, address: 'https://auth.openai.com/codex/device', code: 'ABCD-12345' };

/** The computer of somebody who uses FLUJO alone. */
export const thisComputer: SetupComputer = { platform: 'win32', canInstall: true, hasClaude: true, claudeLogin: 'claude auth login', isContainer: false, mayUsePrograms: true, maySignIn: true };

/** What FLUJO finds out about AIs that run on this computer. Ollama answers there, and nothing is loaded yet. */
export const localAisNow = (more: Partial<LocalAiCapability> = {}): LocalAiCapability => ({
  ollamaReachable: true,
  ollamaUrl: 'http://localhost:11434',
  isOllamaHere: true,
  totalRamBytes: 16e9,
  freeDiskBytes: 100e9,
  installedModels: [],
  wholeContext: [],
  passedOn: [],
  offers: [
    { model: 'qwen3.5:4b', name: 'Qwen3.5 4B', downloadBytes: 3.3e9, memoryBytes: 9.9e9, isQuick: false },
    { model: 'qwen3.5:2b', name: 'Qwen3.5 2B', downloadBytes: 2.7e9, memoryBytes: 5.2e9, isQuick: true },
  ],
  leastRamBytes: 7e9,
  loading: [],
  ...more,
});

/** An installation that is made up. `isNew` has no AI yet, only sign-ins on the computer. */
export function standInServices({ isNew }: { isNew: boolean }): SetupServices {
  const ais: Model[] = isNew ? [] : [claude, chatgpt, local];
  const connected = (ai: Model) => {
    if (!ais.includes(ai)) ais.push(ai);
    window.dispatchEvent(new Event(MODEL_CATALOG_CHANGED_EVENT));
    return ai;
  };
  let branch = 'main';
  const branches = ['main', 'new-look'];
  const copies: Copy[] = [];
  const projects = async () => [projectOn(branch, [...branches], [...copies])];
  return {
    folderState: async () => ({ missing: false, agentsCanWork: true }),
    ais: async () => [...ais],
    agents: async () => [
      { id: 'agent-mail', name: 'Mail helper', description: 'Sorts the mail and drafts answers' },
      { id: 'agent-shop', name: 'Shop', description: 'Looks after the orders' },
    ],
    agentsWithMemory: async () => [{ id: 'memory-ida', name: 'Ida', description: 'Knows the company and its customers' }],
    startsOf: async ({ kind }) => kind === 'memory'
      ? [{ id: 'letters', name: 'Write letters' }]
      : [{ id: 'step-1', name: 'Read the mail' }, { id: 'step-2', name: 'Draft the answers' }],
    optionsOf: async () => options,
    listedOptionsOf: async () => options,
    sharedByMachines: async () => [],
    apps: async () => [
      { server: 'files', name: 'Files', needsAttention: false },
      { server: 'mail', name: 'Mail', needsAttention: true },
    ],
    toolsOf: async () => tools.map(name => ({ name, description: `What ${name.replace('_', ' ')} does` })),
    projects,
    async changeProjects(action, { branch: wanted }) {
      if (typeof wanted !== 'string') return { projects: await projects() };
      if (!branches.includes(wanted)) branches.push(wanted);
      if (action !== 'addWorktree') {
        branch = wanted;
        return { projects: await projects() };
      }
      const worktree = `/home/person/projects/website.worktrees/${wanted}`;
      copies.push(copyOn(wanted, { path: worktree, main: false, managed: true }));
      return { projects: await projects(), worktree };
    },
    folder: async path => ({
      path: path || '/home/person',
      parent: '/home',
      home: '/home/person',
      drives: [],
      folders: ['documents', 'pictures', 'projects'].map(name => ({ name, path: `/home/person/${name}` })),
      files: [],
    }),
    saveAsAgent: async (_creationId, name) => ({ id: 'agent-new', name }),
    keysHaveNoPassword: async () => false,
    subscriptions: async () => found,
    isSignedIn: async provider => provider !== 'codex',
    async connectSubscription(provider) {
      return provider === 'codex' ? undefined : connected(bySubscription[provider]);
    },
    signInToChatGpt: (way, onNow, signal) => new Promise(resolve => {
      onNow(waitingFor(way));
      signal.addEventListener('abort', () => resolve(false));
    }),
    connectWithKey: async kind => connected(model(kind, kind)),
    computer: async () => thisComputer,
    installClaude: async () => undefined,
    checkGoogleSignIn: async () => undefined,
    installOllama: async () => undefined,
    localAis: async () => localAisNow({ wholeContext: isNew ? [] : ['qwen3-coder:30b', 'a-model-with-a-rather-long-name-that-runs-here:120b-instruct'] }),
    loadLocal: async (_name, onNow) => onNow({ loadedBytes: 1, totalBytes: 1 }),
    stopLocal: async () => undefined,
    connectLocal: async name => connected(model(name, name)),
    connectInOrder: async models => connected(model('order', models.map(({ displayName }) => displayName).join(' → '), {
      fallbackPolicy: { modelIds: models.map(({ id }) => id), triggers: [] },
    } as Partial<Model>)),
  };
}
