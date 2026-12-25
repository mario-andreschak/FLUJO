import fs from 'node:fs';
import path from 'node:path';
import type { TriggerType } from '@/shared/types/plannedExecution';
import { ASKING, REVIEWED } from './appUses';

/**
 * Who may use which app is asked at every use (appUse.test.ts shows how). This test keeps new ways to an app from
 * forgetting the question.
 */
const ROOT = process.cwd();
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');

function sources(directory: string): string[] {
  return fs.readdirSync(path.join(ROOT, directory), { withFileTypes: true }).flatMap(entry => {
    const file = `${directory}/${entry.name}`;
    return entry.isDirectory() ? sources(file) : /\.tsx?$/.test(entry.name) ? [file] : [];
  });
}

/** Files outside the MCP services that look at the running program of an app, and why. */
const LOOKS_AT_THE_PROGRAM: Readonly<Record<string, string>> = {
  'src/app/api/env/places/route.ts': 'only whether the app runs',
  'src/app/api/mcp/cancel/route.ts': 'only whether the app runs, before it is stopped',
  'src/backend/execution/flow/handlers/nativeToolBroker.ts': 'only whether it is still the same program',
  'src/backend/execution/flow/handlers/ToolHandler.ts': 'only whether the app runs by now',
  'src/backend/execution/flow/handlers/toolNamespace.ts': 'only whether it is still the same program',
  'src/backend/services/referenceSearch/readAppParts.ts': 'only whether the app is connected',
};

/** What each trigger may do before it starts an agent. The agent's own uses of apps are asked about like any other. */
const TRIGGERS: Readonly<Record<TriggerType, { asks: RegExp } | { needsNoQuestion: string }>> = {
  'file-watch': { asks: /runForAutomationStarter\(startedBy, \(\) => mayLookAt\(trigger\.path\)\)/ },
  'mcp-poll': { asks: /mcpService\.callTool\(/ },
  'mcp-event': { asks: /mcpService\.openServerEventStream\([\s\S]*mcpService\.pollServerEvent\([\s\S]*mcpService\.subscribeServerEvent\(/ },
  schedule: { needsNoQuestion: 'the clock' },
  webhook: { needsNoQuestion: 'a request that knows the address and its token' },
  'url-watch': { needsNoQuestion: 'a page on the web' },
  'flow-event': { needsNoQuestion: 'another agent of the same workspace' },
};

describe('no way to an app forgets who it is for', () => {
  const service = read('src/backend/services/mcp/index.ts');
  const methods = [...service.matchAll(/^ {2}(?:async )?([a-zA-Z]+)(?:<[^>]*>)?\(\s*serverName\b/gm)].map(([, name]) => name);

  it('knows every method that takes an app', () => {
    const unknown = [...new Set(methods)].filter(name => !(name in ASKING) && !(name in REVIEWED));
    if (unknown.length > 0) {
      throw new Error('These methods of MCPService take an app. Reach the app through `this.acquireServerLease(…)` and answer with its `refusal`, '
        + 'then add the method to ASKING in __tests__/accounts/appUses.ts (or, when it asks the app for nothing, to REVIEWED with the reason): '
        + unknown.join(', '));
    }
    expect(Object.keys({ ...ASKING, ...REVIEWED }).filter(name => !methods.includes(name))).toEqual([]);
  });

  it('has one way to a running app', () => {
    const files = sources('src');
    expect(files.filter(file => /\bacquireLease\(/.test(read(file)))).toEqual(['src/backend/services/mcp/index.ts', 'src/backend/services/mcp/mcpLeasePool.ts']);
    expect(service).toMatch(/return leaseForPerson\([^\n]*, use, \(\) => acquireLease\(/);
    const looking = files.filter(file => !file.startsWith('src/backend/services/mcp/') && /mcpService\.getClient\(|\bsvc\.getClient\(|service\.getClient\(/.test(read(file)));
    expect(looking.sort()).toEqual(Object.keys(LOOKS_AT_THE_PROGRAM).sort());
  });

  it('knows what every trigger looks at', () => {
    const scheduler = read('src/backend/services/scheduler/index.ts');
    for (const [trigger, rule] of Object.entries(TRIGGERS)) if ('asks' in rule) expect([trigger, rule.asks.test(scheduler)]).toEqual([trigger, true]);
    expect(scheduler).toMatch(/const bind = [^\n]*\n\s*this\.bindToWorkspace\([^\n]*runForAutomationStarter\(execution\.startedBy, /);
  });
});
