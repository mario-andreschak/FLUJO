import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { usersCommand } from '@/shared/usersCommand';

const root = path.join(__dirname, '..', '..');
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');
const { name, bin, scripts } = JSON.parse(read('package.json'));

it('names a command that is there, for each kind of installation', () => {
  const [, service, script] = /^docker compose exec (\S+) node (\S+)$/.exec(usersCommand('container'))!;
  expect(read('docker-compose.yml')).toMatch(new RegExp(`^  ${service}:`, 'm'));
  expect(existsSync(path.join(root, script))).toBe(true);
  expect(read('Dockerfile')).toContain(`COPY --from=builder /app/${script.split('/')[0]} `);

  const [, npmScript] = /^npm run (\S+) --$/.exec(usersCommand('git'))!;
  expect(scripts[npmScript]).toBe(`node ${script}`);

  for (const installMode of ['npm', 'desktop', undefined] as const) {
    const [, program, command] = /^npx (\S+) (\S+)$/.exec(usersCommand(installMode))!;
    expect(program).toBe(name);
    expect(read(Object.values<string>(bin)[0])).toContain(`argv[0] === '${command}'`);
  }
});
