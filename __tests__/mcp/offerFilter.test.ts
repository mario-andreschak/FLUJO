import type { AppOffer } from '@/frontend/components/mcp/page/add/offers';
import { offersFor } from '@/frontend/components/mcp/page/add/offerFilter';

const offer = (title: string, more: Partial<AppOffer> = {}): AppOffer => ({ id: title, title, notes: [], choices: [], ...more });
const here = { label: 'npm', isHere: true, config: { name: 'here', transport: 'stdio' as const, command: 'npx' } };
const away = { label: 'address', isHere: false, config: { name: 'away', transport: 'streamable' as const, serverUrl: 'https://away.example/mcp' } };
const withKey = { ...away, config: { ...away.config, requiredValues: ['KEY'] } };

const offers = [
  offer('Mail', { choices: [here], downloads: 10, isUnverified: true }),
  offer('notes', { choices: [withKey], downloads: 900, isUnverified: false }),
  offer('Calendar', { choices: [here, away], stars: 5, isUnverified: false }),
  offer('Nobody said', { choices: [away] }),
];
const titles = (...wanted: Parameters<typeof offersFor>) => offersFor(...wanted).map(({ title }) => title);

it('shows everything in the order of the market until something is chosen', () => {
  expect(titles(offers, [], 'best')).toEqual(['Mail', 'notes', 'Calendar', 'Nobody said']);
});

it('shows what fits one of the chosen places and every other wish', () => {
  expect(titles(offers, ['here'], 'best')).toEqual(['Mail', 'Calendar']);
  expect(titles(offers, ['here', 'elsewhere'], 'best')).toHaveLength(4);
  expect(titles(offers, ['elsewhere', 'checked'], 'best')).toEqual(['notes', 'Calendar']);
  expect(titles(offers, ['elsewhere', 'noKey'], 'best')).toEqual(['Calendar', 'Nobody said']);
});

it('never calls a maker checked when nobody said so', () => {
  expect(titles(offers, ['checked'], 'best')).not.toContain('Nobody said');
});

it('sorts by use and by name without caring about capitals', () => {
  expect(titles(offers, [], 'used')).toEqual(['notes', 'Mail', 'Calendar', 'Nobody said']);
  expect(titles(offers, [], 'name')).toEqual(['Calendar', 'Mail', 'Nobody said', 'notes']);
});
