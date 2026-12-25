import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const COMMAND = /(?<![\\\w-])(?:Add|Compress|Convert|ConvertFrom|ConvertTo|Copy|Expand|Export|Format|Get|Import|Invoke|Join|Measure|Move|New|Out|Read|Remove|Resolve|Select|Set|Sort|Split|Start|Stop|Test|Unblock|Wait|Write)-[A-Z][A-Za-z]+\b/;
const OWN_MODULES = /\$env:PSModulePath = "\$PSHOME\\{1,2}Modules"/g;
/** Belong to PowerShell itself, so there is no module to look for. */
const BUILT_IN = /\b(Add-Member|Get-Command|Get-Help|Get-Module|Import-Module|New-Module|Out-Default|Out-Host|Out-Null|Remove-Module|Set-StrictMode)\b/g;

/** Lines with a command that no line of the same script before them prepared for. A script starts at its opening quote or at the line that names the modules. */
function unprepared(source) {
  let prepared = false;
  return source.split('\n').filter((line) => {
    if (/^\s*(\*|\/\/|\/\*|#)/.test(line)) return false;
    if (/String\.raw`|=> `$|= `$|['"`]-(?:Encoded)?Command['"`]/.test(line)) prepared = false;
    if (line.search(OWN_MODULES) >= 0) prepared = true;
    return !prepared && COMMAND.test(line.replace(BUILT_IN, ''));
  });
}

test('a script that uses a command before it names PowerShell\'s own modules is found', () => {
  assert.equal(unprepared("const a = '$x = 1; Get-Process';").length, 1);
  assert.equal(unprepared("const a = '$env:PSModulePath = \"$PSHOME\\\\Modules\"; Get-Process | Out-Null';\n// Get-Process is slow").length, 0);
  assert.equal(unprepared('const a = String.raw`$env:PSModulePath = "$PSHOME\\Modules"\nGet-Process`;\nconst b = String.raw`Get-Process`;').length, 1);
  assert.equal(unprepared("const a = '[Console]::WriteLine(1) | Out-Null';").length, 0);
});

test('every PowerShell script FLUJO starts looks for commands only among PowerShell\'s own modules, or it can take over 20 seconds', () => {
  // The terminal runs the person's own commands, which may need any module. The memory check is compared letter by letter with a recorded one.
  const files = execFileSync('git', ['ls-files', 'src', 'bin', 'desktop', 'mcp-servers', 'scripts'], { cwd: ROOT, encoding: 'utf8', maxBuffer: Infinity })
    .split('\n').filter((file) => /\.(ts|tsx|mjs|cjs|js)$/.test(file) && !/\.test\.|network-guard|mcp-servers\/bash\/src\/tools\.ts/.test(file));
  const found = files.flatMap((file) => {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    return /powershell(\.exe)?['"`]/i.test(source) ? unprepared(source).map((line) => `${file}: ${line.trim().slice(0, 120)}`) : [];
  });
  assert.deepEqual(found, [], 'Start the script with: $env:PSModulePath = "$PSHOME\\Modules"');
});
