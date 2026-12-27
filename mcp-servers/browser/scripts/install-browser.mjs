#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const MAX_DIAGNOSTIC_CHARS = 12_000;
/** Patchright waits some minutes for another installer and then gives up. On a slow line the other one needs longer. */
const ANOTHER_INSTALLER_AT_WORK = /An active lockfile is found/;
const TRUTHY = new Set(['1', 'true', 'yes', 'on']);

function browserCli() {
  const require = createRequire(import.meta.url);
  return join(dirname(require.resolve('patchright/package.json')), 'cli.js');
}

/** Patchright names the folders of the browser and marks each one when everything is in it. */
export function isBrowserThere({ spawn = spawnSync, env = process.env } = {}) {
  const { stdout } = spawn(process.execPath, [browserCli(), 'install', 'chromium', '--dry-run'], { env, encoding: 'utf8', windowsHide: true });
  const folders = [...String(stdout).matchAll(/^\s*Install location:\s+(.+?)\s*$/gm)].map(([, folder]) => folder);
  return folders.length > 0 && folders.every((folder) => existsSync(join(folder, 'INSTALLATION_COMPLETE')));
}

export function installBrowserDependencies({ spawn = spawnSync, env = process.env } = {}) {
  const childEnv = { ...env };
  delete childEnv.NODE_TLS_REJECT_UNAUTHORIZED;
  // Inherit the terminal so Patchright can request sudo and stream apt output.
  const child = spawn(process.execPath, [browserCli(), 'install-deps', 'chromium'], {
    env: childEnv,
    stdio: 'inherit',
  });
  if (child.error) throw child.error;
  return Number.isInteger(child.status) ? child.status : 1;
}

export async function verifyBrowser({ loadChromium = async () => (await import('patchright')).chromium } = {}) {
  const chromium = await loadChromium();
  const browser = await chromium.launch({ headless: true, channel: 'chromium', timeout: 30_000 });
  try {
    const page = await browser.newPage();
    await page.setContent('<title>FLUJO browser verification</title>', { timeout: 10_000 });
    if (await page.title() !== 'FLUJO browser verification') {
      throw new Error('Managed Chromium could not render the verification page.');
    }
  } finally {
    await browser.close();
  }
}

export function sanitizeInstallOutput(input, env = process.env) {
  let safe = String(input ?? '');
  safe = safe.replace(/(https?:\/\/)[^/@\s]+@/gi, '$1[REDACTED]@');
  safe = safe.replace(/(authorization\s*:\s*(?:bearer|basic)\s+)\S+/gi, '$1[REDACTED]');
  safe = safe.replace(/(\/\/[^\s:=]+(?::\d+)?\/:_authToken=)[^\s]+/gi, '$1[REDACTED]');
  safe = safe.replace(/([?&](?:access_token|auth|key|password|secret|token)=)[^&\s]+/gi, '$1[REDACTED]');
  safe = safe.replace(/\b([A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|KEY))=([^\s]+)/gi, '$1=[REDACTED]');

  for (const [name, value] of Object.entries(env)) {
    if (!value || String(value).length < 4) continue;
    if (
      /(?:proxy|token|secret|password|key|auth|ca(?:file|certs)?)/i.test(name) ||
      name === 'NODE_EXTRA_CA_CERTS'
    ) {
      safe = safe.split(String(value)).join('[REDACTED]');
    }
  }

  return safe.length > MAX_DIAGNOSTIC_CHARS ? safe.slice(-MAX_DIAGNOSTIC_CHARS) : safe;
}

export function classifyBrowserInstallFailure(output) {
  const text = String(output ?? '').toLowerCase();
  if (/self.signed|unable to verify|certificate|cert_has_expired|unknown issuer|tls|ssl/.test(text)) {
    return {
      category: 'TLS_TRUST',
      remediation: 'Trust the approved corporate CA or set FLUJO_EXTRA_CA_CERTS to a readable PEM certificate file.',
    };
  }
  if (/\b407\b|proxy authentication|required proxy|proxy auth/.test(text)) {
    return {
      category: 'PROXY_AUTH',
      remediation: 'Check HTTPS_PROXY/HTTP_PROXY credentials and NO_PROXY, then retry the Chromium stage.',
    };
  }
  if (/enotfound|eai_again|name or service not known|dns/.test(text)) {
    return {
      category: 'DNS',
      remediation: 'Check DNS and the browser download host allowlist, then retry the Chromium stage.',
    };
  }
  if (/etimedout|esockettimedout|timeout|timed out/.test(text)) {
    return {
      category: 'TIMEOUT',
      remediation: 'Check proxy reachability or increase FLUJO_PLAYWRIGHT_DOWNLOAD_CONNECTION_TIMEOUT.',
    };
  }
  if (/host system is missing dependencies|missing librar|error while loading shared libraries|install-deps/.test(text)) {
    return {
      category: 'OS_DEPENDENCY',
      remediation: 'Install the operating-system browser dependencies reported above, then retry.',
    };
  }
  if (/eacces|eperm|permission denied|enospc|no space left/.test(text)) {
    return {
      category: 'FILESYSTEM',
      remediation: 'Check browser-cache permissions and free disk space, then retry.',
    };
  }
  return {
    category: 'BROWSER_DOWNLOAD',
    remediation: 'Check the sanitized diagnostic above and retry only this stage after correcting the cause.',
  };
}

function writeResultFile(result, env) {
  const resultPath = env.FLUJO_INSTALL_RESULT_FILE;
  if (!resultPath) return;
  try {
    writeFileSync(resultPath, JSON.stringify(result, null, 2), { encoding: 'utf8' });
  } catch (error) {
    process.stderr.write(
      '[FLUJO installer] Could not write the browser-stage result file: ' +
        sanitizeInstallOutput(error?.message, env) +
        '\n',
    );
  }
}

export function runBrowserInstall({
  env = process.env,
  spawn = spawnSync,
  stderr = process.stderr,
} = {}) {
  if (TRUTHY.has(String(env.FLUJO_SKIP_PATCHRIGHT_DOWNLOAD ?? '').toLowerCase())) {
    stderr.write('[FLUJO installer] Managed Chromium download deferred to the explicit patchright-chromium stage.\n');
    const result = { ok: true, stage: 'patchright-chromium', skipped: true, exitCode: 0 };
    writeResultFile(result, env);
    return result;
  }

  let child;
  try {
    const require = createRequire(import.meta.url);
    const packageJson = require.resolve('patchright/package.json');
    const cli = join(dirname(packageJson), 'cli.js');
    const childEnv = { ...env };
    delete childEnv.NODE_TLS_REJECT_UNAUTHORIZED;
    do {
      child = spawn(process.execPath, [cli, 'install', 'chromium', '--no-progress'], {
        cwd: resolve(dirname(packageJson)),
        env: childEnv,
        encoding: 'utf8',
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: false,
      });
    } while (child.status !== 0 && ANOTHER_INSTALLER_AT_WORK.test(child.stderr));
  } catch (error) {
    child = { status: 1, stdout: '', stderr: '', error };
  }

  const combined = sanitizeInstallOutput(
    [child.stdout, child.stderr, child.error?.message].filter(Boolean).join('\n'),
    env,
  );
  if (combined) stderr.write(combined.trimEnd() + '\n');

  const exitCode = Number.isInteger(child.status) ? child.status : 1;
  if (exitCode === 0) {
    const result = { ok: true, stage: 'patchright-chromium', skipped: false, exitCode };
    writeResultFile(result, env);
    return result;
  }

  const failure = classifyBrowserInstallFailure(combined);
  const result = {
    ok: false,
    stage: 'patchright-chromium',
    code: 'BROWSER_UNAVAILABLE',
    retryable: true,
    category: failure.category,
    remediation: failure.remediation,
    exitCode,
  };
  stderr.write(
    '[FLUJO installer] Install managed Chromium failed (' +
      failure.category +
      ', exit ' +
      exitCode +
      '). ' +
      failure.remediation +
      '\n',
  );
  stderr.write(
    '[FLUJO installer] Retry from the FLUJO directory with: node mcp-servers/browser/scripts/install-browser.mjs\n',
  );
  writeResultFile(result, env);
  return result;
}

async function main() {
  try {
    if (process.argv[2] === '--install-deps') {
      process.exitCode = installBrowserDependencies();
    } else if (process.argv[2] === '--is-there') {
      process.exitCode = isBrowserThere() ? 0 : 1;
    } else if (process.argv[2] === '--verify') {
      await verifyBrowser();
      process.stderr.write('[FLUJO installer] Managed Chromium launch and rendering verified.\n');
    } else {
      const result = runBrowserInstall();
      process.exitCode = result.exitCode;
    }
  } catch (error) {
    process.stderr.write(sanitizeInstallOutput(error?.message) + '\n');
    if (process.platform === 'linux') {
      process.stderr.write('[FLUJO installer] Check the system browser dependencies. On Ubuntu/Debian, retry as root (using sudo when needed): node mcp-servers/browser/scripts/install-browser.mjs --install-deps\n');
    }
    process.exitCode = 1;
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await main();
}
