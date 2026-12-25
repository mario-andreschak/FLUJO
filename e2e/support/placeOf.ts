import type { Locator } from '@playwright/test';

/** Where something stands on the page. */
export async function placeOf(element: Locator) {
  const place = await element.boundingBox();
  if (!place) throw new Error('It is not on the page.');
  return place;
}
