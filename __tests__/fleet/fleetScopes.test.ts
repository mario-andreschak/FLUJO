import { FLEET_SCOPES, type FleetScope } from '@/shared/types/fleet';
import { FleetError } from '@/backend/services/fleet/errors';
import { assertFleetScope, FLEET_SCOPE_RULES, normalizeFleetPath, requiredScope, SCOPE_NAMES } from '@/backend/services/fleet/scopes';

function problemOf(work: () => void): FleetError | null {
  try {
    work();
    return null;
  } catch (error) {
    if (error instanceof FleetError) return error;
    throw error;
  }
}

/** A path and method each rule must decide, built from its own pattern. */
const samples = FLEET_SCOPE_RULES.flatMap(rule => {
  const method = rule.methods === '*' ? 'POST' : rule.methods[0];
  const base = rule.pattern.replace(/\/\*\*$/, '').replace(/\*/g, 'sample');
  const paths = rule.pattern.endsWith('/**') ? [base, `${base}/deeper/still`] : [base];
  return paths.map(path => ({ method, path, scope: rule.scope }));
});

describe('fleet scopes', () => {
  it.each(samples)('$method $path needs "$scope"', ({ method, path, scope }) => {
    expect(requiredScope(method, path)).toBe(scope);
    expect(problemOf(() => assertFleetScope(method, path, [scope]))).toBeNull();
    const others = FLEET_SCOPES.filter(other => other !== scope && other !== 'impersonate') as FleetScope[];
    const refused = problemOf(() => assertFleetScope(method, path, others));
    expect(refused?.problem.code).toBe('SCOPE_DENIED');
    expect(refused?.problem.message).toContain(`"${SCOPE_NAMES[scope]}"`);
  });

  it('lets "impersonate" reach every path but the protocol, pages and assets included', () => {
    for (const path of ['/', '/chat', '/_next/static/chunks/main.js', '/api/storage-new', '/api/model/antigravity/sign-in']) {
      expect(problemOf(() => assertFleetScope('GET', path, ['impersonate']))).toBeNull();
    }
  });

  it('denies a path no rule names, naming "impersonate"', () => {
    expect(requiredScope('GET', '/api/browse')).toBeNull();
    const refused = problemOf(() => assertFleetScope('GET', '/api/browse', FLEET_SCOPES.filter(scope => scope !== 'impersonate')));
    expect(refused?.problem.code).toBe('SCOPE_DENIED');
    expect(refused?.problem.message).toContain('"Open it in a browser"');
  });

  it('never lets a fleet call reach the fleet protocol', () => {
    for (const path of ['/api/fleet/protocol/rpc', '/api/fleet/protocol/pair', '/api/fleet/protocol']) {
      expect(problemOf(() => assertFleetScope('POST', path, [...FLEET_SCOPES]))?.problem.code).toBe('SCOPE_DENIED');
    }
  });

  /** Every path Fleet itself sends through a link (`fleetFetch` / `fleetJson` callers), with the scope fleet.md names. */
  it.each([
    ['POST', '/api/fleet/receive', 'manage'],
    ['POST', '/api/fleet/receive/in-step', 'manage'],
    ['POST', '/api/fleet/logins/codex', 'logins'],
    ['GET', '/api/fleet/offers', 'read'],
    ['POST', '/api/fleet/swarms/acme-fleet/action', 'operate'],
    ['GET', '/api/fleet/local/describe', 'read'],
    ['POST', '/api/ultrateam', 'operate'],
    ['GET', '/api/ultrateam/team-abc-0123abcd', 'read'],
    ['PATCH', '/api/ultrateam/team-abc-0123abcd', 'operate'],
    ['GET', '/api/ultrateam/team-abc-0123abcd/events?after=0&limit=50', 'read'],
    ['GET', '/api/ultrateam/models', 'read'],
    ['GET', '/api/ultrateam/models?machineId=m_aaaaaaaaaaaaaaaaaaaaaaaaaa', 'read'],
    ['POST', '/api/ultrateam/remote/turn', 'chat'],
    ['DELETE', '/api/ultrateam/remote/turn?teamId=team-abc-0123abcd&member=ada', 'chat'],
    ['POST', '/api/ultrateam/team-abc-0123abcd/members/ada/board', 'chat'],
    ['POST', '/mcp-proxy/github', 'tools'],
    ['GET', '/mcp-proxy/github', 'tools'],
    ['DELETE', '/mcp-proxy/github', 'tools'],
    ['GET', '/v1/models', 'models'],
    ['POST', '/v1/chat/completions', 'models'],
  ] as const)('a fleet call %s %s needs "%s"', (method, path, scope) => {
    expect(requiredScope(method, path)).toBe(scope);
  });

  it('does not let a team member\'s board relay act as a team change', () => {
    expect(problemOf(() => assertFleetScope('POST', '/api/ultrateam/team-abc-0123abcd/members/ada/board', ['chat']))).toBeNull();
    expect(problemOf(() => assertFleetScope('POST', '/api/ultrateam/team-abc-0123abcd/members/ada/board', ['operate']))?.problem.code).toBe('SCOPE_DENIED');
    expect(problemOf(() => assertFleetScope('PATCH', '/api/ultrateam/team-abc-0123abcd', ['chat']))?.problem.code).toBe('SCOPE_DENIED');
  });

  it('reads reads and writes of a swarm as different scopes', () => {
    expect(requiredScope('GET', '/api/ultrateam/team-1/board')).toBe('read');
    expect(requiredScope('PATCH', '/api/ultrateam/team-1')).toBe('operate');
  });

  it('checks the path the loopback call will really reach', () => {
    expect(normalizeFleetPath('/v1/../api/env')).toBe('/api/env');
    expect(requiredScope('GET', '/v1/../api/env')).toBe('logins');
    expect(normalizeFleetPath('/v1/models/?x=1')).toBe('/v1/models?x=1');
    expect(normalizeFleetPath('/v1/%2e%2e/api/env')).toBe('/api/env');
    for (const path of ['//evil.example/v1/models', '/.//evil.example/v1/models', '/v1/..//evil.example/x', 'v1/models', '/api%2fenv', '/v1\\models', '/v1/\u0000']) {
      expect(problemOf(() => normalizeFleetPath(path))?.problem.code).toBe('INVALID_REQUEST');
    }
  });
});
