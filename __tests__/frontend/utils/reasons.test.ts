/** @jest-environment ./jest.environment.jsdom.cjs */
import { reasonOf, reasonOfAll, reasonParts, reasonText, RequestError, ToldError } from '@/frontend/utils/request';

describe('why something did not work, for a page', () => {
  it('keeps the words of a program apart from a sentence, however many lines they have', () => {
    const output = 'npm error code E404\nnpm error 404 Not Found';
    expect(reasonParts(reasonOf(new Error(output)))).toEqual({ says: undefined, details: output });
    expect(reasonParts(reasonOf(new ToldError('The app is gone.', output)))).toEqual({ says: 'The app is gone.', details: output });
  });

  it('puts what a program wrote about a known reason behind Details', () => {
    const refusal = { error: 'English', code: 'disk-full', detail: 'ENOSPC: no space left on device' };
    expect(reasonParts(reasonOf(refusal))).toEqual({ says: new RequestError(refusal, 507).told, details: 'ENOSPC: no space left on device' });
  });

  it('joins several reasons to all sentences and all words of programs, each once', () => {
    const reasons = [new ToldError('The app is gone.', 'first'), 'second\nline', reasonText('The disk is full.', 'first'), new ToldError('The app is gone.')];
    expect(reasonParts(reasonOfAll(reasons))).toEqual({ says: 'The app is gone. The disk is full.', details: 'first\nsecond\nline' });
  });

  it('says that FLUJO does not answer only when it does not, and not for a fault in the page', () => {
    expect(reasonParts(reasonOf(new TypeError('Failed to fetch')))).toEqual({ says: 'FLUJO does not answer right now. Try again.', details: 'Failed to fetch' });
    expect(reasonParts(reasonOf(new TypeError("Cannot read properties of undefined (reading 'name')"))).says).toBeUndefined();
  });
});
