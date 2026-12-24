import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';

function parentsFromProc() {
  const parents = new Map();
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      // "pid (name) state parent ..."; the name may contain spaces and brackets.
      const stat = readFileSync(`/proc/${entry}/stat`, 'utf8');
      parents.set(Number(entry), Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]));
    } catch { /* It ended while the list was read. */ }
  }
  return parents;
}

function parentsFromPs() {
  const { stdout } = spawnSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8', maxBuffer: Infinity });
  return new Map((stdout ?? '').trim().split('\n').map((line) => line.trim().split(/\s+/).map(Number)));
}

/** The process and everything it started that still runs, the process itself first. `parents` maps a process to its parent. */
export function processTree(root, parents = process.platform === 'linux' ? parentsFromProc() : parentsFromPs()) {
  const tree = new Set([root]);
  for (const member of tree) {
    for (const [pid, parent] of parents) if (parent === member) tree.add(pid);
  }
  return [...tree];
}

/** Ends a process and everything it started at once, also what runs in a process group of its own. */
export function endProcessTree(root) {
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(root), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 5_000 });
    return;
  }
  const signal = (pid, name) => { try { process.kill(pid, name); } catch { /* It ended in the meantime. */ } };
  // A halted program starts nothing new, so once a look finds only halted ones, none is missed.
  const halted = new Set();
  for (let found = [root]; found.length > 0; found = processTree(root).filter((pid) => !halted.has(pid))) {
    for (const pid of found) { signal(pid, 'SIGSTOP'); halted.add(pid); }
  }
  for (const pid of halted) signal(pid, 'SIGKILL');
}
