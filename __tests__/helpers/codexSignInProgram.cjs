/**
 * Stands in for `codex app-server` while somebody signs in to ChatGPT. It says what the real one says (recorded from
 * Codex 0.180.0) and ends a sign-in when the test writes how into the file `FLUJO_TEST_SIGN_IN`.
 */
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');

const told = process.env.FLUJO_TEST_SIGN_IN;
const kind = process.env.FLUJO_TEST_SIGN_IN_KIND;
if (kind === 'does not start') process.exit(1);

fs.appendFileSync(`${told}.log`, `${JSON.stringify({ pid: process.pid, home: process.env.CODEX_HOME, key: process.env.OPENAI_API_KEY })}\n`);
const say = message => process.stdout.write(`${JSON.stringify(message)}\n`);
process.stdin.on('end', () => process.exit(0));

let loginId;
const completed = (success, error = null) => say({ method: 'account/login/completed', params: { loginId, success, error } });

readline.createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method !== 'account/login/start') return say({ id, result: {} });
  if (params.type === 'chatgpt' && kind === 'no browser way') {
    return say({ id, error: { code: -32603, message: 'failed to start login server' } });
  }
  loginId = `login-${process.pid}`;
  if (kind === 'done at once') completed(true);
  say({ id, result: params.type === 'chatgpt'
    ? { type: 'chatgpt', loginId, authUrl: `https://auth.openai.com/oauth/authorize?state=${process.pid}` }
    : { type: 'chatgptDeviceCode', loginId, verificationUrl: 'https://auth.openai.com/codex/device', userCode: 'ABCD-12345' } });
});

const { base, dir } = path.parse(told);
const whatIsTold = () => {
  try { return fs.readFileSync(told, 'utf8'); } catch (error) {
    if (error.code === 'ENOENT') return '';
    throw error;
  }
};
const act = () => {
  const how = whatIsTold();
  if (!how) return;
  fs.writeFileSync(told, '');
  if (how === 'signed in') completed(true);
  else if (how === 'dies') process.exit(1);
  else completed(false, how);
};
fs.watch(dir, (_event, name) => { if (name === base) act(); });
