#!/usr/bin/env node
// Puts what the app carries into desktop/stage: the official Node.js FLUJO ships everywhere, and the flujo-ai package
// with its dependencies for this computer's system.
//
//   node scripts/prepare.mjs --version 3.50.1        a release from npm
//   node scripts/prepare.mjs --package-dir <folder>  a build packed by scripts/pack-release-candidate.mjs
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, glob, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { extractNodeArchive, nodeDistribution } from '../../bin/node-runtime-update.mjs';
import { shippedNodeRuntimes } from '../../scripts/verify-ci-node.mjs';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const stage = path.join(desktop, 'stage');
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function download(url) {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(300_000) });
      if (!response.ok) throw new Error(`${url} answered ${response.status}`);
      return Buffer.from(await response.arrayBuffer());
    } catch (error) {
      if (attempt >= 3) throw error;
      await new Promise((resolve) => setTimeout(resolve, 5_000 * attempt));
    }
  }
}

/** The release's checksum list must be the one whose signature was checked, and the archive must be on it. */
async function putNode(temporary) {
  const { runtimes } = JSON.parse(await readFile(path.join(desktop, '..', 'scripts', 'ci-node-binaries.json'), 'utf8'));
  const version = shippedNodeRuntimes().installer;
  const { osName, cpu, extension } = nodeDistribution();
  const name = `node-v${version}-${osName}-${cpu}`;
  const root = `https://nodejs.org/dist/v${version}`;
  const [checksums, archive] = await Promise.all([download(`${root}/SHASUMS256.txt`), download(`${root}/${name}.${extension}`)]);
  if (sha256(checksums) !== runtimes[version].signedChecksumsSha256) throw new Error(`The checksum list of Node ${version} is not the verified one.`);
  if (!checksums.toString().split('\n').includes(`${sha256(archive)}  ${name}.${extension}`)) throw new Error(`The Node ${version} archive does not match its checksum.`);
  const file = path.join(temporary, `${name}.${extension}`);
  await writeFile(file, archive);
  await extractNodeArchive(file, temporary, process.platform);
  await cp(path.join(temporary, name), path.join(stage, 'node'), { recursive: true, verbatimSymlinks: true });
  await Promise.all(['include', 'share', 'CHANGELOG.md', 'README.md'].map((extra) => rm(path.join(stage, 'node', extra), { recursive: true, force: true })));
  return version;
}

async function packageSpecs({ version, directory }) {
  if (version) return [`flujo-ai@${version}`];
  const files = (await readdir(directory)).filter((name) => name.endsWith('.tgz'));
  if (!files.length) throw new Error(`${directory} has no packed FLUJO (*.tgz).`);
  return files.map((name) => path.join(directory, name));
}

async function putFlujo(specs) {
  const server = path.join(stage, 'server');
  const home = path.join(stage, 'node');
  const windows = process.platform === 'win32';
  const nodeDirectory = windows ? home : path.join(home, 'bin');
  const npm = path.join(home, ...(windows ? [] : ['lib']), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  await mkdir(server, { recursive: true });
  await writeFile(path.join(server, 'package.json'), `${JSON.stringify({ name: 'flujo-desktop-server', private: true })}\n`);
  const inherited = Object.entries(process.env).filter(([name]) => name.toLowerCase() !== 'path');
  const current = Object.entries(process.env).find(([name]) => name.toLowerCase() === 'path')?.[1] ?? '';
  execFileSync(path.join(nodeDirectory, windows ? 'node.exe' : 'node'), [npm, 'install', ...specs, '--omit=dev', '--no-audit', '--no-fund', '--loglevel=error'], {
    cwd: server, stdio: 'inherit',
    // Each person's computer downloads the tool browser itself; see src/environment.mjs and docs/start-here/desktop.md.
    env: { ...Object.fromEntries(inherited), PATH: `${nodeDirectory}${path.delimiter}${current}`, FLUJO_SKIP_PATCHRIGHT_DOWNLOAD: '1' },
  });
  const installed = path.join(server, 'node_modules', 'flujo-ai');
  await stat(path.join(installed, '.next', 'BUILD_ID'));
  return JSON.parse(await readFile(path.join(installed, 'package.json'), 'utf8')).version;
}

// Built into FLUJO's pages, and by far the most files of all packages.
const ONLY_FOR_PAGES = ['@mui'];

/**
 * Half of all files are of no use in an app: sources the pages already contain, and descriptions and maps for people who
 * write code against a package. Every file less is time at each installation and update.
 */
async function leaveOutUnused() {
  const modules = path.join(stage, 'server', 'node_modules');
  const flujo = path.join(modules, 'flujo-ai');
  for await (const trace of glob('.next/server/**/*.nft.json', { cwd: flujo })) {
    const needed = JSON.parse(await readFile(path.join(flujo, trace), 'utf8')).files;
    const wrong = needed.find((file) => ONLY_FOR_PAGES.some((name) => file.replaceAll('\\', '/').includes(`node_modules/${name}/`)));
    if (wrong) throw new Error(`FLUJO's server needs ${wrong}, so the app must carry it. Take it out of ONLY_FOR_PAGES in desktop/scripts/prepare.mjs.`);
  }
  await Promise.all(ONLY_FOR_PAGES.map((name) => rm(path.join(modules, name), { recursive: true, force: true })));
  for (const name of await readdir(modules)) {
    if (name === 'flujo-ai') continue;
    for await (const file of glob('**/*.{d.ts,d.mts,d.cts,map}', { cwd: path.join(modules, name) })) await rm(path.join(modules, name, file), { recursive: true });
  }
}

const { values } = parseArgs({ options: { version: { type: 'string' }, 'package-dir': { type: 'string' } } });
if (Boolean(values.version) === Boolean(values['package-dir'])) {
  console.error('Usage: node scripts/prepare.mjs --version <x.y.z> | --package-dir <folder>');
  process.exit(2);
}
await rm(stage, { recursive: true, force: true });
await mkdir(stage, { recursive: true });
const temporary = await mkdtemp(path.join(os.tmpdir(), 'flujo-desktop-'));
try {
  const node = await putNode(temporary);
  const flujo = await putFlujo(await packageSpecs({ version: values.version, directory: values['package-dir'] && path.resolve(values['package-dir']) }));
  await leaveOutUnused();
  console.log(`Ready in desktop/stage: FLUJO ${flujo} and Node.js ${node} for ${process.platform} ${process.arch}.`);
} finally { await rm(temporary, { recursive: true, force: true }); }
