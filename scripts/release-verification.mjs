const OFFICIAL_ORIGIN = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)mario-andreschak\/flujo(?:\.git)?\/?$/i;

export function assertOfficialReleaseOrigin(run) {
  for (const command of ['git remote get-url --all origin', 'git remote get-url --push --all origin']) {
    const urls = run(command).trim().split(/\r?\n/);
    if (urls.some((url) => !OFFICIAL_ORIGIN.test(url))) {
      throw new Error('Release origin fetch and push URLs must all target the official FLUJO repository.');
    }
  }
}

/** Run against the version commit itself; previous CI status is not sufficient. */
export function assertVerifiedRevision(run, revision) {
  if (run('git rev-parse HEAD') !== revision || run('git status --porcelain') !== '') {
    throw new Error('Release revision changed or the working tree became dirty after verification. Nothing further may be published.');
  }
  assertOfficialReleaseOrigin(run);
}

/**
 * Checks only what is new here: the built packages. Types, lint, script tests and the Jest suites ran on this exact commit
 * in main's check, which signing, publication and tagging require (verify-main in publish-npm.yml).
 */
export function verifyReleaseRevision({ run, show,
  consumerSmoke = ({ show: output }) => output('npm run smoke:mcp-artifacts') }) {
  const revision = run('git rev-parse HEAD');
  if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error('Cannot identify the exact release commit.');
  assertVerifiedRevision(run, revision);
  show('npm run build');
  show('npm run validate:mcp-release');
  consumerSmoke({ run, show, revision });
  assertVerifiedRevision(run, revision);
  return revision;
}
