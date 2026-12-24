#!/usr/bin/env node
// Checks that a FLUJO in which nothing happens does nothing: a throwaway FLUJO with a lot of finished work and four open
// windows is left alone, and every file it reads and every request a window makes is counted.
// The rule behind it: docs/corrections/flujo-at-rest-does-nothing.md.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ensureProductionBuild, loadChromium, parseArgs, routeUrl, settle, stateFileFor } from './flujo-drive.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DRIVE = path.join(ROOT, 'scripts', 'flujo-drive.mjs');
const PROBE = path.join(ROOT, 'scripts', 'flow-turn-benchmark-fs-probe.cjs');
const FILES_AT_ONCE = 64;

export const USAGE = `Usage: node scripts/at-rest-acceptance.mjs [options]

  --minutes N      How long FLUJO is watched (default 10).
  --settle N       Minutes it gets to finish starting before that (default 11, because the first look at the notes of
                   all personas comes within ten). What FLUJO does only once with new data may take longer: the watch
                   begins after a minute in which it read nothing, or an hour later.
  --size N         Part of the full amount of saved work: 1 (default) is 10,000 chats, 200 personas with 1,000 records
                   each, 500 finished teams, workflows and goals, and 50 meetings.
  --data FOLDER    Keep the saved work in FOLDER, and use it again the next time.
  --out FILE       Save the whole count as JSON.
  --report-only    Print the count and end with 0, also when FLUJO did not rest.`;

/** What reads the disk. Writes are listed too, but a file that is written had a reason. */
const READS = /^(promises\.(open|readFile|readdir|opendir|stat|lstat|access|realpath)|handle\.(read|readFile|stat)|open|openSync|readFile|readFileSync|readdirSync|stat|statSync|lstat|lstatSync|existsSync|accessSync|readSync|fstatSync|realpath|realpathSync)$/;

/** At these minutes of each hour FLUJO tidies up what became too old. FLUJO is watched between two of them. */
const CLEANUP_MINUTES = [0, 23, 31, 47];
const CLEANUP_TAKES = 2;
const ONCE_TAKES_AT_MOST = 60;

/** Each window keeps a connection on which it hears what changed. Opening it again once is its sign of life. */
const SIGNS_OF_LIFE = /^GET \/(v1\/chat\/stream|api\/fleet\/events)\b/;

/** The windows a person leaves open, and what each shows. */
const WINDOWS = {
  chat: `chat?conversation=${chatId(0)}`,
  personas: 'personas',
  waves: 'waves',
  fleet: 'fleet',
};

function chatId(index) {
  return `rest-chat-${String(index).padStart(6, '0')}`;
}

async function inParallel(jobs) {
  let next = 0;
  await Promise.all(Array.from({ length: FILES_AT_ONCE }, async () => {
    while (next < jobs.length) await jobs[next++]();
  }));
}

/** The saved work of a person who has used FLUJO for years. Everything is finished. */
async function seedFinishedWork(dataDir, size = 1) {
  const amount = (full) => Math.max(1, Math.round(full * size));
  const workspace = path.join(dataDir, 'workspaces', 'default-workspace');
  const db = path.join(workspace, 'db');
  const start = Date.now() - 40 * 86_400_000;
  const jobs = [];
  const folders = new Set();
  const save = (folder, id, value) => {
    folders.add(path.join(db, folder));
    jobs.push(() => writeFile(path.join(db, folder, `${id}.json`), typeof value === 'string' ? value : JSON.stringify(value, null, 2)));
  };

  for (let index = 0; index < amount(10_000); index += 1) {
    const id = chatId(index);
    const at = start + index * 60_000;
    save('conversations', id, {
      conversationId: id, title: `Chat ${index}`, flowId: '', status: 'completed', createdAt: at, updatedAt: at + 30_000, trackingInfo: { executionId: id, startTime: at, nodeExecutionTracker: [] },
      messages: [
        { id: `${id}-1`, role: 'user', content: `Question ${index}`, timestamp: at },
        { id: `${id}-2`, role: 'assistant', content: `Answer ${index}`, timestamp: at + 30_000 },
      ],
    });
  }

  save('role-definitions', 'role_rest', { schemaVersion: 2, id: 'role_rest', name: 'Helper', currentVersionId: 'rolev_rest', createdAt: start, updatedAt: start });
  save('role-versions', 'rolev_rest', {
    schemaVersion: 3, id: 'rolev_rest', roleDefinitionId: 'role_rest', version: 1, name: 'Helper', mission: 'Help.', createdAt: start,
    behaviorSlots: [{ key: 'primary', name: 'Main', flowTemplate: { id: 'flow_rest', name: 'Main', nodes: [], edges: [] } }],
  });
  save('', 'enduring-agent-directory-sharding-v2', {
    recordKind: 'EnduringAgentDirectoryShardingMigration', migrationId: 'enduring-agent-directory-sharding-v2', version: 2, status: 'completed', updatedAt: start, entries: {},
  });
  const records = amount(1_000);
  for (let person = 0; person < amount(200); person += 1) {
    const personaId = `persona_rest_${String(person).padStart(4, '0')}`;
    save('personas', personaId, {
      schemaVersion: 2, id: personaId, name: `Persona ${person}`, roleVersionId: 'rolev_rest', lifecycleState: 'idle', autonomyLevel: 'learn_hints',
      interruptionPolicy: 'queue', provisioningState: 'ready', createdAt: start, updatedAt: start,
    });
    for (let index = 0; index < records; index += 1) {
      const suffix = `${String(person).padStart(4, '0')}_${String(index).padStart(5, '0')}`;
      const at = start + index * 60_000;
      const own = { personaId, createdAt: at, updatedAt: at + 1 };
      const kind = index % 4;
      if (kind === 0) {
        save(`persona-activities/${personaId}`, `activity_${suffix}`, {
          ...own, schemaVersion: 2, id: `activity_${suffix}`, kind: 'assignment', status: 'completed', source: { kind: 'user' }, completedAt: at + 1,
        });
      } else if (kind === 1) {
        save(`persona-work-items/${personaId}`, `work_${suffix}`, {
          ...own, schemaVersion: 1, id: `work_${suffix}`, title: `Work ${index}`, status: 'completed', priority: 'normal', dependencyIds: [], completedAt: at + 1,
        });
      } else if (kind === 2) {
        save(`persona-mailbox/${personaId}`, `mail_${suffix}`, {
          ...own, schemaVersion: 1, id: `mail_${suffix}`, idempotencyKey: index.toString(16).padStart(64, '0'), sequence: index + 1, kind: 'assignment',
          priority: 'normal', status: 'completed', source: { kind: 'user' }, claimedActivityId: `activity_${suffix}`, completedAt: at + 1,
        });
      } else {
        save(`persona-memories/${personaId}`, `memory_${suffix}`, {
          ...own, schemaVersion: 1, id: `memory_${suffix}`, kind: 'semantic', scope: 'persona', status: 'active', content: `Fact ${person} ${index}`,
          confidence: 1, importance: 0.5, sourceRefs: [{ kind: 'user_statement', id: `said_${suffix}` }], trust: 'explicit_user',
        });
      }
    }
  }

  const { FactoryTeam } = await import('flujo-factory/team');
  for (let index = 0; index < amount(500); index += 1) {
    const at = start + index * 60_000;
    const teamId = `team-rest-${String(index).padStart(4, '0')}`;
    const goal = `Goal ${index}`;
    const boards = path.join(workspace, 'ultrateam', teamId);
    jobs.push(async () => {
      await mkdir(boards, { recursive: true });
      const board = new FactoryTeam(path.join(boards, 'board.sqlite'), { cwd: path.join(boards, 'work') });
      try {
        board.create({
          mission: goal, growthMode: 'budget-only',
          agents: [
            { id: 'Ann', role: 'coordinator', purpose: goal },
            { id: 'Cas', role: 'developer', parentId: 'Ann', purpose: goal },
            { id: 'Bob', role: 'verifier', parentId: 'Ann', purpose: goal },
          ],
        });
        await board.supervisor().call('factory_message', { recipient: 'Ann', text: goal });
      } finally {
        board.close();
      }
    });
    save('ultrateams', teamId, {
      teamId, conversationId: chatId(index % 20), goal, status: 'finished', createdAt: at, updatedAt: at + 1, finishedAt: at + 1, result: 'Done.',
      members: [
        { name: 'Ann', role: 'lead', childConversationId: `child-${index}-a`, turns: 3, occupantTurns: 3 },
        { name: 'Cas', role: 'builder', childConversationId: `child-${index}-b`, turns: 2, occupantTurns: 2 },
        { name: 'Bob', role: 'reviewer', childConversationId: `child-${index}-c`, turns: 1, occupantTurns: 1 },
      ],
      fleetSummary: { swarmId: teamId, kind: 'ultrateam', title: goal, status: 'finished', members: [], tasks: { open: 0, working: 0, review: 0, done: 1 }, conversationId: chatId(index % 20) },
    });
    const runId = `rest-run-${String(index).padStart(4, '0')}`;
    save('conversation-workflows', runId, {
      version: 1, runId, conversationId: chatId(index % 20), script: 'return 1', meta: { name: `Workflow ${index}` }, args: null, budgetTotal: null, status: 'completed',
      calls: Array.from({ length: 20 }, (_, position) => ({ position, key: `${position}#1`, kind: 'agent', state: 'completed', value: 'x'.repeat(2_000), startedAt: at, endedAt: at + 1, attempts: 1 })),
      enteredPhases: [], logs: [], helpersStarted: 20, goAheadAt: 1000, usage: { inputTokens: 1, outputTokens: 1 }, ownerId: 'an-earlier-start', executions: 1, result: 1,
      createdAt: at, updatedAt: at + 1, finishedAt: at + 1, deliveredExecution: 1,
    });
    save('chat-goals', chatId(100 + index), {
      id: `goal-${index}`, conversationId: chatId(100 + index), text: goal, state: 'achieved', createdAt: at, updatedAt: at + 1, rounds: 2, quietRounds: 0, failedRounds: 0, achievedAt: at + 1,
    });
  }

  folders.add(path.join(db, 'meeting-logs'));
  for (let index = 0; index < amount(50); index += 1) {
    const id = `meeting-rest-${String(index).padStart(3, '0')}`;
    const at = start + index * 60_000;
    const events = Array.from({ length: 200 }, (_, seq) => JSON.stringify({
      version: 1, meetingId: id, eventId: `${id}-${seq}`, seq, timestamp: at + seq, type: 'participant:message', participantId: 'p1', content: `Word ${seq}`,
    }));
    jobs.push(() => writeFile(path.join(db, 'meeting-logs', `${id}.jsonl`), `${events.join('\n')}\n`));
    save('meetings', id, {
      version: 1, id, title: `Meeting ${index}`, openingPrompt: 'Talk.', status: 'completed', phase: 'completed',
      participants: ['Ann', 'Bob'].map((name, place) => ({
        id: `p${place + 1}`, name, flowId: 'flow_rest', conversationId: `${id}-p${place + 1}`, role: 'participant', status: 'idle', lastDeliveredSeq: 199,
      })),
      policy: { roundMode: 'barrier', entryMode: 'start-each-round', maxRounds: 6, concurrencyLimit: 4, errorStrategy: 'collect-all', moderatorMode: 'none', finishThreshold: 'majority', allSilentBehavior: 'finish' },
      roundNumber: 1, motions: [], lastEventSeq: 199, createdAt: at, updatedAt: at + 1, completedAt: at + 1,
    });
  }

  for (const folder of folders) mkdirSync(folder, { recursive: true });
  await inParallel(jobs);
  return jobs.length;
}

function run(args, env = process.env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: ROOT, env, stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${args.join(' ')} ended with ${code}`))));
  });
}

/** All counts so far, from every program FLUJO started. */
function readCounts(folder) {
  const total = { calls: {}, sites: {} };
  for (const file of readdirSync(folder)) {
    let counted;
    try {
      counted = JSON.parse(readFileSync(path.join(folder, file), 'utf8'));
    } catch {
      continue;
    }
    for (const [name, { count }] of Object.entries(counted.stats)) total.calls[name] = (total.calls[name] ?? 0) + count;
    for (const [site, { count }] of Object.entries(counted.sites)) total.sites[site] = (total.sites[site] ?? 0) + count;
  }
  return total;
}

const grown = (before, after) => Object.fromEntries(Object.entries(after)
  .map(([name, count]) => [name, count - (before[name] ?? 0)])
  .filter(([, count]) => count > 0)
  .sort((left, right) => right[1] - left[1]));

const sum = (counts, wanted = () => true) => Object.entries(counts).reduce((all, [name, count]) => all + (wanted(name) ? count : 0), 0);

const wait = (minutes) => new Promise((resolve) => { setTimeout(resolve, minutes * 60_000); });

/** Without the parts that differ from one request to the next. */
export function requestName(method, url) {
  const { pathname, searchParams } = new URL(url);
  const names = [...searchParams.keys()].filter((name) => name !== 'workspace').sort();
  return `${method} ${pathname}${names.length ? `?${names.join('&')}` : ''}`;
}

/** How many minutes to wait so that `minutes` fit between two cleanups; 0 when they never fit. */
export function minutesUntilNoCleanup(minuteOfHour, minutes) {
  for (let pause = 0; pause < 60; pause += 1) {
    const from = minuteOfHour + pause - CLEANUP_TAKES;
    if (CLEANUP_MINUTES.every((cleanup) => ((cleanup - from) % 60 + 60) % 60 > minutes + CLEANUP_TAKES)) return pause;
  }
  return 0;
}

/** Reads that belong to a sign of life: those of the minutes in which a window gave one. Any other read needs a reason. */
export async function readsOfSignsOfLife(readsSoFar, signsSoFar, waitAMinute, minutes) {
  let explained = 0;
  for (let minute = 0; minute < minutes; minute += 1) {
    const [reads, signs] = [readsSoFar(), signsSoFar()];
    await waitAMinute();
    if (signsSoFar() > signs) explained += readsSoFar() - reads;
  }
  return explained;
}

/** Waits minute by minute until one passes in which nothing was read. Says how many it took, or null when none came. */
export async function untilNothingIsRead(readsSoFar, waitAMinute, atMost = ONCE_TAKES_AT_MOST) {
  let before = readsSoFar();
  for (let minute = 1; minute <= atMost; minute += 1) {
    await waitAMinute();
    const now = readsSoFar();
    if (now === before) return minute;
    before = now;
  }
  return null;
}

/** What the windows asked for, without the one sign of life each may give. */
export function askedAtRest(requestsByWindow) {
  return Object.values(requestsByWindow).reduce((all, asked) => {
    const alive = sum(asked, (name) => SIGNS_OF_LIFE.test(name));
    return all + sum(asked) - Math.min(1, alive);
  }, 0);
}

function readKept(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

async function measure({ minutes = 10, settleMinutes = 11, size = 1, keptData } = {}, log = console.log) {
  const work = mkdtempSync(path.join(os.tmpdir(), 'flujo-at-rest-'));
  const dataDir = keptData ?? path.join(work, 'data');
  const saved = path.join(dataDir, 'saved-work.json');
  const counts = path.join(work, 'counts');
  mkdirSync(counts, { recursive: true });
  let browser;
  try {
    await ensureProductionBuild(log);
    const kept = readKept(saved);
    if (kept) {
      size = kept.size;
      log(`Using the finished work (size ${size}) in ${dataDir}.`);
    } else {
      log(`Saving finished work (size ${size}) in ${dataDir} ...`);
      log(`${await seedFinishedWork(dataDir, size)} files saved.`);
      writeFileSync(saved, JSON.stringify({ size }));
    }
    await run([DRIVE, 'launch', '--mode', 'start', '--data-dir', dataDir], {
      ...process.env,
      // Stands for the key store of a usual computer: without one, Fleet looks for it again with growing pauses.
      FLUJO_FLEET_SEAL_SECRET: 'at-rest-acceptance-check-only-0001',
      FLUJO_BENCH_FS_STATS: path.join(counts, 'files'),
      NODE_OPTIONS: [process.env.NODE_OPTIONS, `--require ${JSON.stringify(PROBE)}`].filter(Boolean).join(' '),
    });
    const { baseUrl } = JSON.parse(readFileSync(stateFileFor(ROOT), 'utf8'));
    browser = await loadChromium();
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const windows = Object.fromEntries(Object.keys(WINDOWS).map((name) => [name, {}]));
    const secondsToOpen = {};
    for (const [name, route] of Object.entries(WINDOWS)) {
      const page = await context.newPage();
      page.on('request', (request) => {
        const asked = requestName(request.method(), request.url());
        windows[name][asked] = (windows[name][asked] ?? 0) + 1;
      });
      const asked = Date.now();
      const opened = await page.goto(routeUrl(baseUrl, route), { timeout: 300_000 }).then(() => settle(page, log)).then(() => true, (error) => {
        log(`! ${name}: ${error.message.split('\n', 1)[0]}`);
        return false;
      });
      secondsToOpen[name] = opened ? Math.round((Date.now() - asked) / 100) / 10 : null;
      log(opened ? `Window "${name}" is open after ${secondsToOpen[name]} s.` : `Window "${name}" did not open; it goes on trying.`);
    }
    log(`Waiting ${settleMinutes} minutes until FLUJO has started everything ...`);
    await wait(settleMinutes);
    const readsSoFar = () => sum(readCounts(counts).calls, (name) => READS.test(name));
    const signsSoFar = () => sum(Object.fromEntries(Object.values(windows).map((asked, index) => [index, sum(asked, (name) => SIGNS_OF_LIFE.test(name))])));
    const quiet = await untilNothingIsRead(readsSoFar, () => wait(1));
    log(quiet ? `Nothing was read in minute ${settleMinutes + quiet}.` : `! FLUJO still reads after ${settleMinutes + ONCE_TAKES_AT_MOST} minutes.`);
    const now = new Date();
    const pause = minutesUntilNoCleanup(now.getMinutes() + now.getSeconds() / 60, minutes);
    if (pause > 0) log(`Waiting ${pause} minutes until the hourly cleanup is over ...`);
    await wait(pause);
    const filesBefore = readCounts(counts);
    const requestsBefore = structuredClone(windows);
    log(`Watching for ${minutes} minutes ...`);
    const explained = await readsOfSignsOfLife(readsSoFar, signsSoFar, () => wait(1), minutes);
    const filesAfter = readCounts(counts);
    const calls = grown(filesBefore.calls, filesAfter.calls);
    const requests = Object.fromEntries(Object.entries(windows).map(([name, asked]) => [name, grown(requestsBefore[name], asked)]));
    return {
      minutes,
      size,
      secondsToOpen,
      fileReads: sum(calls, (name) => READS.test(name)),
      readsOfSignsOfLife: explained,
      fileWrites: sum(calls, (name) => !READS.test(name)),
      requests: askedAtRest(requests),
      calls,
      requestsByWindow: requests,
      callSites: grown(filesBefore.sites, filesAfter.sites),
    };
  } finally {
    await browser?.close();
    await run([DRIVE, 'stop']).catch((error) => log(`! ${error.message}`));
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }
}

async function main(argv) {
  const { options } = parseArgs(['measure', ...argv]);
  if (options.help) {
    console.log(USAGE);
    return 0;
  }
  const result = await measure({
    minutes: Number(options.minutes ?? 10), settleMinutes: Number(options.settle ?? 11), size: Number(options.size ?? 1),
    keptData: options.data && path.resolve(options.data),
  });
  if (options.out) writeFileSync(path.resolve(options.out), JSON.stringify(result, null, 2));
  console.log(`In ${result.minutes} minutes: ${result.fileReads} file reads (${result.readsOfSignsOfLife} of them for signs of life), ${result.fileWrites} file writes, ${result.requests} requests.`);
  for (const [name, asked] of Object.entries(result.requestsByWindow)) {
    console.log(`  ${name} (open after ${result.secondsToOpen[name] ?? 'more than 300'} s): ${JSON.stringify(asked)}`);
  }
  for (const [site, count] of Object.entries(result.callSites).slice(0, 40)) console.log(`  ${count} x ${site}`);
  const rests = result.fileReads === result.readsOfSignsOfLife && result.requests === 0;
  if (!rests && !options['report-only']) console.error('FLUJO did not rest: something above is asked or read again although nothing changed.');
  return rests || options['report-only'] ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
