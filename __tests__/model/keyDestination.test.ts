import { keyForDestination } from '@/backend/services/model/storedKey';
import type { Model } from '@/shared/types/model';
import { sameKeyDestination, type KeyDestination } from '@/shared/types/model/keyDestination';

const saved: KeyDestination = { provider: 'openai', adapter: 'openai', baseUrl: 'https://api.openai.com/v1' };

describe('where a stored key may go', () => {
  it.each<[string, KeyDestination]>([
    ['another path', { ...saved, baseUrl: 'https://api.openai.com/v2/other' }],
    ['upper case', { ...saved, baseUrl: 'HTTPS://API.OpenAI.com/v1' }],
    ['the default port', { ...saved, baseUrl: 'https://api.openai.com:443/v1' }],
    ['a trailing dot', { ...saved, baseUrl: 'https://api.openai.com./v1' }],
    ['spaces around it', { ...saved, baseUrl: '  https://api.openai.com/v1 ' }],
    ['the provider\'s own address left empty', { ...saved, baseUrl: '' }],
    ['another protocol of the same provider', { ...saved, adapter: 'openai-responses' }],
  ])('goes to the same origin: %s', (_, wanted) => {
    expect(sameKeyDestination(saved, wanted)).toBe(true);
    expect(sameKeyDestination(wanted, saved)).toBe(true);
  });

  it.each<[string, KeyDestination]>([
    ['another host', { ...saved, baseUrl: 'https://other.example/v1' }],
    ['a subdomain', { ...saved, baseUrl: 'https://eu.api.openai.com/v1' }],
    ['the saved host as a prefix', { ...saved, baseUrl: 'https://api.openai.com.other.example/v1' }],
    ['the saved host as a user name', { ...saved, baseUrl: 'https://api.openai.com@other.example/v1' }],
    ['the saved host in the path', { ...saved, baseUrl: 'https://other.example/https://api.openai.com/v1' }],
    ['another port', { ...saved, baseUrl: 'https://api.openai.com:8443/v1' }],
    ['no encryption', { ...saved, baseUrl: 'http://api.openai.com/v1' }],
    ['another provider at the same address', { ...saved, provider: 'openrouter' }],
    ['an adapter that calls Google', { ...saved, adapter: 'gemini' }],
    ['a command-line tool', { ...saved, adapter: 'claude-cli' }],
    ['a half-typed address', { ...saved, baseUrl: 'https://' }],
  ])('stays home for %s', (_, wanted) => {
    expect(sameKeyDestination(saved, wanted)).toBe(false);
    expect(sameKeyDestination(wanted, saved)).toBe(false);
  });

  it('treats local addresses the same way', () => {
    const local: KeyDestination = { provider: 'litellm', adapter: 'openai', baseUrl: 'http://localhost:4000/v1' };
    expect(sameKeyDestination(local, { ...local, baseUrl: 'http://localhost:4000' })).toBe(true);
    expect(sameKeyDestination(local, { ...local, baseUrl: 'http://localhost:4001/v1' })).toBe(false);
    expect(sameKeyDestination(local, { ...local, baseUrl: 'http://127.0.0.1:4000/v1' })).toBe(false);
  });

  it('keeps the key of a model whose address cannot be read while that address stays the same', () => {
    const odd: KeyDestination = { provider: 'ollama', adapter: 'openai', baseUrl: 'localhost:11434/v1' };
    expect(sameKeyDestination(odd, { ...odd })).toBe(true);
    expect(sameKeyDestination(odd, { ...odd, baseUrl: 'localhost:11435/v1' })).toBe(false);
  });

  it('keeps the Google key when Gemini changes between its two protocols', () => {
    const native: KeyDestination = { provider: 'gemini', adapter: 'gemini', baseUrl: '' };
    const compatible: KeyDestination = { provider: 'gemini', adapter: 'openai', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/' };
    expect(sameKeyDestination(compatible, native)).toBe(true);
    expect(sameKeyDestination({ ...compatible, baseUrl: 'https://gateway.example/v1' }, native)).toBe(false);
    expect(sameKeyDestination(native, { ...native, baseUrl: 'https://gateway.example/v1' })).toBe(false);
  });
});

describe('keyForDestination', () => {
  const model = (id: string, ApiKey: string, baseUrl: string): Model =>
    ({ id, name: id, ApiKey, provider: 'openai', adapter: 'openai', baseUrl });
  const elsewhere: KeyDestination = { ...saved, baseUrl: 'https://other.example/v1' };
  const encrypted = model('a', 'encrypted:one', 'https://api.openai.com/v1');
  const variable = model('b', '${global:OPENAI}', 'https://api.openai.com/v1');

  it.each([undefined, '********'])('keeps the stored key home when the request carries %s', given => {
    expect(keyForDestination({ given, source: encrypted, wanted: saved, models: [encrypted] })).toEqual({ key: 'encrypted:one' });
    expect(keyForDestination({ given, source: encrypted, wanted: elsewhere, models: [encrypted] })).toEqual({ key: '', savedFor: encrypted });
  });

  it('keeps the key of a model at home when the list no longer holds it', () => {
    for (const source of [encrypted, variable]) {
      expect(keyForDestination({ source, wanted: elsewhere, models: [] })).toEqual({ key: '', savedFor: source });
    }
  });

  it('lets a typed key go where the person says', () => {
    expect(keyForDestination({ given: 'sk-typed', source: encrypted, wanted: elsewhere, models: [encrypted] })).toEqual({ key: 'sk-typed' });
  });

  it('counts a variable, also inside other text, and an encrypted value as stored', () => {
    for (const given of ['${global:OPENAI}', 'Bearer ${global:OPENAI}', 'encrypted:one']) {
      expect(keyForDestination({ given, wanted: elsewhere, models: [encrypted, variable] }).key).toBe('');
      expect(keyForDestination({ given, wanted: saved, models: [encrypted, variable] }).key).toBe(given);
    }
  });

  it('asks when one of two variables belongs elsewhere', () => {
    const other = model('c', '${global:OTHER}', 'https://other.example/v1');
    expect(keyForDestination({ given: '${global:OTHER}${global:OPENAI}', wanted: elsewhere, models: [variable, other] }))
      .toEqual({ key: '', savedFor: variable });
  });

  it('takes a variable no model uses yet, or one the person chose for this address', () => {
    expect(keyForDestination({ given: '${global:NEW}', wanted: elsewhere, models: [variable] }).key).toBe('${global:NEW}');
    expect(keyForDestination({ given: '${global:OPENAI}', chosenHere: true, wanted: elsewhere, models: [variable] }).key).toBe('${global:OPENAI}');
  });

  it('never takes the choice of a variable as leave to move an encrypted key', () => {
    expect(keyForDestination({ given: '********', chosenHere: true, source: encrypted, wanted: elsewhere, models: [encrypted] }).key).toBe('');
    expect(keyForDestination({ given: 'encrypted:one', chosenHere: true, wanted: elsewhere, models: [encrypted] }).key).toBe('');
  });
});
