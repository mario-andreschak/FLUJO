/** @jest-environment node */
import { installPrivateProfileFixture } from '../utils/privateProfileFixture';
let privateFixture: Awaited<ReturnType<typeof installPrivateProfileFixture>>;
beforeEach(async () => { privateFixture = await installPrivateProfileFixture(); });
afterEach(async () => { await privateFixture?.restore(); });


import os from 'node:os';
import path from 'node:path';
import type { NextRequest } from 'next/server';

import { GET, POST } from '@/app/api/setup/ai-cli/route';
import { findInTerminal } from '@/backend/services/fleet/programCheck';
import { AI_CLI_PACKAGES, buildWingetArgs } from '@/app/api/setup/ai-cli/winget';
import { hostedCustomerInstallRefusal } from '@/backend/services/security/hostedCustomer';

jest.mock('@/backend/services/fleet/programCheck', () => ({ ...jest.requireActual<object>('@/backend/services/fleet/programCheck'), findInTerminal: jest.fn(async () => null) }));

describe('AI CLI setup route', () => {
  it.each([
    [path.join(os.homedir(), '.local', 'bin', 'claude'), '~/.local/bin/claude auth login'],
    [path.resolve('/usr/bin/claude'), 'claude auth login'],
  ])('names the command that a terminal finds for Claude Code in %s', async (program, loginCommand) => {
    jest.mocked(findInTerminal).mockImplementation(async command => command === 'claude' ? program : null);
    const response = await GET(new Request('http://localhost:4200/api/setup/ai-cli') as unknown as NextRequest);
    expect(await response.json()).toMatchObject({ claude: { installed: true, loginCommand } });
  });

  it('reports the server platform and installation mode without installing anything', async () => {
    const response = await GET(new Request('http://localhost:4200/api/setup/ai-cli') as unknown as NextRequest);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ platform: process.platform, oneClickInstall: process.platform === 'win32' });
  });
  it('names the other computer where Ollama should be at once, without asking it', async () => {
    const { FLUJO_OLLAMA_URL: before } = process.env;
    const asked = jest.spyOn(global, 'fetch');
    const at = async (address: string) => {
      process.env.FLUJO_OLLAMA_URL = address;
      return (await (await GET(new Request('http://localhost:4200/api/setup/ai-cli') as unknown as NextRequest)).json()).ollamaElsewhere;
    };
    expect(await at('http://192.168.1.20:11434/')).toBe('http://192.168.1.20:11434');
    expect(await at('http://127.0.0.1:11434')).toBeUndefined();
    expect(asked).not.toHaveBeenCalled();
    asked.mockRestore();
    if (before === undefined) delete process.env.FLUJO_OLLAMA_URL;
    else process.env.FLUJO_OLLAMA_URL = before;
  });
  it('builds a non-shell WinGet invocation from an allow-listed package', () => {
    expect(AI_CLI_PACKAGES.codex.id).toBe('OpenAI.Codex');
    expect(buildWingetArgs('claude')).toEqual([
      'install',
      '--id', 'Anthropic.ClaudeCode',
      '-e',
      '--source', 'winget',
      '--accept-source-agreements',
      '--accept-package-agreements',
      '--silent',
    ]);
  });

  it('rejects arbitrary package or command input', async () => {
    const request = new Request('http://localhost:4200/api/setup/ai-cli', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool: 'powershell', command: 'anything' }),
    }) as unknown as NextRequest;

    const response = await POST(request);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'Unknown AI tool' });
  });

  it.each(['claude', 'codex'])('refuses to install %s on a hosted FLUJO (FLUJO_HOSTED_CUSTOMER=1), before WinGet starts', async (tool) => {
    process.env.FLUJO_HOSTED_CUSTOMER = '1';
    try {
      const response = await POST(new Request('http://localhost:4200/api/setup/ai-cli', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tool }),
      }) as unknown as NextRequest);
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({
        code: 'hosted_customer_refused',
        error: `${AI_CLI_PACKAGES[tool as 'claude' | 'codex'].label} cannot be installed on this hosted FLUJO, because it does not run Claude Code or Codex models. Choose a model from an API provider instead.`,
      });
    } finally { delete process.env.FLUJO_HOSTED_CUSTOMER; }
  });

  it('refuses only Claude Code and Codex, and only on a hosted FLUJO', () => {
    expect(hostedCustomerInstallRefusal('claude', 'Claude Code')).toBeUndefined();
    expect(hostedCustomerInstallRefusal('codex', 'Codex CLI')).toBeUndefined();
    process.env.FLUJO_HOSTED_CUSTOMER = '1';
    try {
      expect(hostedCustomerInstallRefusal('ollama', 'Ollama')).toBeUndefined();
      expect(hostedCustomerInstallRefusal('claude', 'Claude Code')).toBeDefined();
    } finally { delete process.env.FLUJO_HOSTED_CUSTOMER; }
  });
});
