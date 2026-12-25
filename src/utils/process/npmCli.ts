import fs from 'node:fs/promises';
import path from 'node:path';

/** The npm that came with this Node.js, or the first one on the path. */
export async function npmCli(): Promise<string> {
  const bin = path.dirname(process.execPath);
  const candidates = [path.join(bin, 'node_modules/npm/bin/npm-cli.js'),
    path.resolve(bin, '../lib/node_modules/npm/bin/npm-cli.js'), '/usr/share/nodejs/npm/bin/npm-cli.js',
    ...(process.env.PATH ?? process.env.Path ?? '').split(path.delimiter)
      .map(directory => path.join(directory, 'node_modules/npm/bin/npm-cli.js'))];
  for (const candidate of candidates) {
    if (await fs.stat(candidate).then(stat => stat.isFile(), () => false)) return candidate;
  }
  throw new Error('npm was not found next to Node.js or on the path.');
}
