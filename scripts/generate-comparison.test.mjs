import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  MARKDOWN, SOURCE, WEBSITE, comparisonOutputs, renderMarkdown, renderWebsite,
} from './generate-comparison.mjs';

test('the documentation and website are generated from the comparison source', async () => {
  const outputs = await comparisonOutputs();
  assert.equal(outputs[MARKDOWN], await readFile(MARKDOWN, 'utf8'));
  assert.equal(outputs[WEBSITE], await readFile(WEBSITE, 'utf8'));
});

test('products, checked dates and citations come from the same record on both surfaces', async () => {
  const data = JSON.parse(await readFile(SOURCE, 'utf8'));
  const markdown = renderMarkdown(data);
  const website = renderWebsite(data);
  assert.ok(data.products.length > 0);
  for (const product of data.products) {
    for (const surface of [markdown, website]) {
      assert.match(surface, new RegExp(product.name.replace(/[.*+?^$()|[\]\\]/g, '\\$&')));
      assert.ok(surface.includes(product.source));
    }
  }
  for (const date of Object.values(data.checked)) {
    assert.ok(markdown.includes(date));
    assert.ok(website.includes(date));
  }
});
