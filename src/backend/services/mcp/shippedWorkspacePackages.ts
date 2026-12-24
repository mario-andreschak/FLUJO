import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import * as nodeModule from 'node:module';
import { SHIPPED_MCP_SERVERS, shippedMcpAppRoot } from './shippedServers';
import { inspectBundledMcpDependencyGraph } from '../security/bundledMcpDependencyGraph';
import { consentDiagnosticStage } from '../security/bundledConsentDiagnostic';
import { createLogger } from '@/utils/logger';
import { fileErrorCode, replaceFileWithRetry, retryTransientFileOperation } from '@/utils/transientFileRetry';
import { canonicalRealpath } from '@/utils/realpath';

const log = createLogger('backend/services/mcp/shippedWorkspacePackages');

// Application packages are templates. Copy only distributed code/build inputs,
// never a developer's node_modules, Git checkout, profile, or runtime userdata.
const PACKAGE_ASSETS = ['package.json', 'src', 'dist', 'scripts', 'tsconfig.json', 'README.md', 'LICENSE'];
const PACKAGE_NAMES = new Set([...SHIPPED_MCP_SERVERS.map(item => item.packageDirectory), 'shared']);
const copiesInFlight = new Map<string, Promise<void>>();
const TEMPLATE_MARKER = '.flujo-template.json';

async function optionalStat(file: string) {
  return fs.lstat(file).catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  });
}

async function realDirectory(directory: string): Promise<void> {
  const stat = await fs.lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error(`Shipped package directory must not be a symlink or junction: ${directory}`);
  }
}

async function copyAsset(source: string, destination: string): Promise<void> {
  const stat = await fs.lstat(source);
  if (stat.isSymbolicLink()) throw new Error(`Shipped package assets must not contain links: ${source}`);
  if (stat.isDirectory()) {
    await fs.mkdir(destination);
    for (const name of await fs.readdir(source)) {
      await copyAsset(path.join(source, name), path.join(destination, name));
    }
  } else if (stat.isFile()) {
    // eslint-disable-next-line flujo/no-endless-file-copy -- files of the installed FLUJO do not change while it runs, and the copy keeps their permissions
    await fs.copyFile(source, destination, constants.COPYFILE_EXCL);
  } else {
    throw new Error(`Unsupported shipped package asset: ${source}`);
  }
}

function samePackageFile(first: BigIntStats, second: BigIntStats): boolean {
  return first.dev === second.dev && first.ino === second.ino && first.size === second.size
    && first.mtimeNs === second.mtimeNs && first.ctimeNs === second.ctimeNs;
}

async function readPackageAsset(file: string, expected: BigIntStats): Promise<Buffer> {
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile() || !samePackageFile(expected, opened)) {
      throw new Error('A copied package asset changed before it could be read.');
    }
    // Read the admitted object, even if the pathname changes after admission.
    // Hard links remain supported; parent-directory containment is unchanged.
    const bytes = await handle.readFile();
    const named = await fs.lstat(file, { bigint: true });
    if (named.isSymbolicLink()) throw new Error('A copied package contains an unsupported linked asset.');
    if (!named.isFile() || BigInt(bytes.length) !== opened.size
      || !samePackageFile(opened, await handle.stat({ bigint: true })) || !samePackageFile(opened, named)) {
      throw new Error('A copied package asset changed while it was being read.');
    }
    return bytes;
  } finally {
    await handle.close();
  }
}

async function packageDigests(root: string, distributedOnly = false): Promise<{ assetSha256: string; runtimeSha256: string; portableRuntimeSha256: string }> {
  const hash = createHash('sha256');
  const runtimeHash = createHash('sha256');
  const portableRuntimeHash = createHash('sha256');
  const update = (entry: string, runtime: boolean, portableEntry = entry, portable = true) => {
    hash.update(entry);
    if (runtime) {
      runtimeHash.update(entry);
      if (portable) portableRuntimeHash.update(portableEntry);
    }
  };
  const walk = async (directory: string, prefix: string, parentRuntime: boolean) => {
    for (const name of (await fs.readdir(directory)).sort()) {
      if (!prefix && ['node_modules', '.git', TEMPLATE_MARKER].includes(name)) continue;
      if (!prefix && distributedOnly && !PACKAGE_ASSETS.includes(name)) continue;
      const runtime = prefix ? parentRuntime : ['package.json', 'dist', 'scripts'].includes(name);
      const relative = prefix ? `${prefix}/${name}` : name;
      const file = path.join(directory, name);
      const stat = await fs.lstat(file, { bigint: true });
      if (stat.isSymbolicLink()) throw new Error('A copied package contains an unsupported linked asset.');
      if (stat.isDirectory()) {
        update(`directory:${relative}\0`, runtime);
        await walk(file, relative, runtime);
      } else if (stat.isFile()) {
        // Both digests must describe these same bytes. A second runtime walk
        // could hash edits that were never checked against template provenance.
        const bytes = await readPackageAsset(file, stat);
        const rawDigest = createHash('sha256').update(bytes).digest('hex');
        // Windows checkouts may use CRLF for text files shipped as LF in the
        // Linux image. Keep the raw digest for template provenance, and compare
        // only newline-normalized text for cross-platform runtime identity.
        const textAsset = /\.(?:cjs|cts|js|json|map|mjs|mts|sh|ts)$/i.test(relative);
        // Latin-1 is byte-preserving here: unlike UTF-8 decoding, malformed
        // bytes cannot collapse to the same replacement character.
        const portableBytes = runtime && textAsset
          ? Buffer.from(bytes.toString('latin1').replace(/\r\n/g, '\n'), 'latin1') : bytes;
        const portableDigest = createHash('sha256').update(portableBytes).digest('hex');
        // npm omits test scripts from the packed Source while the OCI image
        // retains them. They cannot be launched as a bundled server runtime.
        const portable = !/^scripts\/.*\.test\.[cm]?[jt]s$/i.test(relative);
        update(`file:${relative}\0${rawDigest}\0`, runtime, `file:${relative}\0${portableDigest}\0`, portable);
      } else throw new Error('A copied package contains an unsupported asset.');
    }
  };
  await walk(root, '', false);
  return { assetSha256: hash.digest('hex'), runtimeSha256: runtimeHash.digest('hex'),
    portableRuntimeSha256: portableRuntimeHash.digest('hex') };
}

/** Where a package lives decides its fix: the installation is rebuilt, a workspace copy is the owner's. */
type PackageCopy = 'installation' | 'workspace';

async function unbuiltPackageError(root: string, name: string, copy: PackageCopy): Promise<Error> {
  const entry = path.join(root, 'dist', 'index.js');
  const lead = `Shipped package is not built: ${name}.`;
  if (copy === 'workspace') {
    return new Error(`${lead} This workspace's copy has no built code (${entry} is missing). `
      + `Run "npm run build" in ${root}, or remove that folder so FLUJO copies a fresh one (this discards changes made in it).`);
  }
  if ((await optionalStat(path.join(root, 'src')))?.isDirectory()) {
    return new Error(`${lead} ${entry} is missing because the built-in MCP packages were never built in this source checkout. `
      + `Run "npm run build:mcp" once in ${path.dirname(path.dirname(root))}, then try again.`);
  }
  return new Error(`${lead} This FLUJO installation is missing ${entry}. Reinstall or update FLUJO to repair it.`);
}

async function validatePackage(root: string, name: string, copy: PackageCopy): Promise<{ name: string; version?: string }> {
  await realDirectory(root);
  const manifestPath = path.join(root, 'package.json');
  const stat = await optionalStat(manifestPath);
  if (!stat?.isFile() || stat.isSymbolicLink()) throw new Error(`Shipped package manifest is missing: ${name}`);
  let manifest: { name: string; version?: string };
  try { manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8')); }
  catch { throw new Error(`Shipped package manifest is invalid: ${name}`); }
  const descriptor = SHIPPED_MCP_SERVERS.find(item => item.packageDirectory === name);
  const expected = descriptor ? [descriptor.packageId, ...(descriptor.legacyPackageIds ?? [])] : ['@flujo-ai/mcp-shared'];
  if (!manifest || !expected.includes(manifest.name)) {
    throw new Error(`The existing ${name} directory belongs to a different package; it was not overwritten.`);
  }
  if (name !== 'shared') {
    const dist = path.join(root, 'dist');
    if (!(await optionalStat(dist))) throw await unbuiltPackageError(root, name, copy);
    await realDirectory(dist);
    const entry = await optionalStat(path.join(dist, 'index.js'));
    if (!entry?.isFile() || entry.isSymbolicLink()) throw await unbuiltPackageError(root, name, copy);
  }
  return manifest;
}

async function dependencyLayout(appRoot: string, name: string) {
  const manifestPath = path.join(appRoot, 'mcp-servers', name, 'package.json');
  const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
  // This path belongs to an installed template, not a compile-time module.
  // Webpack erases a direct dynamic createRequire() call while warning about
  // its argument. Runtime lookup preserves native Node resolution and works
  // on Node 22.0, before process.getBuiltinModule was introduced in 22.3.
  const nativeCreateRequire: typeof nodeModule.createRequire = Reflect.get(nodeModule, 'createRequire');
  const resolver = nativeCreateRequire(manifestPath);
  const required = Object.keys(manifest.dependencies ?? {});
  const optional = Object.keys({ ...manifest.devDependencies, ...manifest.optionalDependencies });
  const packages: Array<{ name: string; root: string; directory: string }> = [];
  for (const dependency of new Set([...required, ...optional])) {
    if (!/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/i.test(dependency)) throw new Error('Invalid shipped package dependency name.');
    let found = false;
    for (const candidate of resolver.resolve.paths(dependency) ?? []) {
      const directory = path.join(candidate, dependency);
      if (!(await optionalStat(directory))) continue;
      const resolved = await canonicalRealpath(directory);
      await realDirectory(resolved);
      packages.push({ name: dependency, root: candidate, directory: resolved });
      found = true;
      break;
    }
    if (!found && required.includes(dependency)) throw new Error(`The installation is missing the ${dependency} dependency. Repair the application installation first.`);
  }
  const roots = [...new Set(packages.map(item => item.root))];
  return { packages, sharedRoot: roots.length === 1 ? await canonicalRealpath(roots[0]) : undefined };
}

/** Inspection only. Returned data is not consent or permission to execute. */
export async function inspectShippedWorkspaceProvenance(workspaceRoot: string, packageDirectory: string, appRoot = shippedMcpAppRoot()) {
  return consentDiagnosticStage('ASSETS', async () => {
  if (!SHIPPED_MCP_SERVERS.some(item => item.packageDirectory === packageDirectory)) throw new Error('Unknown shipped package.');
  const installation = await canonicalRealpath(appRoot);
  await realDirectory(installation);
  const source = path.join(installation, 'mcp-servers', packageDirectory);
  const destination = path.join(path.resolve(workspaceRoot), 'mcp-servers', packageDirectory);
  await validatePackage(source, packageDirectory, 'installation');
  await validatePackage(destination, packageDirectory, 'workspace');
  // Compare the same distributed assets clonePackage copies. Installation
  // userdata is excluded from that copy; snapshot edit detection stays broader.
  const [installed, copied] = await Promise.all([packageDigests(source, true), packageDigests(destination, true)]);
  if (installed.assetSha256 !== copied.assetSha256) throw new Error('Copied package differs from the installed revision.');
  const layout = await consentDiagnosticStage('DEP_LAYOUT', () => dependencyLayout(installation, packageDirectory));
  const { runtimeDependencies, dependencyNamespaceRoot } = await consentDiagnosticStage('DEP_LAYOUT', async () => {
  const runtimeManifest = JSON.parse(await fs.readFile(path.join(source, 'package.json'), 'utf8'));
  const runtimeNames = new Set(Object.keys({ ...runtimeManifest.dependencies, ...runtimeManifest.optionalDependencies }));
  const runtimeDependencies = layout.packages.filter(item => runtimeNames.has(item.name));
  let dependencyNamespaceRoot = installation;
  if (path.basename(path.dirname(installation)) === 'node_modules') {
    const application = JSON.parse(await fs.readFile(path.join(installation, 'package.json'), 'utf8'));
    if (application.name !== 'flujo-ai') throw new Error('Unrecognized flattened application installation.');
    dependencyNamespaceRoot = await canonicalRealpath(path.dirname(installation));
  }
  return { runtimeDependencies, dependencyNamespaceRoot };
  });
  const dependencyGraph = await consentDiagnosticStage('DEP_GRAPH', () => inspectBundledMcpDependencyGraph(dependencyNamespaceRoot, runtimeDependencies.map(item => item.directory)));
  const links = await consentDiagnosticStage('DEP_LINKS', async () => {
  const target = path.join(destination, 'node_modules');
  const links: Array<{ link: string; target: string }> = [];
  if (layout.sharedRoot) {
    if (!(await fs.lstat(target)).isSymbolicLink() || await canonicalRealpath(target) !== layout.sharedRoot) throw new Error('Copied dependency target differs from the installation.');
    links.push({ link: target, target: layout.sharedRoot });
  } else {
    await realDirectory(target);
    for (const dependency of layout.packages) {
      const link = path.join(target, dependency.name);
      if (!(await fs.lstat(link)).isSymbolicLink() || await canonicalRealpath(link) !== dependency.directory) throw new Error('Copied dependency target differs from the installation.');
      links.push({ link, target: dependency.directory });
    }
  }
  return links;
  });
  // Neither a workspace marker nor a source/name flag proves this comparison.
  return { installation, packageDirectory, sourceRoot: destination, assetDigest: copied.assetSha256,
    runtimeDigest: copied.runtimeSha256, dependencyLinks: links,
    dependencies: runtimeDependencies.map(item => ({ name: item.name, directory: item.directory })), dependencyNamespaceRoot, dependencyGraph };
  });
}

/** Only a package FLUJO copied has dependency links FLUJO may rewrite. */
async function isFlujoCopiedPackage(root: string): Promise<boolean> {
  try {
    const marker = JSON.parse(await fs.readFile(path.join(root, TEMPLATE_MARKER), 'utf8'));
    return marker?.version === 1 && marker?.dependencyPolicy === 'installation-resolution';
  } catch {
    return false;
  }
}

async function ensureDependencies(root: string, appRoot: string, name: string): Promise<void> {
  const target = path.join(root, 'node_modules');
  const existing = await optionalStat(target);
  // Existing ordinary dependency installations belong to the workspace owner.
  if (existing?.isDirectory() && !existing.isSymbolicLink()
    && !(await optionalStat(path.join(target, '.flujo-dependencies.json')))) return;
  const layout = await dependencyLayout(appRoot, name);
  if (existing) {
    if (existing.isSymbolicLink() && layout.sharedRoot
      && await canonicalRealpath(target).catch(() => '') === layout.sharedRoot) return;
    const isLinkDirectory = existing.isDirectory() && !existing.isSymbolicLink();
    if (isLinkDirectory) {
      let current = true;
      for (const dependency of layout.packages) {
        const link = path.join(target, dependency.name);
        if (!(await optionalStat(link))?.isSymbolicLink()
          || await canonicalRealpath(link).catch(() => '') !== dependency.directory) {
          current = false;
          break;
        }
      }
      if (current) return;
    }
    // These links point at the installation that made them. The data folder can outlive it
    // or be shared with another one, such as `npx flujo-ai` beside a global install, and
    // that must not stop the application from starting. Links are all that is removed here.
    if (!(await isFlujoCopiedPackage(root))) {
      throw new Error(isLinkDirectory
        ? 'The copied package dependency links are incomplete; existing dependencies were not replaced.'
        : 'The copied package dependency link is invalid; its existing dependencies were not replaced.');
    }
    if (isLinkDirectory) await fs.rm(target, { recursive: true, force: true });
    else await fs.unlink(target).catch(error => {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    });
  }
  try {
    if (layout.sharedRoot) {
      await fs.symlink(layout.sharedRoot, target, process.platform === 'win32' ? 'junction' : 'dir');
    } else {
      const stage = path.join(root, `.flujo-dependencies-${randomUUID()}`);
      await fs.mkdir(stage);
      try {
        await fs.writeFile(path.join(stage, '.flujo-dependencies.json'), JSON.stringify({ version: 1 }), { flag: 'wx' });
        for (const dependency of layout.packages) {
          const link = path.join(stage, dependency.name);
          await fs.mkdir(path.dirname(link), { recursive: true });
          await fs.symlink(dependency.directory, link, process.platform === 'win32' ? 'junction' : 'dir');
        }
        await fs.rename(stage, target);
      } finally {
        await fs.rm(stage, { recursive: true, force: true });
      }
    }
  } catch (error) {
    if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')
      || !(await optionalStat(target))) throw error;
    await ensureDependencies(root, appRoot, name);
  }
}

/** Snapshot recipes cannot silently discard edits to workspace-owned package code. */
export async function shippedWorkspacePackageRuntimeDigest(root: string): Promise<string> {
  return (await validatedWorkspacePackageDigests(root)).runtimeSha256;
}

/** Both identities come from the same verified read of the source package. */
export async function shippedWorkspacePackageRuntimeDigests(root: string) {
  const { runtimeSha256, portableRuntimeSha256 } = await validatedWorkspacePackageDigests(root);
  return { runtimeSha256, portableRuntimeSha256 };
}

/** Runtime identity that tolerates only checkout newline conversion in text assets. */
export async function shippedWorkspacePackagePortableRuntimeDigest(root: string): Promise<string> {
  return (await validatedWorkspacePackageDigests(root)).portableRuntimeSha256;
}

async function validatedWorkspacePackageDigests(root: string) {
  await realDirectory(root);
  const markerPath = path.join(root, TEMPLATE_MARKER);
  const stat = await optionalStat(markerPath);
  if (!stat?.isFile() || stat.isSymbolicLink()) {
    throw new Error('This copied MCP package has no template provenance. Export it as a pinned GitHub package to transfer custom code.');
  }
  let marker: { version?: number; assetSha256?: string };
  try { marker = JSON.parse(await fs.readFile(markerPath, 'utf8')); }
  catch { throw new Error('The copied MCP package template provenance is invalid.'); }
  const digests = marker.version === 1 ? await packageDigests(root) : undefined;
  if (!digests || marker.assetSha256 !== digests.assetSha256) {
    throw new Error('This copied MCP package has local changes. Export it as a pinned GitHub package; a workspace snapshot will not discard those edits.');
  }
  return digests;
}

interface TemplateMarker {
  version?: number;
  assetSha256?: string;
  dependencyPolicy?: string;
  appVersion?: string;
  installRoot?: string;
}

async function readJsonFile<T>(file: string): Promise<T | undefined> {
  try {
    const value = JSON.parse(await fs.readFile(file, 'utf8'));
    return value && typeof value === 'object' ? value : undefined;
  } catch {
    return undefined;
  }
}

/** The FLUJO version of an installation, so a copy is never replaced by an older one. */
async function installedAppVersion(appRoot: string): Promise<string | undefined> {
  const manifest = await readJsonFile<{ version?: unknown }>(path.join(appRoot, 'package.json'));
  return typeof manifest?.version === 'string' ? manifest.version : undefined;
}

function versionParts(version: string) {
  const [core, ...pre] = version.split('+')[0].split('-');
  return { core: core.split('.').map(part => Number.parseInt(part, 10) || 0), pre: pre.join('-') };
}

/** Semantic version order; a pre-release comes before its release. */
export function compareAppVersions(first: string, second: string): number {
  const [a, b] = [versionParts(first), versionParts(second)];
  for (let index = 0; index < 3; index += 1) {
    const difference = (a.core[index] ?? 0) - (b.core[index] ?? 0);
    if (difference) return Math.sign(difference);
  }
  if (a.pre === b.pre) return 0;
  if (!a.pre || !b.pre) return a.pre ? -1 : 1;
  const [left, right] = [a.pre.split('.'), b.pre.split('.')];
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    if (left[index] === undefined || right[index] === undefined) return left[index] === undefined ? -1 : 1;
    const [leftNumber, rightNumber] = [/^\d+$/.test(left[index]), /^\d+$/.test(right[index])];
    if (leftNumber && rightNumber && Number(left[index]) !== Number(right[index])) return Math.sign(Number(left[index]) - Number(right[index]));
    if (leftNumber !== rightNumber) return leftNumber ? -1 : 1;
    if (left[index] !== right[index]) return left[index] < right[index] ? -1 : 1;
  }
  return 0;
}

async function templateMarker(stage: string, source: string, name: string, version: string | undefined,
  appVersion: string | undefined, installRoot: string) {
  return JSON.stringify({
    version: 1,
    packageDirectory: name,
    copiedAt: new Date().toISOString(),
    sourcePackageVersion: version,
    sourceManifestSha256: createHash('sha256').update(await fs.readFile(path.join(source, 'package.json'))).digest('hex'),
    assetSha256: (await packageDigests(stage)).assetSha256,
    dependencyPolicy: 'installation-resolution',
    appVersion,
    installRoot,
  });
}

async function stagePackageAssets(source: string, stage: string): Promise<void> {
  await fs.mkdir(stage);
  for (const asset of PACKAGE_ASSETS) {
    const input = path.join(source, asset);
    if (await optionalStat(input)) await copyAsset(input, path.join(stage, asset));
  }
}

const renameWhenFree = (from: string, to: string) => replaceFileWithRetry(from, to, { label: 'shipped-copy-update' });

/** Write a file next to its siblings first, so a reader sees the old or the new one, never a part. */
async function writeWhole(parent: string, name: string, target: string, content: string): Promise<void> {
  const pending = path.join(parent, `.flujo-marker-${name}-${randomUUID()}`);
  try {
    await fs.writeFile(pending, content, { flag: 'wx' });
    await renameWhenFree(pending, target);
  } finally {
    await fs.rm(pending, { force: true });
  }
}

/** What an update of a workspace copy records before it moves any file. Folder names are siblings of the copy. */
interface UpdateJournal {
  previous: string;
  stage: string;
  oldAssets: string[];
  newAssetSha256: string;
}

const updateFolderName = (kind: 'update' | 'previous', name: string) => `.flujo-${kind}-${name}-${randomUUID()}`;

function leftoverOf(name: string): RegExp {
  return new RegExp(`^\\.flujo-(?:update|previous|marker)-${name}-[0-9a-f-]{36}$`);
}

/**
 * A missing file reads as `undefined`. Any other failure throws, so an update
 * is never judged, finished or undone on a file that could not be read.
 */
async function readJsonStrict<T>(file: string): Promise<T | undefined> {
  let text: string;
  try {
    text = await retryTransientFileOperation(() => fs.readFile(file, 'utf8'), { label: 'shipped-copy-update' });
  } catch (error) {
    if (fileErrorCode(error) === 'ENOENT') return undefined;
    throw error;
  }
  const value = JSON.parse(text);
  return value && typeof value === 'object' ? value : undefined;
}

const samePath = (first: string, second: string) => (process.platform === 'win32'
  ? path.resolve(first).toLowerCase() === path.resolve(second).toLowerCase()
  : path.resolve(first) === path.resolve(second));

/**
 * Finish or undo an update that stopped part-way (a crash, or a failed move).
 * An update whose new marker was written is complete; otherwise every moved
 * file goes back. Throws, keeping the journal and the backup, when it cannot
 * tell or cannot finish yet; the next start tries again.
 */
async function settleUpdate(destination: string, name: string, journalPath: string): Promise<void> {
  const parent = path.dirname(destination);
  const journal = await readJsonStrict<UpdateJournal>(journalPath);
  if (!journal) return;
  const own = (folder: unknown): folder is string => typeof folder === 'string' && leftoverOf(name).test(folder);
  if (!own(journal.previous) || !own(journal.stage) || !Array.isArray(journal.oldAssets) || typeof journal.newAssetSha256 !== 'string') {
    throw new Error(`The update record ${journalPath} is not one FLUJO wrote; it and the folders next to it were left as they are.`);
  }
  const marker = await readJsonStrict<TemplateMarker>(path.join(destination, TEMPLATE_MARKER));
  if (marker?.assetSha256 !== journal.newAssetSha256) {
    const previous = path.join(parent, journal.previous);
    for (const asset of PACKAGE_ASSETS) {
      const kept = path.join(previous, asset);
      if (await optionalStat(kept)) {
        await fs.rm(path.join(destination, asset), { recursive: true, force: true });
        await renameWhenFree(kept, path.join(destination, asset));
      } else if (!journal.oldAssets.includes(asset)) {
        await fs.rm(path.join(destination, asset), { recursive: true, force: true });
      }
    }
  }
  await fs.rm(journalPath, { force: true });
}

const handEditedCopies = new Set<string>();

/** Whether this installation may replace a copy made by a newer FLUJO: it made the copy itself, or the one that did is gone. */
async function mayDowngrade(marker: TemplateMarker, appRoot: string): Promise<boolean> {
  if (typeof marker.installRoot !== 'string') return false;
  return samePath(marker.installRoot, appRoot) || !(await optionalStat(marker.installRoot));
}

/**
 * Bring a workspace copy FLUJO made up to date with the installation, so
 * FLUJO updates reach the built-in servers of existing workspaces. A copy whose
 * shipped files were changed by hand is the owner's and stays as it is; files
 * the owner added next to them stay too. Installations of the same version,
 * or an older one that did not make the copy, leave it alone, so installations
 * sharing a data folder never swap it back and forth. Every move is journaled
 * first, so a stopped update is finished or undone at the next start.
 */
async function refreshUnchangedCopy(destination: string, source: string, appRoot: string, name: string, journalPath: string): Promise<void> {
  if (!(await optionalStat(source))) return;
  const marker = await readJsonStrict<TemplateMarker>(path.join(destination, TEMPLATE_MARKER));
  if (marker?.version !== 1 || marker.dependencyPolicy !== 'installation-resolution' || typeof marker.assetSha256 !== 'string') return;
  const appVersion = await installedAppVersion(appRoot);
  if (!appVersion) return;
  if (marker.appVersion) {
    const order = compareAppVersions(appVersion, marker.appVersion);
    if (order === 0 || (order < 0 && !(await mayDowngrade(marker, appRoot)))) return;
  }
  const editedKey = `${destination}\0${appVersion}`;
  if (handEditedCopies.has(editedKey)) return;
  const parent = path.dirname(destination);
  const [copied, installed] = await Promise.all([packageDigests(destination, true), packageDigests(source, true)]);
  if (copied.assetSha256 !== marker.assetSha256) {
    handEditedCopies.add(editedKey);
    log.warn(`The built-in ${name} server in ${destination} was changed by hand, so it keeps its own code and does not get this FLUJO update. Remove that folder to get the current version (this discards the changes).`);
    return;
  }
  if (copied.assetSha256 === installed.assetSha256) {
    await writeWhole(parent, name, path.join(destination, TEMPLATE_MARKER), JSON.stringify({ ...marker, appVersion, installRoot: appRoot }));
    return;
  }
  const manifest = await validatePackage(source, name, 'installation');
  const journal: UpdateJournal = {
    previous: updateFolderName('previous', name),
    stage: updateFolderName('update', name),
    oldAssets: [],
    newAssetSha256: '',
  };
  const [previous, stage] = [path.join(parent, journal.previous), path.join(parent, journal.stage)];
  try {
    await stagePackageAssets(source, stage);
    const nextMarker = await templateMarker(stage, source, name, manifest.version, appVersion, appRoot);
    journal.newAssetSha256 = JSON.parse(nextMarker).assetSha256;
    for (const asset of PACKAGE_ASSETS) if (await optionalStat(path.join(destination, asset))) journal.oldAssets.push(asset);
    await fs.mkdir(previous);
    await writeWhole(parent, name, journalPath, JSON.stringify(journal));
    try {
      for (const asset of PACKAGE_ASSETS) {
        if (journal.oldAssets.includes(asset)) await renameWhenFree(path.join(destination, asset), path.join(previous, asset));
        const fresh = path.join(stage, asset);
        if (await optionalStat(fresh)) await renameWhenFree(fresh, path.join(destination, asset));
      }
      await writeWhole(parent, name, path.join(destination, TEMPLATE_MARKER), nextMarker);
    } catch (error) {
      await settleUpdate(destination, name, journalPath);
      throw error;
    }
    await fs.rm(journalPath, { force: true });
    log.info(`Updated the built-in ${name} server in ${destination} to FLUJO ${appVersion}.`);
  } finally {
    if (!(await optionalStat(journalPath))) {
      await fs.rm(stage, { recursive: true, force: true });
      await fs.rm(previous, { recursive: true, force: true });
    }
  }
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return fileErrorCode(error) === 'EPERM';
  }
}

/** The holder refreshes its lock this often, so a lock left by a crash goes stale even when its process number lives on. */
const UPDATE_LOCK_REFRESH_MS = 5_000;
const UPDATE_LOCK_STALE_MS = 30_000;
const UPDATE_LOCK_WAIT_MS = 2 * 60_000;

interface LockOwner { pid?: number; at?: number; id?: string }

const lockOwnerFile = (lock: string) => path.join(lock, 'owner.json');

/** Replace the owner file whole, so a waiter never reads half of it and mistakes a held lock for a stale one. */
async function writeLockOwner(lock: string, id: string): Promise<void> {
  const pending = path.join(lock, `.owner-${randomUUID()}.json`);
  try {
    await fs.writeFile(pending, JSON.stringify({ pid: process.pid, at: Date.now(), id } satisfies LockOwner), { flag: 'wx' });
    await fs.rename(pending, lockOwnerFile(lock));
  } finally {
    await fs.rm(pending, { force: true });
  }
}

/** The lock's owner, or undefined when it has none yet or its file cannot be read even after retrying. */
async function readLockOwner(lock: string): Promise<LockOwner | undefined> {
  return readJsonStrict<LockOwner>(lockOwnerFile(lock)).catch(() => undefined);
}

/** Only a readable owner naming another holder means the lock was taken over. */
const takenOver = async (lock: string, id: string) => {
  const owner = await readLockOwner(lock);
  return owner?.id !== undefined && owner.id !== id;
};

/**
 * One attempt at the cross-process lock; a stale lock is moved aside first, so only one process can
 * take it over. Returns this holder's id, or undefined while someone else holds it.
 */
async function tryUpdateLock(lock: string): Promise<string | undefined> {
  try {
    await fs.mkdir(lock);
  } catch (error) {
    const code = fileErrorCode(error);
    if (code === 'EPERM' || code === 'EACCES') {
      // Windows refuses the name for a moment while another process still deletes the old lock;
      // with no lock there at all, the folder is simply not writable and waiting would not help.
      const lockStillThere = await fs.lstat(lock).then(() => true, statError => fileErrorCode(statError) !== 'ENOENT');
      if (lockStillThere) return undefined;
      throw error;
    }
    if (code !== 'EEXIST') throw error;
    const owner = await readLockOwner(lock);
    const since = owner?.at ?? (await optionalStat(lockOwnerFile(lock)))?.mtimeMs ?? (await optionalStat(lock))?.mtimeMs ?? 0;
    const held = Date.now() - since < UPDATE_LOCK_STALE_MS && (owner?.pid === undefined || processIsAlive(owner.pid));
    if (held) return undefined;
    const stale = `${lock}-stale-${randomUUID()}`;
    try { await fs.rename(lock, stale); } catch { return undefined; }
    await fs.rm(stale, { recursive: true, force: true });
    return undefined;
  }
  const id = randomUUID();
  await writeLockOwner(lock, id);
  return id;
}

/**
 * Keep a held lock fresh until `stop()` resolves; then nothing writes to it any more. Once another
 * process has taken the lock over, this holder stops touching it.
 */
function refreshUpdateLock(lock: string, id: string): { stop(): Promise<void> } {
  let writing: Promise<unknown> = Promise.resolve();
  const timer = setInterval(() => {
    writing = writing.then(async () => {
      if (await takenOver(lock, id)) clearInterval(timer);
      else await writeLockOwner(lock, id);
    }).catch(() => undefined);
  }, UPDATE_LOCK_REFRESH_MS);
  timer.unref?.();
  return {
    async stop() {
      clearInterval(timer);
      await writing;
    },
  };
}

/** Remove the lock only while it is still this holder's, never one another process took over. */
async function releaseUpdateLock(lock: string, id: string): Promise<void> {
  if (await takenOver(lock, id)) return;
  await fs.rm(lock, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

/** Wait, within a time limit, while another process updates the copy. */
async function takeUpdateLock(lock: string): Promise<string | undefined> {
  const deadline = Date.now() + UPDATE_LOCK_WAIT_MS;
  for (;;) {
    const id = await tryUpdateLock(lock);
    if (id) return id;
    if (Date.now() > deadline) return undefined;
    await new Promise(resolve => { setTimeout(resolve, 200); });
  }
}

const copyQueues = new Map<string, Promise<void>>();

/**
 * Settle a stopped update and bring an unedited copy up to date. Calls for the
 * same copy wait for each other, and for another process updating it. Never
 * fails the caller: the copy keeps working as it is, and the next start tries
 * again.
 */
function maintainCopy(destination: string, source: string, appRoot: string, name: string): Promise<void> {
  const key = process.platform === 'win32' ? destination.toLowerCase() : destination;
  const run = (copyQueues.get(key) ?? Promise.resolve()).then(async () => {
    const parent = path.dirname(destination);
    const lock = path.join(parent, `.flujo-lock-${name}`);
    const lockId = await takeUpdateLock(lock);
    if (!lockId) {
      log.warn(`Another FLUJO has been updating the built-in ${name} server in ${destination} for a while; starting it as it is.`);
      return;
    }
    const refresh = refreshUpdateLock(lock, lockId);
    try {
      const journalPath = path.join(parent, `.flujo-journal-${name}.json`);
      await settleUpdate(destination, name, journalPath);
      for (const entry of await fs.readdir(parent)) {
        if (leftoverOf(name).test(entry)) await fs.rm(path.join(parent, entry), { recursive: true, force: true });
      }
      await refreshUnchangedCopy(destination, source, appRoot, name, journalPath);
    } finally {
      await refresh.stop();
      await releaseUpdateLock(lock, lockId);
    }
  }).catch(error => {
    log.warn(`Could not update the built-in ${name} server in ${destination}; it keeps its current version until the next start`, error);
  });
  copyQueues.set(key, run);
  void run.then(() => { if (copyQueues.get(key) === run) copyQueues.delete(key); });
  return run;
}

/**
 * The installation whose dependencies a copy runs with: the one whose code it holds. A newer
 * FLUJO sharing the data folder may have updated the copy, and an older one leaves it so;
 * running that newer code with the older installation's dependencies could fail to start.
 */
async function dependencyOwner(destination: string, appRoot: string, name: string): Promise<string> {
  const marker = await readJsonFile<TemplateMarker>(path.join(destination, TEMPLATE_MARKER));
  const owner = marker?.installRoot;
  if (typeof owner !== 'string' || samePath(owner, appRoot) || typeof marker?.appVersion !== 'string') return appRoot;
  const [appVersion, ownerVersion] = [await installedAppVersion(appRoot), await installedAppVersion(owner)];
  // The owner must still be the version whose code the copy holds, and newer than this installation.
  if (!appVersion || ownerVersion !== marker.appVersion || compareAppVersions(appVersion, ownerVersion) >= 0) return appRoot;
  try {
    const canonicalOwner = await canonicalRealpath(owner);
    await dependencyLayout(canonicalOwner, name);
    return canonicalOwner;
  } catch (error) {
    log.warn(`The FLUJO at ${owner} updated the built-in ${name} server but its dependencies cannot be used; running it with this installation's own.`, error);
    return appRoot;
  }
}

async function clonePackage(root: string, appRoot: string, name: string): Promise<void> {
  if (!PACKAGE_NAMES.has(name)) throw new Error('Unknown shipped package directory.');
  const destination = path.join(root, name);
  const source = path.join(appRoot, 'mcp-servers', name);
  const existing = await optionalStat(destination);
  if (existing) {
    await realDirectory(destination);
    await maintainCopy(destination, source, appRoot, name);
    await validatePackage(destination, name, 'workspace');
    await ensureDependencies(destination, await dependencyOwner(destination, appRoot, name), name);
    return;
  }

  if (name === 'shared' && !(await optionalStat(source))) return; // npm ships embedded shared.js instead.
  const manifest = await validatePackage(source, name, 'installation');

  const stage = path.join(root, `.flujo-copy-${name}-${randomUUID()}`);
  try {
    await stagePackageAssets(source, stage);
    // ESM resolves dependencies from the copied file, not its process cwd.
    // Dependency code is installation-owned and shared; package code is copied.
    // No npm install or browser download is needed, including external data roots.
    await ensureDependencies(stage, appRoot, name);
    await fs.writeFile(path.join(stage, TEMPLATE_MARKER),
      await templateMarker(stage, source, name, manifest.version, await installedAppVersion(appRoot), appRoot), { flag: 'wx' });
    try {
      await fs.rename(stage, destination);
    } catch (error) {
      // Another process may have completed the same initial copy. It owns its
      // result; never merge, replace, or remove the winning directory.
      if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')
        || !(await optionalStat(destination))) throw error;
      await validatePackage(destination, name, 'workspace');
      await ensureDependencies(destination, await dependencyOwner(destination, appRoot, name), name);
    }
  } finally {
    // Stage is a UUID-named direct child created by this invocation. fs.rm
    // unlinks its dependency junction; it never traverses that link's target.
    await fs.rm(stage, { recursive: true, force: true });
  }
}

/**
 * Seed independent workspace copies without modifying application templates,
 * and bring copies nobody edited up to date with the installation (see
 * `refreshUnchangedCopy`). A packaged install copies its distributed assets;
 * editable TS sources are available only when the application includes them.
 */
export function ensureShippedWorkspacePackages(
  workspaceRoot: string,
  appRoot = shippedMcpAppRoot(),
  packageDirectories: readonly string[] = SHIPPED_MCP_SERVERS.map(item => item.packageDirectory),
): Promise<void> {
  if (packageDirectories.length === 0) return Promise.resolve();
  const key = JSON.stringify([path.resolve(workspaceRoot), path.resolve(appRoot), [...packageDirectories].sort()]);
  const existing = copiesInFlight.get(key);
  if (existing) return existing;
  const pending = (async () => {
    await realDirectory(workspaceRoot);
    const canonicalAppRoot = await canonicalRealpath(appRoot);
    await realDirectory(canonicalAppRoot);
    await realDirectory(path.join(canonicalAppRoot, 'mcp-servers'));
    const root = path.join(workspaceRoot, 'mcp-servers');
    await fs.mkdir(root, { recursive: true });
    await realDirectory(root);
    for (const name of [...new Set([...packageDirectories, 'shared'])]) {
      await clonePackage(root, canonicalAppRoot, name);
    }
    // Build helpers the copied package scripts call (`npm run build` inside a copy).
    for (const name of ['embed-shared.mjs', 'embed-runtime.mjs']) {
      const helper = path.join(canonicalAppRoot, 'mcp-servers', name);
      const target = path.join(root, name);
      if ((await optionalStat(helper)) && !(await optionalStat(target))) {
        try { await copyAsset(helper, target); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
      }
    }
  })().finally(() => copiesInFlight.delete(key));
  copiesInFlight.set(key, pending);
  return pending;
}
