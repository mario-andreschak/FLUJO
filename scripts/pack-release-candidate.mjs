#!/usr/bin/env node
// Pack this checkout's finished build (run "npm run build" first) exactly as a
// release does: flujo-ai and its tool server packages plus manifest.json. The
// Windows installer installs such a folder when FLUJO_PACKAGE_DIR names it, so
// the checks install the build under test through the real setup (#1777).
//
// Usage: node scripts/pack-release-candidate.mjs <absolute folder>
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packCandidate, resolveNpmCli } from './packaged-acceptance/targets.mjs';

const directory = process.argv[2];
if (process.argv.length !== 3 || !directory || !path.isAbsolute(directory)) {
  console.error('Usage: node scripts/pack-release-candidate.mjs <absolute folder>');
  process.exit(2);
}
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const candidate = await packCandidate({ root, directory, npmCli: await resolveNpmCli() });
console.log(`Packed FLUJO ${candidate.version} (${candidate.packages.length} packages) into ${directory}`);
