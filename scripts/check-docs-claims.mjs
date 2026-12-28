// The pages people read first must say what FLUJO does today, and every app word,
// route, repository path and repository command they name must still exist.
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { withoutTags } from './withoutTags.mjs';

export const README = 'README.md';
export const PROJECT_STATUS = 'docs/project-status.md';
export const SECURITY = 'SECURITY.md';
export const MACHINE_SYNC_CLAIM_FILES = Object.freeze([
  README,
  PROJECT_STATUS,
  'docs/start-here/capabilities.md',
  'docs/start-here/compare.md',
  'docs/features/fleet.md',
  'src/frontend/i18n/catalogs/help.ts',
]);
export const PROGRAM_CHAT_APPROVAL_FILE = 'docs/features/tool-approval.md';
export const CLAIM_FILES = Object.freeze([
  README,
  PROJECT_STATUS,
  SECURITY,
  ...MACHINE_SYNC_CLAIM_FILES.filter((file) => file !== README && file !== PROJECT_STATUS),
  PROGRAM_CHAT_APPROVAL_FILE,
]);
export const DELETE_DOC_FILES = Object.freeze([
  'src/frontend/components/Docs/apiEndpoints.ts',
  'src/app/api/README.md',
]);

export const AUDITED_FEATURES = Object.freeze([
  { id: 'models', name: 'model connections', pattern: /model connections|AI models/i },
  { id: 'mcp', name: 'MCP servers (Apps)', pattern: /### Apps \(MCP\)/ },
  { id: 'agent-builder', name: 'visual agent builder', pattern: /Agent Builder/ },
  { id: 'debugger', name: 'debugger', pattern: /debugg/i },
  { id: 'approvals', name: 'tool approvals', pattern: /approval/i },
  { id: 'automations', name: 'automations and schedules', pattern: /Automations/ },
  { id: 'openai-api', name: 'OpenAI-compatible API', pattern: /OpenAI[- ]compatible/i },
  { id: 'mcp-proxy', name: 'MCP proxy', pattern: /MCP (?:proxy|server endpoint)|proxy/i },
]);

export const USER_DOC_FILES = Object.freeze([
  README,
  'docs/README.md',
  'docs/getting-started/README.md',
  'docs/start-here/README.md',
  'docs/start-here/capabilities.md',
  'docs/start-here/compare.md',
  'docs/start-here/desktop.md',
  'docs/start-here/developers.md',
  'docs/start-here/docker.md',
  'docs/start-here/install.md',
  'docs/start-here/network.md',
  'docs/start-here/new-versions.md',
  'docs/start-here/npm.md',
  'docs/start-here/privacy.md',
  'docs/start-here/proxy.md',
  'docs/start-here/source.md',
  'docs/start-here/unix.md',
  'docs/start-here/using-flujo.md',
  'docs/start-here/windows.md',
  'docs/journeys/first-agent.md',
  'docs/journeys/website-builder.md',
  'docs/journeys/persona.md',
  'docs/guides/multi-user.md',
  'docs/features/fleet.md',
  'docs/features/tool-approval.md',
  'docs/features/mcp/launch-and-connect.md',
]);

const UNSUPPORTED_CLAIMS = Object.freeze([
  { id: 'production-ready', pattern: /production[- ]ready|production[- ]grade/i },
  { id: 'enterprise', pattern: /enterprise[- ](?:grade|ready)/i },
  { id: 'battle-tested', pattern: /battle[- ]tested/i },
  { id: 'secure-by-default', pattern: /secure by default/i },
  { id: 'grade-of-security', pattern: /(?:bank|military)[- ]grade/i },
  { id: 'bug-free', pattern: /bug[- ]free|zero bugs/i },
  { id: 'unattended-weeks', pattern: /fully autonomous|(?:runs?|working) unattended for (?:days|weeks|months)|weeks of unattended/i },
]);
const NEGATION = /\b(?:not|no|never|isn't|aren't|without|nor|cannot)\b/i;
const CURRENT_BEHAVIORS = Object.freeze([
  { id: 'autonomous-work', pattern: /(?:start|run|work).{0,100}(?:by itself|automation)|automation.{0,100}(?:start|run)/is, name: 'work that starts by itself' },
  { id: 'approval-waits', pattern: /(?:question|approval).{0,100}wait|wait.{0,100}(?:question|approval)/is, name: 'questions and approvals that wait for a person' },
  { id: 'restart-recovery', pattern: /(?:restart|starts again).{0,100}(?:continue|goes on|recover|resume|come back)|(?:continue|goes on|recover|resume|come back).{0,100}(?:restart|starts again)/is, name: 'safe work that continues after a restart' },
  { id: 'multi-user', pattern: /(?:several (?:people|users)|multi-user).{0,100}sign[- ]in|sign[- ]in.{0,100}(?:several (?:people|users)|multi-user)/is, name: 'sign-in for several people' },
]);
const STALE_MULTI_USER = /(?:several users|multi-user|shared or team use).{0,120}(?:not supported|unsupported|single[- ]owner|one owner)/i;
const STALE_EXPERIMENTAL = /(?:agents? with memory|personas?|roles?|MCP Skills).{0,100}(?:experimental|opt-in experiment)|(?:experimental|opt-in experiment).{0,100}(?:agents? with memory|personas?|roles?|MCP Skills)/i;
const lines = (text) => String(text ?? '').split(/\r?\n/);

export function checkDocsClaims(files) {
  const problems = [];
  for (const file of [README, PROJECT_STATUS]) {
    const body = files[file];
    if (typeof body !== 'string') {
      problems.push({ id: 'missing-file', file, detail: `${file} is missing.` });
      continue;
    }
    lines(body).forEach((line, index) => {
      if (STALE_EXPERIMENTAL.test(line)) {
        problems.push({
          id: 'stale-experimental', file, line: index + 1,
          detail: `${file}:${index + 1} calls a current part experimental. Describe what runs, waits and recovers instead.`,
        });
      }
      if (STALE_MULTI_USER.test(line)) {
        problems.push({
          id: 'stale-multi-user', file, line: index + 1,
          detail: `${file}:${index + 1} says several people are unsupported. Say that an administrator can turn on sign-in.`,
        });
      }
    });
    for (const behavior of CURRENT_BEHAVIORS) {
      if (behavior.pattern.test(body)) continue;
      problems.push({
        id: `missing-${behavior.id}`, file,
        detail: `${file} does not describe ${behavior.name}. Say what the app does today.`,
      });
    }
  }

  if (typeof files[README] === 'string') {
    for (const feature of AUDITED_FEATURES) {
      if (!feature.pattern.test(files[README])) {
        problems.push({
          id: `feature-${feature.id}`, file: README,
          detail: `${README} no longer mentions ${feature.name}. If it was removed, say so in the README and the changelog.`,
        });
      }
    }
  }

  for (const file of CLAIM_FILES) {
    if (typeof files[file] !== 'string') continue;
    lines(files[file]).forEach((line, index) => {
      for (const claim of UNSUPPORTED_CLAIMS) {
        if (claim.pattern.test(line) && !NEGATION.test(line)) {
          problems.push({
            id: `claim-${claim.id}`, file, line: index + 1,
            detail: `${file}:${index + 1} claims "${line.match(claim.pattern)[0]}", which no release evidence backs. Say what was checked instead.`,
          });
        }
      }
    });
  }

  for (const file of MACHINE_SYNC_CLAIM_FILES) {
    const body = files[file];
    if (typeof body !== 'string') continue;
    const makesClaim = /(?:machines?|computers?|another FLUJO).{0,220}agents?|agents?.{0,120}(?:in step|synchron|machines?|computers?)/is.test(body);
    if (!makesClaim) continue;
    const hasException = file.endsWith('/help.ts')
      ? [
        /without memory/i, /sin memoria/i, /ohne Gedächtnis/i, /sans mémoire/i,
        /senza memoria/i, /sem memória/i, /不带记忆/,
      ].every((pattern) => pattern.test(body))
      : /agents? (?:without memory|that do not keep memory)|agents? with memory.{0,180}(?:not kept|not copied|by hand|manually)/is.test(body);
    if (!hasException) {
      problems.push({
        id: 'missing-agent-memory-sync-exception', file,
        detail: `${file} must say that machines keep only agents without memory in step, while agents with memory are copied by hand and keep separate memories.`,
      });
    }
  }

  const approvalBody = files[PROGRAM_CHAT_APPROVAL_FILE];
  if (typeof approvalBody === 'string'
      && !/new chat created by a program.{0,160}(?:Don['’]t ask|do not ask).{0,160}unless the program sets an approval policy/is.test(approvalBody.replace(/[*_`]/g, '').replace(/\s+/g, ' '))) {
    problems.push({
      id: 'missing-program-chat-default', file: PROGRAM_CHAT_APPROVAL_FILE,
      detail: `${PROGRAM_CHAT_APPROVAL_FILE} must say that a new chat created by a program starts with Don't ask unless the program sets an approval policy.`,
    });
  }
  return problems;
}

export function checkDeletionDocs(files) {
  const problems = [];
  for (const [file, body] of Object.entries(files)) {
    if (body.includes('MCP_SERVER_IN_USE') && !/without a plan[^\n]*MCP_SERVER_IN_USE/i.test(body)) {
      problems.push({
        id: 'stale-app-delete', file,
        detail: `${file} must say that DELETE without a plan moves the app to trash now, and only a supplied stale plan answers 409 MCP_SERVER_IN_USE.`,
      });
    }
    if (body.includes('FLOW_IN_USE') && !/without a plan[^\n]*FLOW_IN_USE/i.test(body)) {
      problems.push({
        id: 'stale-agent-delete', file,
        detail: `${file} must say that DELETE without a plan moves the agent to trash now, and only a supplied stale plan answers 409 FLOW_IN_USE.`,
      });
    }
  }
  return problems;
}

/** Settings before a command, such as `NAME=value OTHER="two words" `. */
const ENVIRONMENT = String.raw`^(?:[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|[^\s"'])*\s+)*`;

const normalizeWord = (value) => withoutTags(value)
  .replace(/[`*_]/g, '')
  .replace(/\s+/g, ' ')
  .trim()
  .toLocaleLowerCase('en');

const matchesWord = (word, value) => {
  const available = normalizeWord(word);
  const wanted = normalizeWord(value);
  const expression = available.split(/(\{[^}]+\})/g).map((part) => (
    /^\{[^}]+\}$/.test(part) ? '.+' : part.replace(/[.*+?^$()|[\]\\]/g, '\\$&')
  )).join('');
  return new RegExp(`^${expression}$`, 'i').test(wanted);
};

const hasWord = (words, value) => [...words].some((word) => matchesWord(word, value));

const hasRoute = (routes, value) => {
  if (routes.has(value)) return true;
  return [...routes].some((route) => {
    if (!route.includes('[')) return false;
    const expression = route
      .replace(/[.*+?^$()|{}\\]/g, '\\$&')
      .replace(/\\\[\\\[\.\.\.([^\]]+)\\\]\\\]/g, '.+')
      .replace(/\\\[\.\.\.([^\]]+)\\\]/g, '.+')
      .replace(/\\\[([^\]]+)\\\]/g, '[^/]+');
    return new RegExp(`^${expression}$`).test(value);
  });
};

const localTarget = (file, target) => {
  const withoutFragment = target.split('#')[0].split('?')[0];
  if (!withoutFragment) return undefined;
  try {
    return path.posix.normalize(path.posix.join(path.posix.dirname(file), decodeURIComponent(withoutFragment)));
  } catch {
    return path.posix.normalize(path.posix.join(path.posix.dirname(file), withoutFragment));
  }
};

const lineOf = (text, offset) => text.slice(0, offset).split(/\r?\n/).length;
const problem = (id, file, line, detail) => ({ id, file, line, detail });

export function checkUserDocReferences(docs, sources) {
  const problems = [];
  for (const [file, body] of Object.entries(docs)) {
    for (const match of body.matchAll(/\bnode\s+(?:\.\/)?bin\/flujo\.mjs\b/g)) {
      const at = lineOf(body, match.index);
      problems.push(problem(
        'repository-local-command', file, at,
        `${file}:${at} tells an installed user to run a source-checkout file. Use npx ${sources.packageName}@latest, the ${[...sources.packageBins][0]} command, or an npm script for a source checkout.`,
      ));
    }
    for (const match of body.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
      const target = match[1].trim().replace(/^<|>$/g, '');
      if (/^(?:https?:|mailto:)/i.test(target) || target.startsWith('#')) continue;
      const at = lineOf(body, match.index);
      if (target.startsWith('/')) {
        const route = target.split(/[?#]/)[0];
        if (!hasRoute(sources.appRoutes, route)) {
          problems.push(problem('missing-app-route', file, at, `${file}:${at} names app route ${route}, but no page or route provides it.`));
        }
        continue;
      }
      const resolved = localTarget(file, target);
      if (resolved && !sources.repositoryPaths.has(resolved) && !sources.repositoryPaths.has(`${resolved}/README.md`)) {
        problems.push(problem('missing-local-path', file, at, `${file}:${at} links to ${target}, but that repository path does not exist.`));
      }
    }

    let fenced = false;
    lines(body).forEach((line, index) => {
      const fence = /^\s*```(.*)$/.exec(line);
      if (fence) {
        const language = fence[1].trim().toLowerCase();
        fenced = fenced ? false : /^(?:sh|bash|shell|powershell|pwsh|console)$/.test(language);
        return;
      }
      if (!fenced) return;
      const command = line.trim().replace(/^\$\s*/, '');
      const node = new RegExp(`${ENVIRONMENT}node\\s+(?!-)([^\\s'"]+)`).exec(command);
      if (node && /^(?:\.\/)?(?:scripts|bin)\//.test(node[1])) {
        const target = node[1].replace(/^\.\//, '');
        if (!sources.repositoryPaths.has(target)) {
          problems.push(problem('missing-command-path', file, index + 1, `${file}:${index + 1} runs ${target}, but that file does not exist.`));
        }
      }
      const npm = new RegExp(`${ENVIRONMENT}npm\\s+run\\s+([^\\s]+)`).exec(command);
      if (npm && !sources.packageScripts.has(npm[1])) {
        problems.push(problem('missing-npm-script', file, index + 1, `${file}:${index + 1} runs npm script ${npm[1]}, but package.json does not provide it.`));
      }
    });

    for (const match of body.matchAll(/\b(Open|Choose|Select|Press|Click|Under|Go to)\s+(?:the\s+)?\*\*([^*]+)\*\*/gi)) {
      const verb = match[1].toLowerCase();
      const labels = match[2].split(/\s*→\s*/).filter(Boolean);
      labels.forEach((label, part) => {
        if (hasWord(sources.appWords, label)) return;
        const at = lineOf(body, match.index);
        const id = (verb === 'open' || verb === 'go to') && part === 0 ? 'missing-screen-name' : 'missing-app-word';
        problems.push(problem(id, file, at, `${file}:${at} names "${label}", but that wording is not in the app's English catalog.`));
      });
    }
  }
  return problems;
}

const sharedWords = (left, right) => {
  const words = (value) => new Set(normalizeWord(value).split(/\s+/).filter((word) => !['a', 'an', 'the', 'this'].includes(word)));
  const wanted = words(left);
  return [...words(right)].filter((word) => wanted.has(word)).length;
};

const nearestWord = (words, value) => [...words].sort((left, right) => (
  sharedWords(value, right) - sharedWords(value, left)
))[0];

export function checkPublishedLabels(files, sources) {
  const problems = [];
  for (const [file, body] of Object.entries(files)) {
    lines(body).forEach((line, index) => {
      const labels = [...line.matchAll(/\*\*([^*]+)\*\*|<strong>([^<]+)<\/strong>/gi)];
      let screen;
      let previousEnd = 0;
      for (const match of labels) {
        const between = line.slice(previousEnd, match.index);
        if (screen && !line.includes('<li>') && /[.!?]\s/.test(between)) screen = undefined;
        const parts = (match[1] ?? match[2]).split(/\s*→\s*/).filter(Boolean);
        for (let part = 0; part < parts.length; part += 1) {
          const label = parts[part].trim();
          const prefix = withoutTags(line.slice(0, match.index));
          const startsInstruction = part > 0 || /\b(?:open|choose|select|go to|from|under|in)\s+(?:the\s+)?$/i.test(prefix);
          if (sources.screenWords.has(label) && (startsInstruction || screen)) {
            screen = label;
            continue;
          }
          if (!screen || hasWord(sources.screenWords.get(screen) ?? new Set(), label)) continue;
          const expected = nearestWord(sources.screenWords.get(screen), label);
          problems.push(problem(
            'wrong-screen-label',
            file,
            index + 1,
            `${file}:${index + 1} says "${label}" after opening ${screen}, but that screen says "${expected}". Use its exact words.`,
          ));
        }
        previousEnd = match.index + match[0].length;
      }
    });
  }

  const firstAgent = files['githubpages/guides/first-agent/index.html'];
  if (typeof firstAgent === 'string') {
    const paste = firstAgent.search(/paste (?:the )?address/i);
    const recognizedAction = firstAgent.indexOf('Add the app at this address');
    const works = firstAgent.indexOf('Works');
    const extraAdd = /<strong>Add<\/strong>/i.test(firstAgent);
    if (paste < 0 || recognizedAction < paste || works < recognizedAction || extraAdd) {
      problems.push(problem(
        'wrong-app-address-journey', 'githubpages/guides/first-agent/index.html', 1,
        'The first-agent guide must paste the address before choosing "Add the app at this address", then wait for "Works" without naming an extra Add button.',
      ));
    }
  }
  return problems;
}

export const SCREEN_CATALOGS = Object.freeze({
  'AI models': ['aiModels.ts', 'models.ts'],
  Apps: ['apps.ts', 'appsAdd.ts'],
  Agents: ['agents.ts', 'agentBuild.ts', 'agentEdit.ts', 'agentPage.ts', 'flows.ts'],
  Automations: ['automations.ts', 'automationForm.ts', 'automationPage.ts', 'automationWords.ts'],
  Machines: ['machines.ts', 'machineChanges.ts', 'fleet.ts', 'fleetInStep.ts', 'fleetIntroductions.ts', 'fleetProblems.ts', 'fleetReach.ts'],
  Usage: ['usage.ts'],
  Settings: ['settings.ts', 'settingsPage.ts', 'settingsStart.ts', 'settingsWords.ts'],
  Help: ['help.ts', 'docs.ts'],
  Chats: ['chat.ts', 'chatBox.ts', 'chatCards.ts', 'chatDetails.ts', 'chatList.ts', 'chatMeeting.ts', 'chatPage.ts', 'chatSetup.ts', 'chatSlash.ts'],
});

/** "Save", "Create", "Star" and the like: the same words on every page. */
const ON_EVERY_SCREEN = ['shared.ts'];

const ignoredFolders = new Set(['.git', '.next', 'node_modules']);

async function walk(folder, relative = '', found = new Set()) {
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (entry.isDirectory() && ignoredFolders.has(entry.name)) continue;
    const name = relative ? `${relative}/${entry.name}` : entry.name;
    found.add(name);
    if (entry.isDirectory()) await walk(path.join(folder, entry.name), name, found);
  }
  return found;
}

const decodeCatalogWord = (word, quote = "'") => word
  .replace(new RegExp(`\\\\${quote}`, 'g'), quote)
  .replace(/\\n/g, '\n')
  .replace(/\\\\/g, '\\');

export async function readReferenceSources(root = process.cwd()) {
  const repositoryPaths = await walk(root);
  const packageJson = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  const packageScripts = new Set(Object.keys(packageJson.scripts ?? {}));
  const appRoutes = new Set(['/']);
  for (const file of repositoryPaths) {
    const match = /^src\/app(?:\/(.*))?\/(?:page|route)\.tsx?$/.exec(file);
    if (!match) continue;
    const route = (match[1] ?? '').split('/').filter((part) => !/^\(.+\)$/.test(part) && !part.startsWith('@')).join('/');
    appRoutes.add(`/${route}`.replace(/\/$/, '') || '/');
  }

  const appWords = new Set();
  const catalogWords = new Map();
  for (const file of repositoryPaths) {
    if (!/^src\/frontend\/i18n\/catalogs\/.+\.ts$/.test(file)) continue;
    const source = await readFile(path.join(root, ...file.split('/')), 'utf8');
    const words = new Set();
    for (const match of source.matchAll(/^\s*'[^']+':\s*\[\s*'((?:\\.|[^'\\])*)'/gm)) words.add(decodeCatalogWord(match[1]));
    for (const match of source.matchAll(/^\s*'[^']+':\s*\[\s*"((?:\\.|[^"\\])*)"/gm)) words.add(decodeCatalogWord(match[1], '"'));
    for (const word of words) appWords.add(word);
    catalogWords.set(path.posix.basename(file), words);
  }
  const screenWords = new Map(Object.entries(SCREEN_CATALOGS).map(([screen, catalogs]) => [
    screen,
    new Set([...catalogs, ...ON_EVERY_SCREEN].flatMap((catalog) => [...(catalogWords.get(catalog) ?? [])])),
  ]));
  const packageBins = new Set(typeof packageJson.bin === 'string' ? [packageJson.name] : Object.keys(packageJson.bin ?? {}));
  return {
    repositoryPaths, packageScripts, packageName: packageJson.name, packageBins,
    appRoutes, appWords, screenWords, screenNames: new Set(screenWords.keys()),
  };
}

async function readFiles(fileNames, root) {
  const files = {};
  for (const file of fileNames) {
    try {
      files[file] = await readFile(path.join(root, file), 'utf8');
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }
  return files;
}

export const readClaimFiles = (root = process.cwd()) => readFiles(CLAIM_FILES, root);
export const readDeletionDocFiles = (root = process.cwd()) => readFiles(DELETE_DOC_FILES, root);

export async function readUserDocFiles(root = process.cwd()) {
  const files = {};
  for (const file of USER_DOC_FILES) {
    try {
      files[file] = await readFile(path.join(root, ...file.split('/')), 'utf8');
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }
  return files;
}

const userDocSet = new Set(USER_DOC_FILES);

export const isPublishedSurface = (file) => userDocSet.has(file)
  || (/^githubpages\/.+\.html$/.test(file) && !file.startsWith('githubpages/short/'))
  || /^docs\/feature-map\/.+\.md$/.test(file)
  || /^src\/frontend\/i18n\/catalogs\/.+\.ts$/.test(file);

export async function readPublishedSurfaceFiles(root, repositoryPaths) {
  return readFiles([...repositoryPaths].filter(isPublishedSurface), root);
}

export async function checkRepository(root = process.cwd()) {
  const sources = await readReferenceSources(root);
  const published = await readPublishedSurfaceFiles(root, sources.repositoryPaths);
  return {
    surfaces: Object.keys(published).length,
    problems: [
      ...checkDocsClaims(await readClaimFiles(root)),
      ...checkDeletionDocs(await readDeletionDocFiles(root)),
      ...checkUserDocReferences(await readUserDocFiles(root), sources),
      ...checkPublishedLabels(published, sources),
    ],
  };
}

export async function main({ root = process.cwd(), log = console.log, error = console.error } = {}) {
  const { surfaces, problems } = await checkRepository(root);
  if (!problems.length) {
    log(`Docs: current claims and ${surfaces} published surfaces agree with their screen, app and repository contracts.`);
    return 0;
  }
  error(`Docs: ${problems.length} problem(s).`);
  for (const entry of problems) error(`- ${entry.detail}`);
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}
