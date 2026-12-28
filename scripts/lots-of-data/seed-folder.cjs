'use strict';
// The program flujo-drive starts to fill one data folder: it runs in its own process, so FLUJO's modules see only that
// folder. Prints one JSON object as its last line.
const request = JSON.parse(process.argv[2]);
const moduleName = request.fixture === 'documentation' ? '../documentation-fixture/seed.ts' : './seed.ts';
const { seed } = require('./app-code.cjs').load(moduleName);

seed(request, (line) => process.stderr.write(`seed: ${line}\n`)).then(
  (seeded) => { process.stdout.write(`\n${JSON.stringify(seeded)}\n`, () => process.exit(0)); },
  (error) => { process.stderr.write(`${error.stack}\n`, () => process.exit(1)); },
);
