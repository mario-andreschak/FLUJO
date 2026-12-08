'use strict';

// Load with `--require` in NODE_OPTIONS of a throwaway FLUJO server only, for
// checks of the Antigravity screens (docs/feature-map/ai-setup.md). Never load
// it into a FLUJO people use.
//
// It keeps every check off a real Google account:
// - agy for the computer's Google sign-in (the `antigravity/account` profile)
//   is replaced by FLUJO's scripted stand-ins: the ACP peer answers "not signed
//   in", and the sign-in peer prints a well-formed but made-up Google link;
// - agy for a Gemini API key profile is the agy FLUJO found, with
//   GOOGLE_GEMINI_BASE_URL set to FLUJO_STANDIN_GEMINI_URL when given, so model
//   calls go to a local stand-in model.
// With FLUJO_STANDIN_SPAWN_LOG set, every agy start is noted there (JSON lines).
//
// Start the server with SSH_CONNECTION="127.0.0.1 0 127.0.0.1 0", a closed
// proxy (HTTPS_PROXY/HTTP_PROXY to a closed local port, NO_PROXY=127.0.0.1,localhost)
// and LOCALAPPDATA (Windows) or HOME pointing at a folder that holds a test copy
// of agy, so the person's own agy is neither used nor updated.
const childProcess = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { syncBuiltinESMExports } = require('node:module');

const fixtures = path.join(__dirname, '..', '__tests__', 'model', 'fixtures');
const acpPeer = path.join(fixtures, 'agyAcpPeer.cjs');
const loginPeer = path.join(fixtures, 'agyLoginPeer.cjs');
const geminiUrl = process.env.FLUJO_STANDIN_GEMINI_URL;
const spawnLog = process.env.FLUJO_STANDIN_SPAWN_LOG;
const realSpawn = childProcess.spawn;

const loginScenario = {
  print: [{ text: 'Open the following link to sign in: https://accounts.google.com/o/oauth2/auth?client_id=flujo-stand-in.apps.googleusercontent.com'
    + '&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&response_type=code&scope=openid&state=flujo-stand-in-state' }],
  code: 'never-entered',
};
const notSignedIn = { authenticate: { error: { code: -32000, message: 'Authentication required' } } };

function note(entry) {
  if (spawnLog) fs.appendFileSync(spawnLog, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
}

function isAgyAcp(command, args) {
  return typeof command === 'string' && /(^|[\\/])agy(\.exe)?$/i.test(command) && Array.isArray(args) && args[0] === 'acp';
}

childProcess.spawn = function spawnWithStandIns(command, args, options) {
  if (!isAgyAcp(command, args)) return realSpawn.apply(this, arguments);
  const geminiDir = args.includes('--gemini-dir') ? args[args.indexOf('--gemini-dir') + 1] ?? '' : '';
  // Anything that is not a key profile counts as the account: the real agy never runs on it here.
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
  note({ kind: 'key-profile-agy', command });
  return realSpawn.call(this, command, args, geminiUrl ? { ...options, env: { ...options?.env, GOOGLE_GEMINI_BASE_URL: geminiUrl } } : options);
};
syncBuiltinESMExports();
