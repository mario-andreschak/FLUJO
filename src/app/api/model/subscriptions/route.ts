import { NextRequest, NextResponse } from 'next/server';
import { withWorkspaceRoute } from '@/app/api/_workspace';
import { assertUnlocked } from '@/utils/encryption/lockGate';
import { readJsonBody } from '@/utils/http/jsonBody';
import { hasExecutionExtensionContext } from '@/backend/execution/extensions';
import { detectSubscriptions } from '@/backend/services/model/subscriptionDetection';
import { addDetectedSubscriptionModels, suggestSubscriptionModel } from '@/backend/services/model/subscriptionAutoSetup';
import {
  isSubscriptionProvider,
  type SubscriptionDetectionResponse,
  type SubscriptionModelSuggestion,
} from '@/shared/types/model/subscriptions';

export const runtime = 'nodejs';
const headers = { 'Cache-Control': 'private, no-store' };

const NOT_READY = 'This subscription is not ready to use on this computer yet. Open its setup step in the wizard.';
const NO_MODEL = 'FLUJO could not read the models of this subscription. Open its setup step in the wizard to choose one.';

/**
 * GET: the AI subscriptions found on the computer running FLUJO (#1740). While
 * the workspace has no models, loading this first adds a model for each one
 * that is signed in and ready, once per subscription; `added` lists them.
 */
async function GET_handler() {
  const locked = await assertUnlocked();
  if (locked) return locked;
  if (hasExecutionExtensionContext()) return NextResponse.json({ error: 'subscriptions_unavailable' }, { status: 403, headers });
  const added = await addDetectedSubscriptionModels();
  const body: SubscriptionDetectionResponse = { subscriptions: await detectSubscriptions(), added: added.map(model => model.id) };
  return NextResponse.json(body, { headers });
}

/** POST { provider }: the model "Use my … subscription" would add, not saved yet. */
async function POST_handler(request: NextRequest) {
  const locked = await assertUnlocked();
  if (locked) return locked;
  if (hasExecutionExtensionContext()) return NextResponse.json({ error: 'subscriptions_unavailable' }, { status: 403, headers });
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const provider = (body.value as { provider?: unknown } | null)?.provider;
  if (!isSubscriptionProvider(provider)) return NextResponse.json({ error: 'Unknown subscription' }, { status: 400, headers });
  const suggestion = await suggestSubscriptionModel(provider);
  if ('model' in suggestion) return NextResponse.json(suggestion satisfies SubscriptionModelSuggestion, { headers });
  return suggestion.reason === 'not-ready'
    ? NextResponse.json({ error: NOT_READY, next: suggestion.subscription?.next }, { status: 409, headers })
    : NextResponse.json({ error: NO_MODEL }, { status: 503, headers });
}

export const GET = withWorkspaceRoute(GET_handler);
export const POST = withWorkspaceRoute(POST_handler);
