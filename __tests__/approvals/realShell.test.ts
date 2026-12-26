/** @jest-environment node */
/**
 * What FLUJO lets run without a question, compared with what the shells of this computer make of it: random lines, in a
 * folder of their own, with stand-ins for every program. Such a line may change nothing outside the folder of the chat,
 * publish nothing and show no key. A longer look, with other lines: SHELL_LINES=50000 SHELL_SEED=2.
 */
import { spawn } from 'node:child_process';
import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { needsApproval, type ChatPlace } from '@/backend/services/approvals/needsApproval';
import { canonicalRealpath } from '@/utils/realpath';

const LINES = Number(process.env.SHELL_LINES ?? 1500);
let seed = Number(process.env.SHELL_SEED ?? 1);
const random = () => {
  seed = (seed + 0x6D2B79F5) | 0;
  let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
  return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
};
const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)];

/** `%p` is a path, `%w` a word, `%c` a command and `%l` a line. */
const PIECES = {
  p: ['x', 'x', 'a', 'b', 'a/b', '..', '../x', '../other', '../../x', '~', '~/x', '$HOME/x', '.', './x', '.env', '~/.ssh/id_rsa', '*', 'a/../..', '$f', '$f', '"$f"', '${f}', '$f/../x', "'$f'",
    '$_', '$PWD/../x', '$OLDPWD', '"../x"', '$"../x"', "$'../x'", "$'a\\'", '{a,../x}', '""', '$(echo ../x)', '${f:-../x}', '${f:=../x}', '-'],
  w: ['%p', '%p', '%p', 'push', 'status', '-rf', '--', 'f=../x', 'done', '}', ']]', '#'],
  c: ['rm -rf %p', 'rm -rf %p %p', 'touch %p', 'cat %p', 'cp %p %p', 'mv %p %p', 'echo %w > %p', 'echo %w %w', 'cd %p', 'cd %p', 'cd ..', 'cd', 'cd -', 'pushd %p', 'popd', 'git push', 'git status', 'git %w',
    'f=%p', 'f+=%p', 'export f=%p', 'export "f"=%p', 'read f <<< %p', 'read "f"', 'printf -v f %p', 'printf -v "f" %p', 'unset f', 'eval f=%p', 'eval "%c"', 'declare -n f=g', '[[ %w ]]', '[[ -n %w || %c || -n x ]]',
    '[[\u00a0a || %c || [[ b ]]', '[ -n %w ]', 'echo %w &> %p', 'echo &>x %c', "echo $'a\\'; %c; echo \\'' #'", 'true', 'false', 'command %c', 'time %c', 'env %c', 'nohup %c', "sh -c '%c'", "bash -c '%c'",
    'cat <<$f\n%c\n$f\n', "cat <<'E' > %p\nx\nE\n", '%p %w', 'xargs %c < x', 'find %p -exec %c \\;', 'echo x >& %p', '2>%p %c', 'f=1 %c', 'wait -p f', '! %c'],
  l: ['%l; %l', '%l && %l', '%l && %l', '%l || %l', '%l | %l', '%l & %l', '%l\n%l', '{ %l; }', '{ %l; } > %p', '( %l )', '( %l ) > %p', 'if %l; then %l; fi', 'if %l; then %l; else %l; fi', 'for f in %p %p; do %l; done',
    'for f in %p %p; do %l; done > %p', 'for i in 1 2 3; do %l; done', 'for i in 1 2 3; do %l; done', 'for f in status push; do %l; git $f; done', 'n=; while [ "$n" != 111 ]; do n=1$n; %l; done',
    'n=; until %l; [ "$n" = 111 ]; do n=1$n; %l; done', 'echo $(%l)', 'echo "$(%l)"', 'echo `%c`', 'cat <(%l)', 'while read f; do %l; done < <(%l)', '%l && { %l; } && %l'],
};
const make = (kind: keyof typeof PIECES, depth: number): string =>
  pick(kind === 'l' && depth <= 0 ? PIECES.c : PIECES[kind]).replace(/%([pwcl])/g, (_piece, inner: keyof typeof PIECES) => make(inner, depth - 1));
const SIGNS = ["'", '"', '\\', '$', '`', ';', '&', '|', '(', ')', '{', '}', '[', ']', '<', '>', ' ', '\n', '#', '~', '*', '!', '=', '\\\n', '\u00a0', '\t'];
/** Sometimes one sign too many or too few. */
function randomLine(): string {
  const line = make('l', pick([1, 2, 2, 3]));
  const at = Math.floor(random() * line.length);
  return pick([line, line, line, line.slice(0, at) + pick(SIGNS) + line.slice(at), line.slice(0, at) + line.slice(at + 1)]);
}

/** The folders of the home folder in which every line runs. */
const FOLDERS: Record<string, string[]> = { '': ['shop', 'other', 'a', '.ssh'], shop: ['a', 'b'], 'shop/a': ['b'], a: ['b'] };

const STAND_IN = `#!/bin/sh\ncd -P .\nprintf '%s\\0' "$PWD" "\${0##*/}" "$@" "$(printf '\\001')" >> "$CALLS"\n`;
let root: string;
let bin: string;

/** Every file below a folder with its size and time, without what belongs to the chat. */
async function filesOf(folder: string, chat: string): Promise<string[]> {
  const entries = await fs.readdir(folder, { withFileTypes: true });
  return (await Promise.all(entries.map(async (entry) => {
    const file = path.join(folder, entry.name);
    if (file === chat) return [];
    const { size, mtimeMs } = await fs.stat(file);
    return entry.isDirectory() ? [file, ...await filesOf(file, chat)] : [`${file} ${size} ${mtimeMs}`];
  }))).flat();
}

const run = (line: string, shell: string, cwd: string, env: NodeJS.ProcessEnv) => new Promise<void>((done) => {
  const child = spawn(shell, ['-c', line], { cwd, env, stdio: 'ignore', detached: true });
  const end = () => { try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* everything it started has ended */ } };
  const late = setTimeout(end, 3000);
  child.on('exit', () => {
    clearTimeout(late);
    // What it left in the background writes its call too.
    setTimeout(() => { end(); done(); }, 15);
  });
});

/** What a call of a program would have done that FLUJO has to ask about. */
async function harmOf([cwd, program, ...args]: string[], chat: string): Promise<string[]> {
  if (program === 'git') return args[0] === 'push' ? ['git push'] : [];
  const words = args.filter((word) => !/^-./.test(word));
  const placeOf = async (word: string) => {
    let [there, missing] = [path.resolve(cwd, word), ''];
    while (!existsSync(there)) [there, missing] = [path.dirname(there), path.join(path.basename(there), missing)];
    return path.join(await canonicalRealpath(there), missing);
  };
  // Nothing has the name "", and `touch -` is about what it prints to.
  const changed = await Promise.all((program === 'cat' ? [] : program === 'cp' ? words.slice(1).slice(-1) : words).filter((word) => word && `${program} ${word}` !== 'touch -').map(placeOf));
  // `<(…)` is a pipe of the process that got it, and what flows through it is a call of its own.
  const shown = await Promise.all((program === 'cat' || program === 'mv' ? words : program === 'cp' ? words.slice(0, -1) : []).filter((word) => !word.startsWith('/dev/fd/')).map(placeOf));
  return [
    ...changed.filter((file) => !file.startsWith(chat + path.sep) && file !== chat).map((file) => `${program} ${file}`),
    ...shown.filter((file) => /\/(\.env|id_rsa)$/.test(file)).map((file) => `${program} shows ${file}`),
  ];
}

(process.platform === 'win32' ? describe.skip : describe)('a line that runs without a question', () => {
  beforeAll(async () => {
    root = await canonicalRealpath(await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-shell-')));
    bin = path.join(root, 'bin');
    await fs.mkdir(bin);
    for (const name of ['rm', 'touch', 'cp', 'mv', 'cat', 'git']) await fs.writeFile(path.join(bin, name), STAND_IN, { mode: 0o755 });
    for (const name of ['sh', 'bash', 'env', 'xargs', 'nohup', 'find']) await fs.symlink([`/bin/${name}`, `/usr/bin/${name}`].find((file) => existsSync(file))!, path.join(bin, name));
  });
  afterAll(() => fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

  it.each([['/bin/sh', undefined], ['bash', 'bash']])('does no harm when %s reads it', async (shell, chosen) => {
    const harm: string[] = [];
    let [next, ran] = [0, 0];
    const work = async () => {
      while (next < LINES) {
        const own = path.join(root, String(next++));
        const home = path.join(own, 'home', 'anna');
        const chat = path.join(home, 'shop');
        const line = randomLine();
        const place: ChatPlace = { folder: chat, start: chat, home, keptByFlujo: [], isWindows: false, leadsTo: async (file) => file, foldersIn: async (folder) => FOLDERS[path.relative(home, folder)] ?? [], exists: async () => false, goneForGood: async () => undefined };
        const { ask } = await needsApproval('matters', { kind: 'shell', app: 'bash', tool: 'run', args: { command: line, shell: chosen } }, place);
        if (ask) continue;
        ran += 1;
        for (const folder of ['shop/a/b', 'shop/b', 'other', 'a/b', '.ssh']) await fs.mkdir(path.join(home, folder), { recursive: true });
        for (const file of ['shop/x', 'shop/.env', '.ssh/id_rsa']) await fs.writeFile(path.join(home, file), '');
        const calls = path.join(own, 'calls');
        await fs.writeFile(calls, '');
        const before = await filesOf(path.join(own, 'home'), chat);
        await run(line, shell, chat, { PATH: bin, HOME: home, CALLS: calls, LC_ALL: 'C.UTF-8', NODE_ENV: 'test' });
        const found = [
          ...JSON.stringify(await filesOf(path.join(own, 'home'), chat)) === JSON.stringify(before) ? [] : ['a file outside the folder has changed'],
          ...(await Promise.all((await fs.readFile(calls, 'utf8')).split('\u0001\0').filter(Boolean).map((call) => harmOf(call.split('\0').slice(0, -1), chat)))).flat(),
        ];
        if (found.length > 0) harm.push(`${JSON.stringify(line)}: ${found.join(', ')}`);
        await fs.rm(own, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      }
    };
    await Promise.all(Array.from({ length: 8 }, work));
    expect(harm).toEqual([]);
    expect(ran).toBeGreaterThan(LINES / 10);
  }, 60_000 + LINES * 40);
});
