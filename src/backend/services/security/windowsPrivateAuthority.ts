import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { waitingLine } from '../../../utils/waitingLine';

// Native PowerShell startup and fresh ancestor ACL reads can exceed five seconds on busy hosts.
const NATIVE_INSPECTION_TIMEOUT_MS = 30_000;
/** One request to FLUJO asks for dozens of inspections; a helper nobody asked for this long ends. */
const HELPER_IDLE_MS = 30_000;
const MAX_ANSWER_CHARACTERS = 128 * 1024;
/** Each character may arrive as a JSON escape of six. */
const MAX_ANSWER_BYTES = 6 * MAX_ANSWER_CHARACTERS;

// Static program, no profiles/modules or input-selected commands. Each line on
// stdin is one request as JSON; its filenames are only passed to native
// filesystem ACL APIs. The program keeps nothing between two requests: identity,
// owner and ACLs are read again for each one. It ends when stdin closes.
const inspect = String.raw`
$ErrorActionPreference = 'Stop'
# Avoid PowerShell utility-module autoload for JSON on every fresh inspection.
# Bind the system framework assembly by its complete strong name; no user path,
# profile, module, or request-selected assembly participates in resolution.
[void][Reflection.Assembly]::Load('System.Web.Extensions, Version=4.0.0.0, Culture=neutral, PublicKeyToken=31bf3856ad364e35')
$json = [System.Web.Script.Serialization.JavaScriptSerializer]::new()
$json.MaxJsonLength = ${MAX_ANSWER_CHARACTERS}
$json.RecursionLimit = 16
while ($null -ne ($line = [Console]::In.ReadLine())) {
$phase = 'input'
$id = 0
$identity = $null
try {
$request = $json.DeserializeObject($line)
$id = [int]$request.id
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$allowed = @($identity.User.Value, 'S-1-5-18', 'S-1-5-32-544', 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464')
$records = [Collections.Generic.List[string]]::new()
$filenames = @($request.filenames)
if ($filenames.Count -lt 1 -or $filenames.Count -gt 4) { throw 'Bounded authority input refused' }
foreach ($filename in $filenames) {
$target = [IO.FileInfo]::new([string]$filename)
$current = $target
$file = $true
while ($null -ne $current) {
  $phase = 'native-acl'
  $acl = $current.GetAccessControl()
  # Serialize this freshly read native descriptor once. The authorization and
  # evidence record must use the same snapshot, with no cross-request reuse.
  $binary = $acl.GetSecurityDescriptorBinaryForm()
  $raw = [Security.AccessControl.RawSecurityDescriptor]::new($binary, 0)
  $phase = 'owner-dacl'
  if ($null -eq $raw.DiscretionaryAcl -or $allowed -notcontains $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value) { throw 'Unprotected authority' }
  $phase = 'outsider-access'
  foreach ($rule in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
    if ($rule.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow -or ($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly)) { continue }
    if ($allowed -contains $rule.IdentityReference.Value) { continue }
    $mask = [long]$rule.FileSystemRights -band 0xffffffffL
    # A file must grant no outsider access. Ancestors must deny authority
    # replacement: changing DACL/owner, deleting children, or renaming themselves.
    $dangerous = 0x000c0040L
    if ($file -or $null -ne $current.Parent) { $dangerous = $dangerous -bor 0x00010000L }
    if ($file -or ($mask -band ($dangerous -bor 0x10000000L))) { throw 'Foreign authority access' }
  }
  $record = $current.FullName + ':' + [Convert]::ToBase64String($binary)
  $phase = 'evidence-bounds'
  if ($records.Count -ge 128 -or $record.Length -gt 8192) { throw 'Bounded authority evidence refused' }
  $records.Add($record)
  if ($file) { $current = $current.Directory } else { $current = $current.Parent }
  $file = $false
}
}
$phase = 'evidence-bounds'
$answer = $json.Serialize(@{id=$id; schemaVersion=1; records=$records.ToArray()})
} catch {
  $answer = $json.Serialize(@{id=$id; refused=$phase})
} finally {
  if ($null -ne $identity) { $identity.Dispose() }
}
# Output is in the code page of the system. In Japanese or Chinese ones the second byte of a character can be a backslash.
[Console]::Out.WriteLine([regex]::Replace($answer, '[^\x20-\x7e]', { param($unit) '{0}u{1:x4}' -f [char]92, [int]$unit.Value[0] }))
}
`;

const NATIVE_PHASES = ['input', 'native-acl', 'owner-dacl', 'outsider-access', 'evidence-bounds'] as const;
type NativePhase = typeof NATIVE_PHASES[number];
type StopReason = 'spawn' | 'stdin' | 'deadline' | 'abort' | 'bounds';

function traceNativeRefusal(reason: StopReason | 'abort-before-spawn' | 'exit' | 'evidence' | NativePhase) {
  try {
    if (process.env.FLUJO_MCP_WORKLOAD_TRACE !== '1') return;
    console.info('[private-authority-native]', 'refused', reason);
  } catch { /* Diagnostics cannot change authority disposition. */ }
}

export type WindowsAuthorityFailure = 'unavailable' | 'cancelled' | 'deadline' | 'bounds' | 'spawn' | 'stdin' | 'exit' | 'evidence' | 'refused';

/**
 * Says why native inspection failed, without paths or ACL contents. A
 * `transient` failure (the helper could not start, lost its input, died early,
 * or could not read an ACL while a file was being replaced) may pass on a fresh
 * attempt. A policy refusal, cancellation, the deadline or the output bound is
 * never transient. Readers outside this module check the own `transient` field.
 */
export class WindowsAuthorityInspectionError extends Error {
  readonly transient: boolean;
  readonly code?: string;
  constructor(message: string, readonly nativeFailure: WindowsAuthorityFailure, cause?: unknown) {
    super(message);
    this.name = 'WindowsAuthorityInspectionError';
    this.transient = ['spawn', 'stdin', 'exit', 'evidence'].includes(nativeFailure);
    const descriptor = cause && typeof cause === 'object' ? Object.getOwnPropertyDescriptor(cause, 'code') : undefined;
    const code: unknown = descriptor && 'value' in descriptor ? descriptor.value : undefined;
    if (typeof code === 'string' && /^E[A-Z0-9]{1,15}$/.test(code)) this.code = code;
  }
}

const refusedInspection = (failure: WindowsAuthorityFailure, cause?: unknown) =>
  new WindowsAuthorityInspectionError('Windows authority inspection refused', failure, cause);

/** What the helper answered to request `id`: ACL records, or the phase that refused. Undefined for anything else. */
function answerTo(line: string, id: number): { records: string[] } | { refused: NativePhase } | undefined {
  let answer: { id?: unknown; schemaVersion?: unknown; records?: unknown; refused?: unknown } | null;
  try { answer = JSON.parse(line); } catch { return undefined; }
  if (answer?.id !== id) return undefined;
  const refused = NATIVE_PHASES.find(phase => phase === answer.refused);
  if (refused) return { refused };
  const { records } = answer;
  return answer.schemaVersion === 1 && Array.isArray(records) && records.length >= 2 && records.length <= 128
    && records.every((item): item is string => typeof item === 'string' && item.length <= 8192) ? { records } : undefined;
}

/** A native phase that judged the ACL is a refusal; any other is the helper failing. */
function authorityEvidence(answer: ReturnType<typeof answerTo>): string {
  if (answer && 'records' in answer) return createHash('sha256').update(JSON.stringify(answer.records)).digest('hex');
  traceNativeRefusal(answer?.refused ?? 'evidence');
  if (!answer) throw refusedInspection('evidence');
  throw refusedInspection(answer.refused === 'input' || answer.refused === 'native-acl' ? 'exit' : 'refused');
}

const STOP_MESSAGES = {
  spawn: 'Windows authority inspection could not start',
  stdin: 'Windows authority inspection lost its input',
  deadline: 'Windows authority inspection cancelled or exceeded bounds',
  abort: 'Windows authority inspection cancelled or exceeded bounds',
  bounds: 'Windows authority inspection cancelled or exceeded bounds',
} as const;

/**
 * One running inspection program. Starting PowerShell takes a quarter of a second and one request to FLUJO needs about a
 * hundred inspections, so the program answers one request after another. It never serves two at the same time, and one that
 * did not answer properly is ended, so a late answer can never count for another request.
 */
class InspectionHelper {
  private readonly child: ChildProcessWithoutNullStreams;
  private asked = 0;
  private answered = 0;
  private gone = false;
  private idleTimer?: NodeJS.Timeout;
  private onData?: (chunk: Buffer) => void;
  private onStop?: (reason: 'spawn' | 'stdin', cause: unknown) => void;
  private onClose?: () => void;

  constructor(executable: string, systemRoot: string, private readonly ended: (helper: InspectionHelper) => void) {
    const system = path.join(systemRoot, 'System32');
    this.child = spawn(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', inspect], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], cwd: system,
      env: { NODE_ENV: 'production', SystemRoot: systemRoot, WINDIR: systemRoot, PATH: system },
    });
    this.child.on('error', error => this.onStop?.('spawn', error));
    this.child.stdin.on('error', error => this.onStop?.('stdin', error));
    for (const stream of [this.child.stdout, this.child.stderr]) stream.on('data', (chunk: Buffer) => {
      if (this.onData && stream === this.child.stdout) this.onData(chunk);
      else chunk.fill(0);
    });
    this.child.on('close', () => { this.gone = true; clearTimeout(this.idleTimer); this.ended(this); this.onClose?.(); });
    // A waiting helper must not keep FLUJO running; when FLUJO is gone its stdin closes and it ends.
    for (const handle of [this.child, this.child.stdin, this.child.stdout, this.child.stderr]) (handle as { unref?: () => void }).unref?.();
  }

  /** It answered every request so far, also when the answer was a refusal. */
  get ready() { return !this.gone && this.answered === this.asked; }
  /** It answered before and ended since, for example because somebody closed it: a new one can answer. */
  get endedWhileWaiting() { return this.gone && this.answered > 0 && this.answered < this.asked; }

  rest() {
    this.idleTimer = setTimeout(() => this.end(), HELPER_IDLE_MS);
    this.idleTimer.unref?.();
  }

  end() { this.ended(this); this.child.kill(); }

  /** The answer to one request. After a cancellation, the deadline or too long an answer it settles when the helper is gone. */
  inspect(filenames: string[], signal?: AbortSignal): Promise<string> {
    clearTimeout(this.idleTimer);
    const id = this.asked += 1;
    return new Promise((resolve, reject) => {
      let failure: WindowsAuthorityInspectionError | undefined;
      let bytes = 0;
      const output: Buffer[] = [];
      const settle = (act: () => void) => {
        clearTimeout(timer); signal?.removeEventListener('abort', abort);
        this.onData = this.onStop = this.onClose = undefined;
        try { act(); } catch (error) { reject(error); }
        finally { for (const chunk of output) chunk.fill(0); }
      };
      const stop = (reason: StopReason, cause?: unknown) => {
        if (failure) return;
        traceNativeRefusal(reason);
        failure = new WindowsAuthorityInspectionError(STOP_MESSAGES[reason], reason === 'abort' ? 'cancelled' : reason, cause);
        this.end();
      };
      const abort = () => stop('abort');
      const timer = setTimeout(() => stop('deadline'), NATIVE_INSPECTION_TIMEOUT_MS);
      signal?.addEventListener('abort', abort, { once: true });
      this.onStop = stop;
      this.onData = chunk => {
        bytes += chunk.length;
        output.push(chunk);
        if (bytes > MAX_ANSWER_BYTES) { stop('bounds'); return; }
        if (failure || !chunk.includes(10)) return;
        settle(() => {
          const answer = answerTo(Buffer.concat(output).toString('utf8'), id);
          if (answer) this.answered = id;
          resolve(authorityEvidence(answer));
        });
      };
      this.onClose = () => settle(() => {
        if (failure) throw failure;
        traceNativeRefusal('exit');
        throw refusedInspection('exit');
      });
      // The helper reads its input in the code page of the system, so everything beyond ASCII travels as a JSON escape.
      this.child.stdin.write(`${JSON.stringify({ id, filenames }).replace(/[^\x20-\x7e]/g, unit => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`)}\n`);
      if (signal?.aborted) abort();
    });
  }
}

const idleHelpers: InspectionHelper[] = [];
const forget = (helper: InspectionHelper) => {
  const index = idleHelpers.indexOf(helper);
  if (index >= 0) idleHelpers.splice(index, 1);
};

function startHelper(executable: string, systemRoot: string): InspectionHelper {
  try { return new InspectionHelper(executable, systemRoot, forget); }
  catch (error) {
    // Node throws instead of emitting 'error' for some process-creation
    // failures (for example ENOMEM or EPERM while the machine is under load).
    traceNativeRefusal('spawn');
    throw new WindowsAuthorityInspectionError(STOP_MESSAGES.spawn, 'spawn', error);
  }
}

async function inspectWithHelper(executable: string, systemRoot: string, filenames: string[], signal?: AbortSignal): Promise<string> {
  for (;;) {
    const helper = idleHelpers.pop() ?? startHelper(executable, systemRoot);
    try {
      return await helper.inspect(filenames, signal);
    } catch (error) {
      const failure = error instanceof WindowsAuthorityInspectionError ? error.nativeFailure : undefined;
      if (!helper.endedWhileWaiting || signal?.aborted || (failure !== 'exit' && failure !== 'stdin')) throw error;
    } finally {
      if (helper.ready) { idleHelpers.push(helper); helper.rest(); }
      else helper.end();
    }
  }
}

/**
 * DACL evidence supplements stable file identity; 0600 is not a Windows ACL.
 * Every call obtains fresh native ACL evidence; cancellation waits for the helper's exit.
 */
export async function windowsPrivateAuthorityStampAsync(filename: string | readonly string[], signal?: AbortSignal): Promise<string> {
  const unavailable = () => new WindowsAuthorityInspectionError('Windows authority inspection unavailable', 'unavailable');
  if (process.platform !== 'win32' || signal?.aborted) {
    if (process.platform === 'win32' && signal?.aborted) {
      traceNativeRefusal('abort-before-spawn');
      throw new WindowsAuthorityInspectionError('Windows authority inspection unavailable', 'cancelled');
    }
    throw unavailable();
  }
  const filenames = typeof filename === 'string' ? [filename] : filename;
  if (filenames.length < 1 || filenames.length > 4 || filenames.some(item => !path.isAbsolute(item) || item.length > 4096 || item.includes('\0'))) throw unavailable();
  const systemRoot = process.env.SystemRoot;
  if (!systemRoot || !path.isAbsolute(systemRoot)) throw unavailable();
  const executable = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  if (!(await fs.promises.stat(executable)).isFile()) throw unavailable();
  if (signal?.aborted) { traceNativeRefusal('abort-before-spawn'); throw new WindowsAuthorityInspectionError('Windows authority inspection cancelled', 'cancelled'); }
  try {
    return await waitingLine('windows-private-authority')
      .run(() => inspectWithHelper(executable, systemRoot, filenames.map(item => path.resolve(item)), signal), { signal });
  } catch (error) {
    if (error instanceof WindowsAuthorityInspectionError || !signal?.aborted) throw error;
    traceNativeRefusal('abort-before-spawn');
    throw new WindowsAuthorityInspectionError('Windows authority inspection cancelled', 'cancelled');
  }
}
