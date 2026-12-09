'use strict';

// Load with `--require` in NODE_OPTIONS of a throwaway FLUJO server only, for
// checks of the Antigravity screens. `node scripts/flujo-drive.mjs launch` loads
// it by default (docs/feature-map/ai-setup.md). Never load it into a FLUJO
// people use.
//
// No agy on this computer runs, and nothing reaches a real Google account:
// - agy for the computer's Google sign-in (the `antigravity/account` profile)
//   is replaced by FLUJO's scripted stand-ins: the ACP peer answers "not signed
//   in", and the sign-in peer prints a well-formed but made-up Google link;
// - agy for a Gemini API key profile is the checked copy named by
//   FLUJO_STANDIN_AGY (an absolute path), with SSH_CONNECTION set, a closed
//   proxy and GOOGLE_GEMINI_BASE_URL set to FLUJO_STANDIN_GEMINI_URL when given.
//   Without FLUJO_STANDIN_AGY the scripted ACP peer answers instead;
// - FLUJO's runtime check (`agy --version`, `agy acp --help`) runs that checked
//   copy, or a stand-in that answers both, never the agy FLUJO found;
// - Google's installer is refused, so the person's own agy is never updated.
// With FLUJO_STANDIN_SPAWN_LOG set, every agy start is noted there (JSON lines).
const childProcess = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');
const { syncBuiltinESMExports } = require('node:module');

const fixtures = path.join(__dirname, '..', '__tests__', 'model', 'fixtures');
const acpPeer = path.join(fixtures, 'agyAcpPeer.cjs');
const loginPeer = path.join(fixtures, 'agyLoginPeer.cjs');
const runtimeModule = path.join(__dirname, '..', 'bin', 'antigravity-runtime.cjs');
const geminiUrl = process.env.FLUJO_STANDIN_GEMINI_URL;
const spawnLog = process.env.FLUJO_STANDIN_SPAWN_LOG;
const checkedAgy = process.env.FLUJO_STANDIN_AGY;
const realSpawn = childProcess.spawn;
const realExecFile = childProcess.execFile;
const realExecFilePromise = realExecFile[promisify.custom];

const AGY = /(^|[\\/])agy(\.exe)?$/i;
if (checkedAgy && !(path.isAbsolute(checkedAgy) && AGY.test(checkedAgy))) {
  throw new Error('FLUJO_STANDIN_AGY must be the absolute path of a checked agy binary named agy or agy.exe.');
}
const OFFLINE = { SSH_CONNECTION: '127.0.0.1 0 127.0.0.1 0', HTTPS_PROXY: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9',
  https_proxy: 'http://127.0.0.1:9', http_proxy: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost',
  AGY_CLI_DISABLE_AUTO_UPDATE: 'true' };

const loginScenario = {
  print: [{ text: 'Open the following link to sign in: https://accounts.google.com/o/oauth2/auth?client_id=flujo-stand-in.apps.googleusercontent.com'
    + '&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&response_type=code&scope=openid&state=flujo-stand-in-state' }],
  code: 'never-entered',
};
const notSignedIn = { authenticate: { error: { code: -32000, message: 'Authentication required' } } };
const cliStandIn = `const runtime = require(${JSON.stringify(runtimeModule)});
const args = process.argv.slice(1);
if (args[0] === '--version') process.stdout.write(runtime.minimumVersion + '\\n');
else if (args[0] === 'acp' && args.includes('--help')) process.stderr.write(runtime.requiredAcpFlags.join('\\n') + '\\n');
else { process.stderr.write('The agy stand-in answers only --version and acp --help.\\n'); process.exitCode = 2; }`;
const refusal = message => [process.execPath, ['-e', `process.stderr.write(${JSON.stringify(`${message}\n`)}); process.exitCode = 1;`]];

function note(entry) {
  if (spawnLog) fs.appendFileSync(spawnLog, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
}

const isAgy = command => typeof command === 'string' && AGY.test(command);
const runsInstaller = args => Array.isArray(args) && args.some(arg => typeof arg === 'string' && /antigravity\.google\/cli\/install/i.test(arg));
const offline = options => ({ ...options, env: { ...(options?.env ?? process.env), ...OFFLINE } });

/** What runs instead of a command FLUJO starts outside a conversation, or undefined to run it unchanged. */
function cliTarget(command, args) {
  if (runsInstaller(args)) {
    note({ kind: 'installer-refused' });
    return refusal('Google\'s agy installer does not run in a throwaway FLUJO.');
  }
  if (!isAgy(command)) return undefined;
  note({ kind: checkedAgy ? 'checked-agy-cli' : 'agy-cli-stand-in', args });
  return checkedAgy ? [checkedAgy, args] : [process.execPath, ['-e', cliStandIn, '--', ...args]];
}

/** execFile's arguments with the command and its argument list replaced by `cliTarget`. */
function retarget(file, rest) {
  const hasArgs = Array.isArray(rest[0]);
  const target = cliTarget(file, hasArgs ? rest[0] : []);
  if (!target) return [file, ...rest];
  const tail = hasArgs ? rest.slice(1) : rest;
  const options = tail[0] && typeof tail[0] === 'object' ? offline(tail[0]) : offline(undefined);
  return [...target, options, ...(tail[0] && typeof tail[0] === 'object' ? tail.slice(1) : tail)];
}

childProcess.execFile = function execFileWithStandIns(file, ...rest) {
  return realExecFile.apply(this, retarget(file, rest));
};
Object.defineProperty(childProcess.execFile, promisify.custom, {
  value: (file, ...rest) => realExecFilePromise(...retarget(file, rest)),
});

childProcess.spawn = function spawnWithStandIns(command, args, options) {
  if (!isAgy(command) || !Array.isArray(args)) return realSpawn.apply(this, arguments);
  if (args[0] !== 'acp') {
    const [file, list] = cliTarget(command, args);
    return realSpawn.call(this, file, list, offline(options));
  }
  const geminiDir = args.includes('--gemini-dir') ? args[args.indexOf('--gemini-dir') + 1] ?? '' : '';
  // Anything that is not a key profile counts as the account: no real agy ever runs on it here.
  const keyProfile = /[\\/]antigravity[\\/]key-[a-f0-9]{24}[\\/]gemini$/i.test(geminiDir);
  if (!keyProfile && args.includes('--login')) {
    note({ kind: 'account-sign-in-stand-in' });
    return realSpawn.call(this, process.execPath, [loginPeer, JSON.stringify(loginScenario), '', '--', ...args], options);
  }
  if (!keyProfile) {
    note({ kind: 'account-acp-stand-in' });
    return realSpawn.call(this, process.execPath, [acpPeer, ...args], {
      ...options, env: { ...options?.env, ACP_PEER_SCENARIO: JSON.stringify(notSignedIn) },
    });
  }
  if (!checkedAgy) {
    note({ kind: 'key-profile-acp-stand-in' });
    return realSpawn.call(this, process.execPath, [acpPeer, ...args], options);
  }
  note({ kind: 'key-profile-checked-agy' });
  const routed = offline(options);
  if (geminiUrl) routed.env.GOOGLE_GEMINI_BASE_URL = geminiUrl;
  return realSpawn.call(this, checkedAgy, args, routed);
};
syncBuiltinESMExports();
