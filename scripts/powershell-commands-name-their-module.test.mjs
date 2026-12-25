import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const COMMAND = /(?<![\\\w-])(?:Add|Compress|Convert|ConvertFrom|ConvertTo|Copy|Expand|Export|Format|Get|Import|Invoke|Join|Measure|Move|New|Out|Read|Remove|Resolve|Select|Set|Sort|Split|Start|Stop|Test|Unblock|Wait|Write)-[A-Z][A-Za-z]+\b/g;
/** Belong to PowerShell itself, so there is no module to look for. */
const BUILT_IN = new Set(['Add-Member', 'Get-Command', 'Get-Help', 'Get-Module', 'Import-Module', 'New-Module', 'Out-Default', 'Out-Host', 'Out-Null', 'Remove-Module', 'Set-StrictMode']);

const withoutModule = (source) => source.split('\n')
  .filter((line) => !/^\s*(\*|\/\/|\/\*|#)/.test(line))
  .flatMap((line) => line.match(COMMAND) ?? [])
  .filter((command) => !BUILT_IN.has(command));

test('a command without its module is found, one with it and PowerShell\'s own are not', () => {
  assert.deepEqual(withoutModule("'foreach ($p in Get-Process) { $p.Id }'"), ['Get-Process']);
  assert.deepEqual(withoutModule("'Microsoft.PowerShell.Management\\\\Get-Process | Out-Null'\n// Get-Process is slow"), []);
});

test('every PowerShell command FLUJO starts names its module, or Windows Server 2025 searches all modules for over 20 seconds', () => {
  const files = execFileSync('git', ['ls-files', 'src', 'bin', 'desktop', 'mcp-servers', 'scripts'], { cwd: ROOT, encoding: 'utf8', maxBuffer: Infinity })
    .split('\n').filter((file) => /\.(ts|tsx|mjs|cjs|js)$/.test(file) && !/\.test\.|network-guard|mcp-servers\/bash\/src\/tools\.ts/.test(file));
  const found = files.flatMap((file) => {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    return /powershell(\.exe)?['"`]/i.test(source) ? withoutModule(source).map((command) => `${file}: ${command}`) : [];
  });
  assert.deepEqual(found, [], 'Write the module in front, as in Microsoft.PowerShell.Management\\Get-Process. `(Get-Command <name>).Source` says which one it is.');
});
