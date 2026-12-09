import {
  ANTIGRAVITY_EFFORT_LEVELS, antigravityEffortVariant, antigravityModelTakesEffort, groupAntigravityEfforts, isAntigravityEffort,
} from '@/shared/types/model/antigravityEffort';
import { normalizeAntigravityCatalog } from '@/backend/services/model/adapters/antigravityCliDiscovery';
import sessionNew from './fixtures/agyAcp/session-new.json';

// The model list agy 1.5.22 sends with session/new over ACP (recorded on Dec 2, 2026). agy 1.5.27 sent the same list on Dec 9.
const RECORDED_CATALOG = sessionNew.reply.result.models.availableModels.map(model => ({ id: model.modelId, name: model.name }));

test('the recorded ACP model list folds into one model per base name with the levels agy lists', () => {
  expect(normalizeAntigravityCatalog({ models: RECORDED_CATALOG, entitlementVerified: false }).map(({ id, name, reasoningEfforts }) => ({ id, name, reasoningEfforts })))
    .toEqual([
      { id: 'gemini-4-neon', name: 'Gemini 4 Neon', reasoningEfforts: ['low', 'medium', 'high', 'xhigh'] },
      { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon', reasoningEfforts: ['low', 'medium', 'high'] },
      { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', reasoningEfforts: ['low', 'medium', 'high', 'xhigh'] },
      { id: 'gemini-4-argon', name: 'Gemini 4 Argon', reasoningEfforts: ['low', 'medium', 'high'] },
      { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', reasoningEfforts: ['low', 'medium', 'high'] },
      { id: 'gemini-3.7-flash', name: 'Gemini 3.7 Flash', reasoningEfforts: ['low', 'medium', 'high'] },
      { id: 'gemini-3.6-flash', name: 'Gemini 3.6 Flash', reasoningEfforts: ['low', 'medium', 'high'] },
      { id: 'gemini-3.1-pro', name: 'Gemini 3.1 Pro', reasoningEfforts: ['low', 'high'] },
    ]);
});

test('models without levels stay as they are and a listed base name keeps its own label', () => {
  expect(groupAntigravityEfforts([
    { id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6' },
    { id: 'gemini-9-pro-max', name: 'Gemini 9 Pro (Maximum)' },
    { id: 'gemini-9-pro', name: 'Gemini 9 Pro (default)' },
    { id: 'gemini-9-pro-xhigh', name: 'Gemini 9 Pro (Extra high)' },
  ])).toEqual([
    { id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6' },
    { id: 'gemini-9-pro', name: 'Gemini 9 Pro (default)', reasoningEfforts: ['xhigh', 'max'] },
  ]);
});

test('entries are left apart when their names do not describe one model', () => {
  const unrelated = [
    { id: 'tide-high', name: 'Tide (High)' },
    { id: 'tide-low', name: 'Low Tide (Low)' },
    { id: 'plain-high', name: 'Plain High' },
  ];
  expect(groupAntigravityEfforts(unrelated)).toEqual(unrelated);
});

test('only a named model without a level in its name takes an effort', () => {
  expect(antigravityEffortVariant('gemini-3.1-pro-high')).toEqual({ base: 'gemini-3.1-pro', effort: 'high' });
  expect(antigravityEffortVariant('gemini-3.1-pro')).toBeUndefined();
  expect(antigravityEffortVariant('-high')).toBeUndefined();
  expect(['gemini-3.1-pro', 'custom-model'].every(antigravityModelTakesEffort)).toBe(true);
  expect(['default', ' ', 'gemini-3.1-pro-low', 'gemini-4-argon-max'].some(antigravityModelTakesEffort)).toBe(false);
  expect(ANTIGRAVITY_EFFORT_LEVELS).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
});

test('a "none" entry agy may list folds into its base model, and FLUJO does not offer the level', () => {
  const bases = [...new Map(RECORDED_CATALOG.map(model => [model.id.replace(/-[a-z]+$/, ''), model.name.replace(/ \([^()]+\)$/, '')])).entries()];
  const withNone = [...RECORDED_CATALOG, ...bases.map(([id, name]) => ({ id: `${id}-none`, name: `${name} (None)` }))];
  expect(normalizeAntigravityCatalog({ models: withNone, entitlementVerified: false }))
    .toEqual(normalizeAntigravityCatalog({ models: RECORDED_CATALOG, entitlementVerified: false }));
  expect(groupAntigravityEfforts([{ id: 'gemini-9-lite-none', name: 'Gemini 9 Lite (None)' }, { id: 'gemini-9-lite', name: 'Gemini 9 Lite' }]))
    .toEqual([{ id: 'gemini-9-lite', name: 'Gemini 9 Lite' }]);
  expect(groupAntigravityEfforts([{ id: 'gemini-9-lite-none', name: 'Gemini 9 Lite (None)' }])).toEqual([{ id: 'gemini-9-lite', name: 'Gemini 9 Lite' }]);
  expect(antigravityEffortVariant('gemini-3.1-pro-none')).toEqual({ base: 'gemini-3.1-pro', effort: 'none' });
  expect(antigravityModelTakesEffort('gemini-3.1-pro-none')).toBe(false);
  expect(isAntigravityEffort('none')).toBe(false);
});
