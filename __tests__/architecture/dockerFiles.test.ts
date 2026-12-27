import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';

const read = (file: string) => readFileSync(path.resolve(file), 'utf8');
const guide = read('docs/start-here/docker.md');
const section = /^## Keep what is in an older container$([\s\S]+?)^If you start FLUJO with/m.exec(guide)![1];
const dockerfile = read('Dockerfile');
const data = /FLUJO_DATA_DIR=(\S+)/.exec(dockerfile)![1];

interface ComposeFile {
  services: { flujo: { ports: string[]; extra_hosts: string[]; volumes: string[]; environment: Record<string, string> } };
  volumes: Record<string, null>;
}
const files: [string, ComposeFile][] = [
  ['docker-compose.yml', parse(read('docker-compose.yml'))],
  ['the file in docs/start-here/docker.md', parse(/```yaml\n(services:[\s\S]+?)```/.exec(guide)![1])],
];

/** Every folder and file the program makes directly in its data folder, as its code names them. */
function madeInTheDataFolder(): string[] {
  const code = readdirSync('src', { recursive: true, encoding: 'utf8' }).filter(file => /\.tsx?$/.test(file)).map(file => read(path.join('src', file)));
  const named = code.flatMap(text => [...text.matchAll(/path\.(?:join|resolve)\((?:path\.resolve\()?getDataDir\(\)\)?, '([^']+)'/g)].map(([, name]) => name));
  return [...new Set(['.env.local', 'accounts', 'keys', 'versions', 'workspaces', ...named])];
}

describe.each(files)('%s', (_name, { services: { flujo }, volumes }) => {
  it('keeps everything the program makes in its data folder in a volume', () => {
    const kept = flujo.volumes.map(volume => volume.split(':')).filter(([name]) => name in volumes).map(([, place]) => place);
    const made = madeInTheDataFolder();
    expect(made).toEqual(expect.arrayContaining(['fleet', 'antigravity']));
    expect(made.filter(name => !kept.some(place => `${data}/${name}`.startsWith(`${place}/`)))).toEqual([]);
  });

  it('gives the computer around it the name FLUJO looks for Ollama under', () => {
    expect(flujo.extra_hosts).toEqual(['host.docker.internal:host-gateway']);
  });

  it('tells FLUJO that only this computer reaches its port, as long as that is so', () => {
    const [port, appPort] = flujo.ports;
    expect(port).toBe(`${flujo.environment.FLUJO_PORT_ON_THIS_COMPUTER}:4200`);
    expect([port, appPort].every(line => line.startsWith('127.0.0.1:'))).toBe(true);
  });
});

it('says how to open the port to others in a way that leaves a file Docker can read', () => {
  for (const text of [read('docker-compose.yml'), guide]) {
    expect(text).toContain('make the setting empty');
    expect(text).not.toMatch(/delete the (?:setting|line)/i);
  }
});

describe('taking along what is in an older container', () => {
  const commands = [...section.matchAll(/^ *```bash\n([\s\S]+?)^ *```/gm)].map(([, block]) => block.trim().split(/\n\s*/));

  it('gets the new docker-compose.yml also for a person who changed the old one', () => {
    expect(commands[0].slice(-2)).toEqual(['git stash', 'git pull --ff-only']);
  });

  it('deletes the packed file only after the new version has started', () => {
    const inOrder = commands.flat();
    const deleted = inOrder.findIndex(line => /\brm /.test(line));
    expect(inOrder[deleted]).toContain('from-old-container.tar');
    expect(deleted).toBeGreaterThan(inOrder.findIndex(line => line.startsWith('docker compose up')));
  });
});

it('gives the files in the image their owner while they are copied, so that none is kept twice', () => {
  const owned = /chown -R node:node (.+)$/m.exec(dockerfile)![1].split(' ');
  const copied = [...dockerfile.matchAll(/^COPY (.*) (\S+)$/gm)].filter(([, options]) => !options.includes('--chown')).map(([, , target]) => path.posix.resolve('/app', target));
  expect(copied.filter(target => owned.some(folder => `${target}/`.startsWith(`${folder}/`)))).toEqual([]);
});

it('leaves no traces of the build and no shelf of downloaded packages in the image', () => {
  expect(dockerfile).toMatch(/npm run build \\\n\s+&& rm -rf .*\.next\/trace/);
  for (const [step] of dockerfile.matchAll(/^RUN (?:npm ci --omit=dev|npx --no-install).*$/gm)) expect(step).toContain('rm -rf');
});
