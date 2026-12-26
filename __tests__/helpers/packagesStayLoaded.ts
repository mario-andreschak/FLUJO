import path from 'node:path';

const kept = new Set<string>();

/**
 * For a test that starts FLUJO several times: call it before `jest.resetModules()`, and the packages that are loaded by
 * then are not loaded anew. Only what FLUJO itself remembers has to be gone after a restart, and loading the packages
 * takes longer than loading FLUJO.
 */
export function packagesStayLoaded(): void {
  for (const [file, loaded] of Object.entries(require.cache)) {
    if (!loaded?.loaded || kept.has(file) || !file.includes(`${path.sep}node_modules${path.sep}`)) continue;
    kept.add(file);
    const { exports } = loaded;
    jest.doMock(file, () => exports);
  }
}
