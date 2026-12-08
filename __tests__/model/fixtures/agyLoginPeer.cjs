// Stand-in for Google's `agy acp --login` (#1478). It prints what the scenario
// says (a Google link, or text and an exit), then reads one answer line from
// stdin: the expected code signs in (exit 0), anything else fails like a code
// Google rejected. Every line it reads is appended to the record file, so a
// test can check what FLUJO handed over and how often. Nothing here reaches
// Google or the network.
//
// Usage: node agyLoginPeer.cjs <scenario JSON> [record file] -- <agy arguments>
const fs = require('node:fs');

const [scenarioJson, recordFile] = process.argv.slice(2);
const scenario = JSON.parse(scenarioJson);
const say = ({ stream = 'stdout', text }) => (stream === 'stderr' ? process.stderr : process.stdout).write(`${text}\n`);
const finish = (lines, code) => {
  for (const line of lines ?? []) say(line);
  process.exitCode = code;
  process.stdin.destroy();
};

for (const line of scenario.print ?? []) say(line);

if (scenario.exit !== undefined) {
  process.exitCode = scenario.exit;
} else {
  let pending = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => {
    pending += chunk;
    const newline = pending.indexOf('\n');
    if (newline < 0) return;
    const answer = pending.slice(0, newline);
    pending = '';
    if (recordFile) fs.appendFileSync(recordFile, `${JSON.stringify(answer)}\n`);
    if (answer === scenario.code) finish(scenario.signedIn ?? [{ text: 'Signed in.' }], 0);
    else finish(scenario.rejected ?? [{ stream: 'stderr', text: 'Error: invalid_grant' }], 1);
  });
  process.stdin.on('end', () => finish(scenario.stdinClosed ?? [{ stream: 'stderr', text: 'Login aborted.' }], 1));
}
