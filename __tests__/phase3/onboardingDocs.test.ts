import { TOUR_STEPS } from '@/frontend/components/Tour/tourSteps';
import { API_GROUPS } from '@/frontend/components/Docs/apiEndpoints';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('onboarding tour steps (#4)', () => {
  it('has unique step ids', () => {
    const ids = TOUR_STEPS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('every step has a non-empty title, body, and an absolute path', () => {
    for (const step of TOUR_STEPS) {
      expect(step.title.length).toBeGreaterThan(0);
      expect(step.body.length).toBeGreaterThan(0);
      expect(step.path.startsWith('/')).toBe(true);
    }
  });

  it('every targeted step uses a [data-tour="..."] selector', () => {
    const targeted = TOUR_STEPS.filter((s) => s.target);
    expect(targeted.length).toBeGreaterThan(0);
    for (const step of targeted) {
      expect(step.target).toMatch(/^\[data-tour="[a-z-]+"\]$/);
    }
  });

  it('goes through AI setup, the agents and the message box', () => {
    expect(TOUR_STEPS.map(({ id, path, route }) => [id, path, route])).toEqual([
      ['nav-models', '/', undefined],
      ['models-overview', '/models', undefined],
      ['add-model', '/models', undefined],
      ['ai-setup-wizard', '/models', '/models?add=1'],
      ['nav-flows', '/', undefined],
      ['new-agent', '/flows', undefined],
      ['chat-input', '/', undefined],
    ]);
    expect(TOUR_STEPS.map(({ target }) => target)).toEqual(TOUR_STEPS.map(({ id }) => `[data-tour="${id}"]`));
  });
});

describe('API reference docs (#5)', () => {
  it('has unique group ids', () => {
    const ids = API_GROUPS.map((g) => g.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('has no duplicate method+path entries within a group', () => {
    for (const group of API_GROUPS) {
      const keys = group.endpoints.map((e) => `${e.method} ${e.path}`);
      expect(new Set(keys).size).toBe(keys.length);
    }
  });

  it('every endpoint has a path, summary, and required params are well-formed', () => {
    for (const group of API_GROUPS) {
      for (const e of group.endpoints) {
        expect(e.path.startsWith('/')).toBe(true);
        expect(e.summary.length).toBeGreaterThan(0);
        for (const p of e.params ?? []) {
          expect(p.name.length).toBeGreaterThan(0);
          expect(p.description.length).toBeGreaterThan(0);
        }
      }
    }
  });

  it('documents the OpenAI-compatible completions endpoint', () => {
    const all = API_GROUPS.flatMap((g) => g.endpoints);
    const completions = all.find((e) => e.path === '/v1/chat/completions');
    expect(completions).toBeDefined();
    expect(completions?.method).toBe('POST');
  });

  it('tells outside agents how to keep long runs connected', () => {
    const apiGuide = readFileSync(join(process.cwd(), 'docs/api-reference/README.md'), 'utf8');
    expect(apiGuide).toContain('stream: true');
    expect(apiGuide).toContain('300 seconds');
    expect(apiGuide).toContain('FLUJO keeps trying');
    expect(apiGuide).toContain('A key made on the page works with the `/v1` addresses');
  });

  it('names Claude Code\'s context window setting', () => {
    const guide = readFileSync(join(process.cwd(), 'docs/features/messages-api.md'), 'utf8');
    expect(guide).toContain('CLAUDE_CODE_MAX_CONTEXT_TOKENS');
    expect(guide).toContain('Context window');
  });

  it('never advertises returning clear-text secrets to the browser', () => {
    // Guard: no param description should claim a key/password/token is returned.
    for (const group of API_GROUPS) {
      for (const e of group.endpoints) {
        const blob = `${e.summary} ${e.response ?? ''} ${(e.params ?? [])
          .map((p) => p.description)
          .join(' ')}`.toLowerCase();
        expect(blob).not.toMatch(/returns? .*\b(api key|password|token)\b/);
      }
    }
  });
});
