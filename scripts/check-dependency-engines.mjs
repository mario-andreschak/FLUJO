#!/usr/bin/env node
// Every installed package must run on every Node version FLUJO promises (package.json "engines").
// An update held back for that reason is listed in scripts/dependency-holds.json, and the hold
// must go as soon as FLUJO no longer promises the Node version the update lacks.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import semver from 'semver';
import YAML from 'yaml';

export const HOLDS_FILE = 'scripts/dependency-holds.json';
const SHIPPED_CPUS = ['x64', 'arm64'];

/** Packages built only for processors FLUJO never installs on (for example 32-bit Windows) are skipped. */
export function installsOnShippedCpu(cpu) {
  if (!Array.isArray(cpu) || cpu.length === 0) return true;
  const allowed = cpu.filter((value) => !value.startsWith('!'));
  if (allowed.length === 0) return SHIPPED_CPUS.some((value) => !cpu.includes(`!${value}`));
  return allowed.some((value) => SHIPPED_CPUS.includes(value));
}

function covers(promised, needs) {
  try {
    return semver.subset(promised, needs);
  } catch {
    return false;
  }
}

/** @param {Record<string, { name?: string, version?: string, link?: boolean, cpu?: string[], engines?: unknown }>} lockPackages */
export function engineProblems(promised, lockPackages) {
  const problems = [];
  for (const [location, entry] of Object.entries(lockPackages)) {
    if (!location || entry.link || !installsOnShippedCpu(entry.cpu)) continue;
    const engines = entry.engines;
    const needs = engines && typeof engines === 'object' && !Array.isArray(engines) ? engines.node : undefined;
    if (typeof needs !== 'string' || covers(promised, needs)) continue;
    const name = entry.name ?? location.replace(/^.*node_modules\//, '');
    problems.push(
      `${name}@${entry.version} needs Node ${needs}, but FLUJO promises ${promised} (package.json "engines"). `
      + `Keep the older version: add an ignore rule to .github/dependabot.yml and the hold to ${HOLDS_FILE}. `
      + 'Take the update only after FLUJO stops promising the Node versions it lacks.',
    );
  }
  return problems;
}

/**
 * @param {{ package: string, versions: string, needsNode: string }[]} holds
 * @param {{ updates?: { 'package-ecosystem'?: string, ignore?: { 'dependency-name'?: string, versions?: string[] }[] }[] }} dependabot
 */
export function holdProblems(promised, holds, dependabot) {
  const ignores = (dependabot.updates ?? [])
    .filter((update) => update['package-ecosystem'] === 'npm')
    .flatMap((update) => update.ignore ?? []);
  const problems = [];
  for (const hold of holds) {
    const label = `${hold.package} ${hold.versions}`;
    if (!semver.validRange(hold.needsNode)) {
      problems.push(`${HOLDS_FILE}: ${label} needs a valid "needsNode" range, got "${hold.needsNode}".`);
      continue;
    }
    if (!ignores.some((rule) => rule['dependency-name'] === hold.package && rule.versions?.includes(hold.versions))) {
      problems.push(`${HOLDS_FILE}: ${label} is held, but .github/dependabot.yml has no ignore rule with versions ['${hold.versions}'] for it.`);
    }
    if (covers(promised, hold.needsNode)) {
      problems.push(
        `${label} is no longer blocked: FLUJO now promises only ${promised}, which ${label} supports (${hold.needsNode}). `
        + `Remove the hold from ${HOLDS_FILE} and .github/dependabot.yml, and take the update.`,
      );
    }
  }
  return problems;
}

export function run({ cwd = process.cwd(), log = console.log, error = console.error } = {}) {
  const read = (file) => readFileSync(path.join(cwd, file), 'utf8');
  const promised = JSON.parse(read('package.json')).engines?.node;
  if (typeof promised !== 'string' || !semver.validRange(promised)) {
    error('package.json needs an "engines.node" range.');
    return 1;
  }
  const { packages } = JSON.parse(read('package-lock.json'));
  const { holds } = JSON.parse(read(HOLDS_FILE));
  const problems = [
    ...engineProblems(promised, packages),
    ...holdProblems(promised, holds, YAML.parse(read('.github/dependabot.yml'))),
  ];
  if (problems.length) {
    error(['Dependencies and the Node versions FLUJO promises do not match:', ...problems.map((problem) => `  ${problem}`)].join('\n'));
    return 1;
  }
  log(`All installed packages run on Node ${promised}; ${holds.length} held-back update(s) still needed.`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = run();
}
