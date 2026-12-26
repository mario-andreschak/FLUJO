import { execFile } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import process from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { listPrograms, OWN_MARK, signalProgram } from './process-tree.mjs';

/** Mac and Linux: longer than the bash app takes to end its commands the polite way. */
const POLITE_MS = 5_000;

/** @param {string} surroundings @param {string[]} runs */
const belongs = (surroundings, runs) => runs.some((run) => new RegExp(`(^|[\\0\\s])${OWN_MARK}=[^\\0\\s]*${run}`).test(surroundings));

/** The programs with the mark of one of `runs`. @param {string[]} runs @returns {Promise<Set<number>>} */
async function markedPrograms(runs) {
  if (process.platform === 'linux') {
    const pids = (await readdir('/proc')).filter((entry) => /^\d+$/.test(entry));
    const marked = await Promise.all(pids.map(async (pid) => belongs(await readFile(`/proc/${pid}/environ`, 'utf8').catch(() => ''), runs)));
    return new Set(pids.filter((_, index) => marked[index]).map(Number));
  }
  /** @type {string} */
  const listed = await new Promise((resolve, reject) => {
    execFile('/bin/ps', ['-A', '-E', '-ww', '-o', 'pid=,command='], { maxBuffer: Infinity }, (error, stdout) => { if (error) reject(error); else resolve(stdout); });
  });
  return new Set(listed.split('\n').filter((line) => belongs(line, runs)).map((line) => parseInt(line, 10)));
}

/**
 * Ends what the FLUJOs with the numbers `runs` started and everything started from there, also when the programs in between
 * are gone, and says whether nothing is left. What stands apart on purpose stays: on Windows a program with a window of its
 * own, such as the person's browser, elsewhere one outside `groups`. `keeps` is the FLUJO that ends its own programs.
 * On Windows this goes on when whoever asked for it is gone.
 * @param {string[]} runs @param {{ groups?: Array<number | undefined>, keeps?: number }} [options]
 */
export async function endProgramsOf(runs, { groups = [], keeps } = {}) {
  if (!runs.length) return true;
  if (process.platform === 'win32') {
    const search = createRequire(import.meta.url).resolve('@mario.andreschak/mcp-bash/dist/windowsProgramSearch.js');
    const { endMarkedWindowsPrograms } = await import(pathToFileURL(search).href);
    const { checked, stillRunning } = await endMarkedWindowsPrograms({ marks: runs, since: 0, sparesWindows: true, keeps });
    return checked && stillRunning.size === 0;
  }
  const left = async () => {
    const [programs, marked] = await Promise.all([listPrograms(), markedPrograms(runs)]);
    return programs.filter(({ pid, group }) => marked.has(pid) && groups.includes(group) && pid !== process.pid && pid !== keeps);
  };
  let programs = await left();
  for (const signal of /** @type {const} */ (['SIGTERM', 'SIGKILL'])) {
    for (const { pid } of programs) signalProgram(pid, signal);
    for (const until = Date.now() + POLITE_MS; programs.length && Date.now() < until; programs = await left()) await delay(100);
  }
  return programs.length === 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  delete process.env[OWN_MARK];
  const { runs, ...options } = JSON.parse(process.argv[2]);
  void endProgramsOf(runs, options).then((isEmpty) => { process.exitCode = isEmpty ? 0 : 1; });
}
