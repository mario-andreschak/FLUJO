/**
 * ShadowRepoService — git-based shadow-repository snapshots for installed
 * host-path MCP packages (issue #250).
 *
 * Those packages can mutate the host with no undo. Confinement
 * (`internal/confinement.ts`) limits *where* writes land but nothing records
 * *what* changed or can put it back — which matters most for scheduled /
 * unattended runs where nobody watches the diff go by.
 *
 * This service captures the confinement roots into a **separate shadow git
 * repository** whose gitdir lives under `getDataDir()/snapshots/<hash(root)>`
 * and whose *work tree is the confinement root itself*. Every git command is
 * issued with an explicit `--git-dir=<shadow>` / `--work-tree=<root>`, so the
 * user's own git state (their real `.git`: index, HEAD, branches, stash,
 * reflog) is **provably never touched** — an explicit acceptance criterion of
 * issue #250. Git also never descends into a nested `.git`, so the real repo's
 * internals are not captured either.
 *
 * Everything here is BEST-EFFORT: any failure is logged and degrades to
 * "no snapshot" (returns `null`) — a capture failure must never abort a run.
 *
 * Skipped when the target is not a git repository (mirrors opencode: we only
 * snapshot real project directories, which also skips the default
 * `getDataDir()` root).
 */
import path from 'path';
import crypto from 'crypto';
import { promises as fs } from 'fs';
import { simpleGit, type SimpleGit } from 'simple-git';
import { LONG_PATHS } from '@/utils/git/longPaths';
import { createLogger } from '@/utils/logger';
import { _setSnapshotStoreDirForTests, LOOK_REFS, snapshotStore } from './SnapshotStore';
import { getWorkspaceDataDir } from '@/utils/workspace';
import { canonicalRealpath } from '@/utils/realpath';

const log = createLogger('backend/services/snapshot/ShadowRepoService');

export interface ChangedFile {
  /** Repo-relative POSIX path of the changed file. */
  path: string;
  /** git name-status code: A(dded) / M(odified) / D(eleted) / R(enamed) / … */
  status: string;
}

/** What putting files back did. */
export interface PutBack {
  /** The saved state from just before, to go back to. */
  before: string;
  /** The files that are still different: another program holds them, or they are write-protected. */
  left: string[];
  /** The files that are back: what they were until then, and what they are now. */
  changed: FileVersions[];
}

/** One file on both sides of a comparison: its mode and content id, or null where it does not exist. */
export interface FileVersions {
  path: string;
  was: string | null;
  now: string | null;
}

// The shadow-repo root (gitdirs live under here). Overridable for tests via
// _setShadowRepoDirForTests, mirroring conversationLog's test seam.
let shadowRootDir: string | null = null;

/** Test seam: point the shadow-repo store at a temp directory. Returns previous. */
export function _setShadowRepoDirForTests(dir: string | null): string | null {
  const previous = shadowRootDir;
  shadowRootDir = dir;
  _setSnapshotStoreDirForTests(dir);
  return previous;
}

function resolveShadowRootDir(): string {
  if (shadowRootDir) return shadowRootDir;
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy, so importing this module never touches workspace paths (#406)
  const { getWorkspaceDataDir } = require('@/utils/workspace');
  return path.join(getWorkspaceDataDir(), 'snapshots');
}

/**
 * Resolve a path to its canonical on-disk form (long name, real target, real
 * casing). Falls back to the plain resolved path when the target cannot be
 * canonicalized, so a missing path is still comparable rather than throwing.
 */
async function canonicalPath(target: string): Promise<string> {
  const resolved = path.resolve(target);
  return canonicalRealpath(resolved).catch(() => resolved);
}

/** Deterministic shadow gitdir for a confinement root. */
function gitDirFor(root: string): string {
  const abs = path.resolve(root);
  const hash = crypto.createHash('sha1').update(abs).digest('hex').slice(0, 16);
  return path.join(resolveShadowRootDir(), hash, 'git');
}

/**
 * A simple-git client whose cwd is the confinement root but whose every command
 * is pinned to the SEPARATE shadow gitdir (never the user's real `.git`). The
 * `--git-dir` / `--work-tree` prefix is applied per-call via raw().
 */
function clientFor(root: string): SimpleGit {
  // Every raw call below prefixes the computed shadow gitdir and the
  // confinement root. v4 blocks these Git path switches unless this client
  // explicitly permits them; do not use this option for general Git clients.
  return simpleGit({ baseDir: path.resolve(root), unsafe: { allowUnsafeConfigPaths: true } });
}

function gitArgs(root: string): string[] {
  return [
    // File names as they are: not quoted in answers, not read as patterns in requests.
    '--literal-pathspecs', '-c', 'core.quotepath=false', '-c', LONG_PATHS,
    `--git-dir=${gitDirFor(root)}`, `--work-tree=${path.resolve(root)}`,
  ];
}

/** A command line holds only so many characters (32,767 on Windows), so long lists are asked for in parts. */
const PATHS_PER_COMMAND = 100;

function inParts<T>(items: readonly T[]): T[][] {
  return Array.from({ length: Math.ceil(items.length / PATHS_PER_COMMAND) }, (_part, index) =>
    items.slice(index * PATHS_PER_COMMAND, (index + 1) * PATHS_PER_COMMAND));
}

/** The answer of `git diff --raw -z`: `:<mode> <mode> <id> <id> <status>`, then the path. */
function parseRawDiff(out: string): FileVersions[] {
  const version = (mode: string, id: string) => /^0+$/.test(id) ? null : `${mode} ${id}`;
  const fields = out.split('\0');
  return Array.from({ length: Math.floor(fields.length / 2) }, (_file, index) => {
    const [modeBefore, modeNow, idBefore, idNow] = fields[index * 2].slice(1).split(' ');
    return { path: fields[index * 2 + 1], was: version(modeBefore, idBefore), now: version(modeNow, idNow) };
  });
}

class ShadowRepoService {
  private async isEligibleRoot(root: string): Promise<boolean> {
    try {
      const abs = path.resolve(root);
      const stat = await fs.stat(abs).catch(() => null);
      if (!stat || !stat.isDirectory()) return false;
      const git = simpleGit(abs);
      if (!(await git.checkIsRepo())) return false;
      const topLevel = (await git.raw(['rev-parse', '--show-toplevel'])).trim();
      // git always reports the canonical path, so a caller-supplied root that
      // merely SPELLS the same directory differently — a Windows 8.3 short name
      // like C:\Users\MARIO~1\..., a symlink, or a junction — would fail a raw
      // string comparison and silently disable snapshots for that repository.
      // Canonicalize both sides before deciding they differ.
      return await canonicalPath(topLevel) === await canonicalPath(abs);
    } catch {
      return false;
    }
  }

  /**
   * True when `root` is an existing git repository.
   * Read-only: `checkIsRepo` inspects the real repo but never mutates it.
   */
  async isEnabledFor(root: string): Promise<boolean> {
    const eligible = await this.isEligibleRoot(root);
    if (!eligible) log.debug('isEnabledFor: not a git repo / unavailable', { root });
    return eligible;
  }

  /** Ensure the shadow gitdir exists and is initialised (idempotent). */
  private async ensureShadowRepo(root: string): Promise<void> {
    const gitDir = gitDirFor(root);
    const head = path.join(gitDir, 'HEAD');
    const exists = await fs
      .access(head)
      .then(() => true)
      .catch(() => false);
    if (exists) return;
    await fs.mkdir(gitDir, { recursive: true });
    const git = clientFor(root);
    await git.raw([...gitArgs(root), 'init']);
    // Identity + no signing so commits succeed in headless / CI environments
    // regardless of the operator's global git config.
    await git.raw([...gitArgs(root), 'config', 'user.email', 'snapshot@flujo.local']);
    await git.raw([...gitArgs(root), 'config', 'user.name', 'FLUJO Snapshot']);
    await git.raw([...gitArgs(root), 'config', 'commit.gpgsign', 'false']);
    await git.raw([...gitArgs(root), 'config', 'core.autocrlf', 'false']);
  }

  /** The files the index of `git` lists now, as a commit without a parent, so each one can expire on its own. */
  private async commitIndex(root: string, git: SimpleGit): Promise<string> {
    const tree = (await git.raw([...gitArgs(root), 'write-tree'])).trim();
    return (await git.raw([
      ...gitArgs(root),
      'commit-tree',
      tree,
      '-m',
      `snapshot ${new Date().toISOString()}`,
    ])).trim();
  }

  private async captureCommit(root: string): Promise<string> {
    await this.ensureShadowRepo(root);
    const git = clientFor(root);
    await git.raw([...gitArgs(root), 'add', '-A']);
    // The returned SHA is held by a retention-owned ref until policy
    // explicitly removes it.
    const sha = await this.commitIndex(root, git);
    const previousHead = await git.raw([...gitArgs(root), 'rev-parse', '--verify', 'HEAD'])
      .then(value => value.trim())
      .catch(() => '');
    if (/^[a-f0-9]{40,64}$/i.test(previousHead)) {
      const legacyRef = `refs/flujo/legacy/${previousHead}`;
      const alreadyRetained = await git.raw([
        ...gitArgs(root),
        'for-each-ref',
        '--format=%(objectname)',
        'refs/flujo',
      ]).then(value => value.split(/\s+/).includes(previousHead));
      if (!alreadyRetained) await git.raw([...gitArgs(root), 'update-ref', legacyRef, previousHead]);
    }
    const ref = `refs/flujo/captures/${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    await git.raw([...gitArgs(root), 'update-ref', ref, sha]);
    await git.raw([...gitArgs(root), 'update-ref', 'HEAD', sha]);
    return sha;
  }

  private async assertSnapshotAvailable(root: string, sha: string): Promise<void> {
    if (!/^[a-f0-9]{40,64}$/i.test(sha) && sha !== 'HEAD') {
      throw new Error('Invalid snapshot reference');
    }
    const git = clientFor(root);
    await git.raw([...gitArgs(root), 'fsck', '--full', '--no-dangling']);
    await git.raw([...gitArgs(root), 'cat-file', '-e', `${sha}^{commit}`]);
  }

  /**
   * Capture the current worktree state of `root` into the shadow repo and
   * return the commit SHA, or `null` when disabled / on any failure. Respects
   * the root's `.gitignore`, includes untracked files, and always produces an
   * independently retained commit. NEVER throws.
   */
  async capture(root: string): Promise<string | null> {
    if (!(await this.isEnabledFor(root))) return null;
    try {
      if (!(await snapshotStore.ensureCaptureCapacity())) {
        log.warn('capture suspended because snapshot retention cannot make safe space');
        return null;
      }
      const sha = await snapshotStore.withAccess(
        'capture',
        () => this.captureCommit(root),
      );
      await snapshotStore.cleanupWhenNeeded();
      return sha || null;
    } catch (err) {
      log.warn('capture failed — degrading to no snapshot', { root, err });
      return null;
    }
  }

  private async keepLook(root: string, git: SimpleGit, owner: object): Promise<string> {
    const state = await this.commitIndex(root, git);
    await git.raw([...gitArgs(root), 'update-ref', `${LOOK_REFS}${state}`, state]);
    snapshotStore.hold(state, owner);
    return state;
  }

  /**
   * How `root` is right now, to `compare` with a moment later. Kept until `forgetLook`, or as long as `owner` lives.
   * Null when the folder keeps no saved states. Unlike `capture` it does not look after the rest of the store.
   */
  async look(root: string, owner: object): Promise<string | null> {
    if (!(await this.isEnabledFor(root)) || !(await snapshotStore.hasFreeSpace())) return null;
    return snapshotStore.withAccess('capture', async () => {
      await this.ensureShadowRepo(root);
      const git = clientFor(root);
      await git.raw([...gitArgs(root), 'add', '-A']);
      return this.keepLook(root, git, owner);
    });
  }

  /** The files that differ from the look `state`; with an `owner` also a new look when any does. */
  async compare(root: string, state: string, owner?: object): Promise<{ changed: FileVersions[]; state?: string }> {
    return snapshotStore.withAccess('capture', async () => {
      const git = clientFor(root);
      await git.raw([...gitArgs(root), 'add', '-A']);
      const changed = parseRawDiff(await git.raw([
        ...gitArgs(root), 'diff', '--cached', '--raw', '--no-abbrev', '--no-renames', '-z', state,
      ]));
      return { changed, ...(owner && changed.length > 0 ? { state: await this.keepLook(root, git, owner) } : {}) };
    });
  }

  async forgetLook(root: string, state: string): Promise<void> {
    await snapshotStore.withAccess('capture', async () => {
      await clientFor(root).raw([...gitArgs(root), 'update-ref', '-d', `${LOOK_REFS}${state}`]);
      snapshotStore.letGo(state);
    });
  }

  /**
   * A state that holds only the files of `versions` as they `was`, beside those `onto` holds already. It takes the
   * place of `onto` once `save` has stored where it belongs, so cleanup never finds it without an owner.
   */
  async addToState(root: string, onto: string | null, versions: readonly FileVersions[], save: (state: string) => Promise<void>): Promise<void> {
    await snapshotStore.withAccess('capture', async () => {
      const index = path.join(gitDirFor(root), `index-${crypto.randomUUID()}`);
      const git = simpleGit({ baseDir: path.resolve(root), unsafe: { allowUnsafeConfigPaths: true }, allowEnvironment: ['GIT_INDEX_FILE'] })
        .env('GIT_INDEX_FILE', index);
      try {
        await git.raw([...gitArgs(root), 'read-tree', onto ?? '--empty']);
        for (const part of inParts(versions.filter(file => file.was === null))) {
          await git.raw([...gitArgs(root), 'update-index', '--force-remove', '--', ...part.map(file => file.path)]);
        }
        for (const part of inParts(versions.filter(file => file.was !== null))) {
          await git.raw([
            ...gitArgs(root), 'update-index', '--add', '--replace',
            ...part.flatMap(file => ['--cacheinfo', `${file.was!.replace(' ', ',')},${file.path}`]),
          ]);
        }
        const state = await this.commitIndex(root, git);
        await git.raw([...gitArgs(root), 'update-ref', `${LOOK_REFS}${state}`, state]);
        await save(state);
        if (onto && onto !== state) await git.raw([...gitArgs(root), 'update-ref', '-d', `${LOOK_REFS}${onto}`]);
      } finally {
        await fs.rm(index, { force: true });
      }
    });
  }

  /**
   * List changed paths between two snapshots (or between a snapshot and the
   * working tree when `to` is omitted) without loading file content. Returns
   * `[]` on any failure.
   */
  async files(root: string, from: string, to?: string): Promise<ChangedFile[]> {
    try {
      return await snapshotStore.withAccess('read', async () => {
        await this.assertSnapshotAvailable(root, from);
        if (to) await this.assertSnapshotAvailable(root, to);
        const git = clientFor(root);
        const range = to ? [from, to] : [from];
        const out = await git.raw([...gitArgs(root), 'diff', '--no-renames', '--name-status', ...range]);
        return this.parseNameStatus(out);
      });
    } catch (err) {
      log.warn('files() failed', { root, from, to, err });
      return [];
    }
  }

  /** Whether the state `sha` names is still stored. */
  async isAvailable(root: string, sha: string): Promise<boolean> {
    try {
      await snapshotStore.withAccess('read', () => clientFor(root).raw([...gitArgs(root), 'cat-file', '-e', `${sha}^{commit}`]));
      return true;
    } catch {
      return false;
    }
  }

  /** Per-file unified patch between two snapshots (or snapshot→worktree), of the given `paths` or of every file. */
  async diff(root: string, from: string, to?: string, paths?: readonly string[]): Promise<string> {
    try {
      return await snapshotStore.withAccess('read', async () => {
        await this.assertSnapshotAvailable(root, from);
        if (to) await this.assertSnapshotAvailable(root, to);
        const git = clientFor(root);
        const range = to ? [from, to] : [from];
        if (!paths) return git.raw([...gitArgs(root), 'diff', ...range]);
        let patch = '';
        for (const part of inParts(paths)) {
          patch += await git.raw([...gitArgs(root), 'diff', '--no-renames', ...range, '--', ...part]);
        }
        return patch;
      });
    } catch (err) {
      log.warn('diff() failed', { root, from, to, err });
      return '';
    }
  }

  /**
   * Selectively revert the worktree of `root` to the state captured in
   * `toSnapshot`, touching ONLY the given `paths` (or every path that changed
   * since `toSnapshot` when `paths` is omitted). Files created after the
   * snapshot are removed; modified/deleted files are restored to their snapshot
   * content. Unrelated edits are left alone.
   *
   * Reversible: a pre-revert snapshot is captured FIRST. Returns `null` when
   * nothing could be put back at all.
   */
  async revert(root: string, toSnapshot: string, paths?: string[]): Promise<PutBack | null> {
    if (!(await this.isEligibleRoot(root))) return null;
    try {
      return await snapshotStore.withAccess('revert', async () => {
        await this.assertSnapshotAvailable(root, toSnapshot);
        // Anchor and target share one lease. Retention cannot expire either SHA
        // between validation and the selective worktree update.
        const before = await this.captureCommit(root);
        const git = clientFor(root);
        const different = async (files: readonly string[]) => parseRawDiff(await git.raw([
          ...gitArgs(root), 'diff', '--cached', '--raw', '--no-abbrev', '--no-renames', '-z', toSnapshot, '--', ...files,
        ]));
        const wanted = paths && paths.length
          ? new Set(paths.map((p) => p.replace(/\\/g, '/')))
          : null;
        const left: string[] = [];
        const changed: FileVersions[] = [];
        for (const part of inParts((await different([])).filter(file => !wanted || wanted.has(file.path)))) {
          const files = part.map(file => file.path);
          for (const command of [['restore', `--source=${toSnapshot}`, '--worktree'], ['update-index', '--add', '--remove', '--replace']]) {
            await git.raw([...gitArgs(root), ...command, '--', ...files])
              .catch(err => log.warn('revert: not every file could be put back', { root, err }));
          }
          const still = new Set((await different(files)).map(file => file.path));
          left.push(...still);
          changed.push(...part.filter(file => !still.has(file.path)).map(({ was, now, ...file }) => ({ ...file, was: now, now: was })));
        }
        return { before, left, changed };
      });
    } catch (err) {
      log.warn('revert failed', { root, toSnapshot, err });
      return null;
    }
  }

  private parseNameStatus(out: string): ChangedFile[] {
    const files: ChangedFile[] = [];
    for (const line of out.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const parts = trimmed.split('\t');
      const status = parts[0];
      // For renames (R100) git prints old\tnew — take the new path.
      const filePath = parts[parts.length - 1];
      if (filePath) files.push({ path: filePath.replace(/\\/g, '/'), status });
    }
    return files;
  }
}

export const shadowRepoService = new ShadowRepoService();
export type { ShadowRepoService };
