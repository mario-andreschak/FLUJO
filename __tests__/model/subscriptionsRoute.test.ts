/** @jest-environment node */
/**
 * #1740: /api/model/subscriptions lists the subscriptions found on this
 * computer and hands the one-click model to the wizard. Detection and the
 * auto-setup service are stand-ins: no real CLI or login is touched.
 */
import type { NextRequest } from 'next/server';
import type { Model } from '@/shared/types/model';
import type { DetectedSubscription } from '@/shared/types/model/subscriptions';

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: jest.fn(async () => null) }));
jest.mock('@/app/api/_workspace', () => ({ withWorkspaceRoute: (handler: unknown) => handler }));
jest.mock('@/backend/services/model/subscriptionDetection', () => ({ detectSubscriptions: jest.fn() }));
jest.mock('@/backend/services/model/subscriptionAutoSetup', () => ({
  addDetectedSubscriptionModels: jest.fn(),
  suggestSubscriptionModel: jest.fn(),
}));

import { GET, POST } from '@/app/api/model/subscriptions/route';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { detectSubscriptions } from '@/backend/services/model/subscriptionDetection';
import { addDetectedSubscriptionModels, suggestSubscriptionModel } from '@/backend/services/model/subscriptionAutoSetup';

const detect = jest.mocked(detectSubscriptions);
const autoAdd = jest.mocked(addDetectedSubscriptionModels);
const suggest = jest.mocked(suggestSubscriptionModel);

const FOUND: DetectedSubscription[] = [
  { provider: 'codex', found: true, ready: true },
  { provider: 'claude-subscription', found: true, ready: false, next: 'paste-token' },
  { provider: 'antigravity-cli', found: false, ready: false },
];
const MODEL: Model = { id: 'm1', name: 'gpt-6-luna', displayName: 'Codex (your subscription)', ApiKey: '', provider: 'codex', adapter: 'codex-cli' };

const post = (body: unknown) => POST(new Request('http://localhost/api/model/subscriptions', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
}) as unknown as NextRequest);

beforeEach(() => {
  jest.mocked(assertUnlocked).mockResolvedValue(null);
  detect.mockReset().mockResolvedValue(FOUND);
  autoAdd.mockReset().mockResolvedValue([]);
  suggest.mockReset();
});

describe('GET /api/model/subscriptions', () => {
  it('lists what was found and the models FLUJO added on its own', async () => {
    autoAdd.mockResolvedValue([MODEL]);
    const response = await GET();
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toContain('no-store');
    expect(await response.json()).toEqual({ subscriptions: FOUND, added: ['m1'] });
    expect(autoAdd).toHaveBeenCalledTimes(1);
  });

  it('stays closed while FLUJO is locked', async () => {
    jest.mocked(assertUnlocked).mockResolvedValue(Response.json({ error: 'locked' }, { status: 423 }) as never);
    expect((await GET()).status).toBe(423);
    expect(autoAdd).not.toHaveBeenCalled();
    expect(detect).not.toHaveBeenCalled();
  });
});

describe('POST /api/model/subscriptions', () => {
  it('returns the model for a ready subscription without saving it', async () => {
    suggest.mockResolvedValue({ model: MODEL });
    const response = await post({ provider: 'codex' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ model: MODEL });
    expect(suggest).toHaveBeenCalledWith('codex');
    expect(autoAdd).not.toHaveBeenCalled();
  });

  it('refuses an unknown subscription', async () => {
    const response = await post({ provider: 'openrouter' });
    expect(response.status).toBe(400);
    expect(suggest).not.toHaveBeenCalled();
  });

  it('says what is missing for a subscription that is not ready', async () => {
    suggest.mockResolvedValue({ reason: 'not-ready', subscription: FOUND[1] });
    const response = await post({ provider: 'claude-subscription' });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ next: 'paste-token' });
  });

  it('answers 503 when the subscription lists no model', async () => {
    suggest.mockResolvedValue({ reason: 'no-model', subscription: FOUND[0] });
    expect((await post({ provider: 'codex' })).status).toBe(503);
  });
});
