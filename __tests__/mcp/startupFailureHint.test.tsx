/** @jest-environment ./jest.environment.jsdom.cjs */

import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import AppTrouble from '@/frontend/components/mcp/page/AppTrouble';
import type { AppConfig } from '@/frontend/components/mcp/page/appFacts';
import { findStartupFailureHint, folderTooLong, otherPackagesInTheWay } from '@/utils/mcp/startupFailureHint';

jest.mock('@/frontend/components/mcp/page/AppHelper', () => () => null);

// Real diagnostics, captured from Python 3.13 and Node.js 22 (Windows) and from
// the Linux reproduction in issue #518.
const PYTHON_SCRIPT_MISSING_WINDOWS =
  "C:\\Python313\\python.exe: can't open file 'C:\\\\srv\\\\weather\\\\server.py': [Errno 2] No such file or directory";
const PYTHON_SCRIPT_MISSING_LINUX =
  "/usr/bin/python3: can't open file '/workspace/fastmcp-review-followup/does-not-exist.py': [Errno 2] No such file or directory";
const PYTHON_PACKAGE_MISSING = [
  'Traceback (most recent call last):',
  '  File "C:\\srv\\weather\\server.py", line 1, in <module>',
  '    from fastmcp import FastMCP',
  "ModuleNotFoundError: No module named 'fastmcp'",
].join('\n');
const PYTHON_RUN_MODULE_MISSING = 'C:\\Program Files\\Python313\\python.exe: No module named weather_server';
const NODE_ENTRY_MISSING = [
  'node:internal/modules/cjs/loader:1433',
  '  throw err;',
  '  ^',
  '',
  "Error: Cannot find module 'C:\\srv\\weather\\dist\\index.js'",
  '    at Function._resolveFilename (node:internal/modules/cjs/loader:1430:15) {',
  "  code: 'MODULE_NOT_FOUND',",
  '  requireStack: []',
  '}',
].join('\n');
const NODE_DEPENDENCY_MISSING = [
  "Error: Cannot find module '@modelcontextprotocol/sdk/server/index.js'",
  'Require stack:',
  '- /srv/weather/dist/index.js',
  "  code: 'MODULE_NOT_FOUND',",
].join('\n');
const NODE_ESM_PACKAGE_MISSING =
  "Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'express' imported from /srv/weather/index.mjs";
const NODE_ESM_FILE_MISSING =
  "Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/srv/weather/dist/tools.js' imported from /srv/weather/dist/index.js";

describe('findStartupFailureHint', () => {
  it.each([
    ['a missing Python script on Windows', PYTHON_SCRIPT_MISSING_WINDOWS, 'pythonScriptMissing', 'C:\\srv\\weather\\server.py'],
    ['a missing Python script on Linux', PYTHON_SCRIPT_MISSING_LINUX, 'pythonScriptMissing', '/workspace/fastmcp-review-followup/does-not-exist.py'],
    ['a missing Python package', PYTHON_PACKAGE_MISSING, 'pythonPackageMissing', 'fastmcp'],
    ['a missing module run with python -m', PYTHON_RUN_MODULE_MISSING, 'pythonPackageMissing', 'weather_server'],
    ['a missing Node.js entry file', NODE_ENTRY_MISSING, 'nodeFileMissing', 'C:\\srv\\weather\\dist\\index.js'],
    ['a missing scoped Node.js package', NODE_DEPENDENCY_MISSING, 'nodePackageMissing', '@modelcontextprotocol/sdk'],
    ['a missing Node.js package in an ES module', NODE_ESM_PACKAGE_MISSING, 'nodePackageMissing', 'express'],
    ['a missing program', 'spawn uvx ENOENT', 'programMissing', 'uvx'],
    ['a missing Node.js file in an ES module', NODE_ESM_FILE_MISSING, 'nodeFileMissing', '/srv/weather/dist/tools.js'],
  ])('recognises %s', (_label, output, kind, target) => {
    expect(findStartupFailureHint(output)).toEqual({ kind, target });
  });

  it('never reports a Python failure as a Node.js module error', () => {
    for (const output of [PYTHON_SCRIPT_MISSING_WINDOWS, PYTHON_SCRIPT_MISSING_LINUX, PYTHON_PACKAGE_MISSING, PYTHON_RUN_MODULE_MISSING]) {
      expect(findStartupFailureHint(output)?.kind).toMatch(/^python/);
    }
  });

  it.each([
    ['Error: listen EADDRINUSE: address already in use :::3000', '3000'],
    ['Error: listen EADDRINUSE: address already in use 127.0.0.1:8931', '8931'],
    ["[Errno 98] error while attempting to bind on address ('0.0.0.0', 8000): address already in use", '8000'],
    ["[WinError 10048] error while attempting to bind on address ('127.0.0.1', 8000): only one usage of each socket address", '8000'],
  ])('names the port somebody else uses: %s', (output, target) => {
    expect(findStartupFailureHint(output)).toEqual({ kind: 'portInUse', target });
  });

  it('names the folder that keeps FLUJO from starting the program', () => {
    expect(findStartupFailureHint(folderTooLong('C:\\srv\\a very long name', 258))).toEqual({ kind: 'folderTooLong', target: 'C:\\srv\\a very long name' });
    expect(findStartupFailureHint(otherPackagesInTheWay('C:\\Users\\Ann B\\node_modules'))).toEqual({ kind: 'packagesInTheWay', target: 'C:\\Users\\Ann B\\node_modules' });
  });

  it('returns null for output it does not recognise', () => {
    expect(findStartupFailureHint(undefined)).toBeNull();
    expect(findStartupFailureHint('')).toBeNull();
    expect(findStartupFailureHint('Connection timeout after 30000ms')).toBeNull();
    expect(findStartupFailureHint("TypeError: Cannot read properties of undefined (reading 'tools')")).toBeNull();
  });
});

describe('why an app does not start', () => {
  const app = { name: 'weather', transport: 'stdio', command: 'python', args: ['server.py'], env: {}, disabled: false } as unknown as AppConfig;
  const show = (output: string | undefined, reason = 'Connection closed') =>
    render(<AppTrouble app={app} state={{ kind: 'broken', reason, output }} onRestart={jest.fn()} onSave={jest.fn()} />);

  it('says that nobody answers at the address of an app on the web', () => {
    render(<AppTrouble
      app={{ ...app, transport: 'streamable', serverUrl: 'https://web.example/mcp' } as unknown as AppConfig}
      state={{ kind: 'broken', reason: 'Version negotiation probe failed: fetch failed: ECONNREFUSED' }}
      onRestart={jest.fn()}
      onSave={jest.fn()}
    />);
    expect(screen.getByText('Nothing answers at https://web.example/mcp. Check the address, or try again when the app is running there.')).toBeInTheDocument();
  });

  it('names the missing Python file and where to correct it', () => {
    show(PYTHON_SCRIPT_MISSING_LINUX);
    expect(screen.getByText('Python cannot find the file /workspace/fastmcp-review-followup/does-not-exist.py. Check the arguments and the folder under “Technical details”.')).toBeInTheDocument();
  });

  it('tells a missing Python package from a wrong path', () => {
    show(PYTHON_PACKAGE_MISSING);
    expect(screen.getByText('Python is missing the package fastmcp. Install it on the computer of FLUJO, for example with pip or uv.')).toBeInTheDocument();
  });

  it('finds the cause also when only the reason holds it, and keeps the words of the program at hand', () => {
    show(undefined, NODE_DEPENDENCY_MISSING);
    expect(screen.getByText('The package @modelcontextprotocol/sdk is missing. Install the app again.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'What the program wrote' })).toBeInTheDocument();
  });

  const web = { ...app, transport: 'streamable', serverUrl: 'https://web.example/mcp' } as unknown as AppConfig;
  it.each([
    [app, { reason: 'Connection timeout after 30000ms' }, 'The app did not answer in time. Start it again.'],
    [app, { reason: 'MCP error -32000: Connection closed' }, /^The program ended right after it started\./],
    [app, { reason: 'Not connected', errorCode: 'stopped' }, 'The app has stopped. Start it again.'],
    [app, { reason: 'Readiness', errorCode: 'sign_in_check' }, /^The app runs, but FLUJO could not find out whether it is signed in\./],
    [app, { output: 'KeyError: x', reason: 'KeyError: x' }, 'The app stopped with an error. Its details show what it wrote.'],
    [app, {}, 'The app gave no reason.'],
    [web, { reason: 'Error POSTing to endpoint (HTTP 503): try later' }, 'https://web.example/mcp answers, but something is wrong there. Try again later.'],
    [{ ...web, headers: { Authorization: 'Bearer old' } } as AppConfig, { reason: 'Error POSTing to endpoint: bad request: Authorization header is badly formatted' }, 'https://web.example/mcp does not accept the key. Check the key.'],
    [web, { reason: 'Version negotiation failed: the server requires authorization (HTTP 401)' }, 'https://web.example/mcp lets nobody in without a key. Add it under “Sent along with every request”.'],
    [web, { reason: 'Error POSTing to endpoint: <!DOCTYPE html>' }, 'https://web.example/mcp answers, but not like an app. Check the address.'],
  ])('says in a sentence what happened and never in the words of a program: %#', (config, state, text) => {
    render(<AppTrouble app={config} state={{ kind: 'broken', ...state }} onRestart={jest.fn()} onSave={jest.fn()} />);
    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it('says who can start an app, and offers nothing to a person who may not', () => {
    render(<AppTrouble app={app} state={{ kind: 'broken', reason: 'raw', errorCode: 'HOST_ACCESS_REQUIRED' }} onRestart={jest.fn()} onSave={jest.fn()} />);
    expect(screen.getByText('Only someone who may use the computer FLUJO runs on can do this. An admin can allow it.')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('shows what a program wrote once, and nothing for one that only stopped', () => {
    const { unmount } = show('KeyError: x', 'KeyError: x');
    fireEvent.click(screen.getByRole('button', { name: 'What the program wrote' }));
    expect(screen.getAllByText('KeyError: x')).toHaveLength(1);
    unmount();
    render(<AppTrouble app={app} state={{ kind: 'broken', reason: 'Not connected', errorCode: 'stopped' }} onRestart={jest.fn()} onSave={jest.fn()} />);
    expect(screen.queryByRole('button', { name: 'What the program wrote' })).not.toBeInTheDocument();
  });
});
