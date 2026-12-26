'use strict';

/**
 * Prevent Next's dependency tracer from descending into runtime workspace data.
 *
 * Next 16 expands some dynamic runtime paths into project-wide globs before
 * outputFileTracingExcludes is applied. On Windows that traversal reaches
 * protected junctions or exhausts the heap in populated installations. Current
 * Next bundles glob inside @vercel/nft, so patching compiled/glob's prototype
 * does not reach that traversal. Give only those two bundled modules a pruned
 * filesystem view. Application code and other build tools keep the real fs.
 * next.config.mjs also excludes workspaces from the final output traces.
 *
 * The same view hides git metadata and every checkout nested in the project
 * (agent worktrees under .claude/worktrees, for example). A busy machine keeps
 * dozens of full checkouts there, and walking them exhausted the default heap.
 *
 * nft drops every file below a node_modules folder from the result of such a
 * glob, but only after walking all of them, once per glob. That was half of the
 * whole production build, so its view does not list node_modules at all. Files
 * of a package are still found: those globs start inside the package.
 */
const path = require('node:path');
const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const { fileURLToPath } = require('node:url');

const WORKSPACES_ROOT = path.resolve(process.cwd(), 'workspaces');
// Other git-ignored local data in the checkout. Agent worktrees each carry a
// full checkout plus node_modules (hundreds of GB on a busy machine), so a
// project-wide glob descending into them exhausts the build worker's heap.
const LOCAL_DATA_ROOTS = [
  '.git',
  'versions',
  'running',
  '.claude/worktrees',
  '.tmp',
  'goal-acceptance-artifacts',
  'soak-artifacts',
  'soak-smoke-artifacts',
  'benchmark-artifacts',
  'test-outputs',
  'persona-browser-artifacts',
  'feature-first-use-artifacts',
  'feature-browser-artifacts',
].map((relative) => path.resolve(process.cwd(), relative));
// Host login/config/cache is runtime user data, never an application asset.
// Dynamic Codex reads otherwise expand into its protected sandbox markers.
const CODEX_RUNTIME_ROOT = path.resolve(process.env.CODEX_HOME?.trim() || path.join(os.homedir(), '.codex'));
const PROJECT_ROOT = path.resolve(process.cwd());
if (path.relative(CODEX_RUNTIME_ROOT, PROJECT_ROOT) === '') {
  throw new Error('The Codex runtime home cannot be the build project.');
}
const NFT = require.resolve('next/dist/compiled/@vercel/nft');
const NEXT_GLOB = require.resolve('next/dist/compiled/glob');

function directoryPath(candidate) {
  return candidate instanceof URL ? fileURLToPath(candidate) : String(candidate);
}

function inside(root, value) {
  const relative = path.relative(root, value);
  return relative === '' || (
    relative !== '..'
    && !relative.startsWith(`..${path.sep}`)
    && !path.isAbsolute(relative)
  );
}

const nestedCheckouts = new Map();

function isGitDataOrNestedCheckout(target) {
  if (target === PROJECT_ROOT || !inside(PROJECT_ROOT, target)) return false;
  if (path.basename(target) === '.git') return true;
  let nested = nestedCheckouts.get(target);
  if (nested === undefined) {
    nested = fs.existsSync(path.join(target, '.git'));
    nestedCheckouts.set(target, nested);
  }
  return nested;
}

function isInsideWorkspaces(candidate) {
  const target = path.resolve(directoryPath(candidate));
  if (inside(WORKSPACES_ROOT, target)) return true;
  if (isGitDataOrNestedCheckout(target)) return true;
  if (LOCAL_DATA_ROOTS.some((root) => inside(root, target))) return true;
  // Managed checkouts can live under ~/.codex/worktrees. Preserve the project
  // and the directory chain leading to it, while pruning private siblings.
  return inside(CODEX_RUNTIME_ROOT, target)
    && !(inside(CODEX_RUNTIME_ROOT, PROJECT_ROOT)
      && (inside(PROJECT_ROOT, target) || inside(target, PROJECT_ROOT)));
}

function prunedFs(hiddenName) {
  const visible = (candidate, entries) => entries.filter((entry) => {
    const name = String(typeof entry === 'string' || Buffer.isBuffer(entry) ? entry : entry.name);
    return name !== hiddenName && !isInsideWorkspaces(path.join(directoryPath(candidate), name));
  });
  return {
    ...fs,
    readdir(candidate, ...args) {
      const callback = args.pop();
      if (isInsideWorkspaces(candidate)) {
        queueMicrotask(() => callback(null, []));
        return;
      }
      return fs.readdir(candidate, ...args, (error, entries) => {
        callback(error, error ? entries : visible(candidate, entries));
      });
    },
    readdirSync(candidate, ...args) {
      return isInsideWorkspaces(candidate) ? [] : visible(candidate, fs.readdirSync(candidate, ...args));
    },
    promises: {
      ...fs.promises,
      async readdir(candidate, ...args) {
        return isInsideWorkspaces(candidate) ? [] : visible(candidate, await fs.promises.readdir(candidate, ...args));
      },
    },
  };
}

const TRACING_FS = new Map([[NFT, prunedFs('node_modules')], [NEXT_GLOB, prunedFs()]]);

const originalLoad = Module._load;
Module._load = function loadWithWorkspaceExclusion(request, parent, isMain) {
  const tracingFs = TRACING_FS.get(parent?.filename);
  if (tracingFs) {
    if (request === 'fs' || request === 'node:fs') return tracingFs;
    if (request === 'fs/promises' || request === 'node:fs/promises') return tracingFs.promises;
  }
  return originalLoad.call(this, request, parent, isMain);
};
