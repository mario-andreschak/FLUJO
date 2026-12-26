import fs from 'node:fs';
import path from 'node:path';

/**
 * #1954: Mario asked twice that Fleet models never use Chat Completions ("do not use chatcompletions endpoints.
 * responses or messages"). A Fleet model talks to its machine over the Responses API only, so the code that makes,
 * relays and runs Fleet models never names the Chat Completions endpoint, and that endpoint never runs a model as
 * this machine's agent for a linked machine.
 */
const ROOT = process.cwd();
const CHAT_COMPLETIONS = /chat\\?\/completions/;

/** Code that names Chat Completions for something other than a Fleet model, and why. */
const ALLOWED: Record<string, string> = {
  'src/backend/services/fleet/askThere.ts': 'fleet_ask (#1890) asks an AI there, or an agent of an older FLUJO; it is not a Fleet model.',
  'src/backend/services/fleet/scopes.ts': 'A link with "models" may still call the other machine\'s Chat Completions, as any OpenAI app may.',
};

function filesUnder(dir: string): string[] {
  const absolute = path.join(ROOT, dir);
  if (!fs.existsSync(absolute)) return [];
  return fs.readdirSync(absolute, { withFileTypes: true }).flatMap(entry => {
    const relative = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return filesUnder(relative);
    return /\.(ts|tsx)$/.test(entry.name) ? [relative] : [];
  });
}

const fleetModelCode = [
  ...filesUnder('src/backend/services/model/adapters').filter(file => /\/fleet[^/]*\.ts$/.test(file)),
  ...filesUnder('src/backend/services/fleet'),
  ...filesUnder('src/app/api/fleet'),
];

describe('Fleet models never speak Chat Completions (#1954)', () => {
  it('finds the code it checks', () => {
    expect(fleetModelCode).toEqual(expect.arrayContaining([
      'src/backend/services/model/adapters/fleetAdapter.ts',
      'src/backend/services/model/adapters/fleetResponsesClient.ts',
      'src/app/api/fleet/machines/[machineId]/v1/responses/route.ts',
    ]));
  });

  it.each(fleetModelCode.filter(file => !ALLOWED[file]))('%s does not name the Chat Completions endpoint', file => {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
    if (CHAT_COMPLETIONS.test(text)) {
      throw new Error(`${file} names chat/completions. A Fleet model talks to its machine over /v1/responses only: use the `
        + 'Responses relay (/api/fleet/machines/<id>/v1/responses). If this code is not about Fleet models, add it to ALLOWED in this test with the reason.');
    }
  });

  it('has no relay for Chat Completions', () => {
    expect(fs.existsSync(path.join(ROOT, 'src/app/api/fleet/machines/[machineId]/v1/chat'))).toBe(false);
  });

  it('never runs a linked machine\'s Fleet model from the Chat Completions endpoint', () => {
    for (const file of filesUnder('src/app/v1/chat/completions')) {
      const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
      expect({ file, readsFleetAgent: /metadata\??\.fleetAgent/.test(text), asksFleetCaller: /fleetAgentCaller|runFleetAgent/.test(text) })
        .toEqual({ file, readsFleetAgent: false, asksFleetCaller: false });
    }
  });
});
