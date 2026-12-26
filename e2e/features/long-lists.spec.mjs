import { test, expect } from '@playwright/test';
import { createFeatureBrowserEnvironment } from '../../scripts/feature-surface-acceptance/browser-environment.mjs';
import { fleetFixture, IDS } from '../../__tests__/fixtures/fleet/fleetFixture.ts';

const COUNT = 300;
const numbers = Array.from({ length: COUNT }, (_, index) => String(index + 1).padStart(3, '0'));
let environment;

test.beforeAll(async ({ playwright }) => {
  environment = await createFeatureBrowserEnvironment({ applicationRoot: process.env.FEATURE_BROWSER_APP_DIR });
  const flujo = await playwright.request.newContext({ baseURL: environment.baseURL });
  for (const number of numbers) {
    const nodes = [{ id: `start-${number}`, type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start', properties: {} } }];
    expect((await flujo.post('/api/flow', { data: { id: `agent-${number}`, name: `Agent ${number}`, nodes, edges: [] } })).ok()).toBe(true);
  }
  await flujo.dispose();
});

test.afterAll(async () => {
  if (!environment) return;
  try {
    await environment.verifyServerSelection();
  } finally {
    await environment.close();
  }
});

const machineId = (number) => `${IDS.home.slice(0, -3)}${number.replaceAll(/\d/g, (digit) => 'abcdefghij'[Number(digit)])}`;

async function manyMachines(page) {
  const { overview } = fleetFixture();
  const [self, ...others] = overview.machines;
  const pattern = others.find((machine) => machine.machineId === IDS.home);
  const machines = [self, ...numbers.map((number) => ({ ...pattern, machineId: machineId(number), name: `Machine ${number}` }))];
  await page.route((url) => url.pathname === '/api/fleet', (route) => route.fulfill({ json: { ...overview, machines, swarms: [] } }));
}

const PAGES = [
  { what: 'agent', address: '/flows?flow=agent-250', open: /^Agent 250/, next: /^Agent 251/ },
  { what: 'machine', address: `/fleet?machine=${machineId('250')}`, open: /^Machine 250/, next: /^Machine 251/, prepare: manyMachines },
];

for (const { what, address, open, next, prepare } of PAGES) {
  test(`the ${what} opened by its address is on the screen, among ${COUNT}`, async ({ page }) => {
    await prepare?.(page);
    await page.goto(`${environment.baseURL}${address}`);
    const row = (name) => page.getByRole('main').getByRole('listitem').getByRole('link', { name });
    const back = page.getByRole('button', { name: 'Back', exact: true });
    const isNarrow = page.viewportSize().width < 640;
    const topOf = async (name) => Math.round((await row(name).boundingBox()).y);
    if (isNarrow) {
      await expect(back).toBeVisible();
      await expect(row(open)).toBeHidden();
    } else {
      await expect(row(open)).toBeInViewport({ ratio: 1 });
    }
    expect(await page.evaluate(() => [window.scrollY, document.activeElement === document.body])).toEqual([0, true]);
    if (isNarrow) {
      await back.click();
      await expect(row(open)).toBeInViewport({ ratio: 1 });
      await expect(row(open)).toBeFocused();
      return;
    }
    const before = await topOf(next);
    await row(next).click();
    await expect(row(next)).toHaveAttribute('aria-current', 'true');
    expect(await topOf(next)).toBe(before);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  });
}
