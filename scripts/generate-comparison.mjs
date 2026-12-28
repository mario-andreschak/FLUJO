import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const SOURCE = 'docs/start-here/comparison.json';
export const MARKDOWN = 'docs/start-here/compare.md';
export const WEBSITE = 'githubpages/compare/index.html';
export const BEGIN = '<!-- BEGIN GENERATED: comparison -->';
export const END = '<!-- END GENERATED: comparison -->';

const html = (value) => String(value)
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;');

export function renderMarkdown(data) {
  const rows = data.products.map((product) =>
    `| [${product.name}](${product.source}) | ${product.start} | ${product.overlap} |`).join('\n');
  return [
    BEGIN,
    `${data.method} They were checked on **${data.checked.products}**. FLUJO was checked again in this repository on **${data.checked.flujo}**.`,
    '',
    '| Product | A good place to start when you want | What overlaps with FLUJO |',
    '| --- | --- | --- |',
    rows,
    END,
  ].join('\n');
}

export function renderWebsite(data) {
  const rows = data.products.map((product) => [
    '<article class="comparison-row">',
    `<div><h2>${html(product.name)}</h2><a class="source-link" href="${html(product.source)}">${html(product.name)} source ↗</a></div>`,
    `<div><span class="section-label">A good place to start</span><p>${html(product.start)}</p></div>`,
    `<div><span class="section-label">What overlaps with FLUJO</span><p>${html(product.overlap)}</p></div>`,
    '</article>',
  ].join('')).join('\n');
  return [
    BEGIN,
    `<p class="evidence-note">${html(data.method)} They were checked on <strong>${html(data.checked.products)}</strong>. FLUJO was checked again in this repository on <strong>${html(data.checked.flujo)}</strong>.</p>`,
    '<section class="comparison-list" aria-label="Compare approaches to AI work">',
    '<div class="comparison-row comparison-head" aria-hidden="true"><p>Product and source</p><p>A good place to start</p><p>What overlaps with FLUJO</p></div>',
    rows,
    '</section>',
    END,
  ].join('\n');
}

export function replaceGenerated(body, generated) {
  const start = body.indexOf(BEGIN);
  const end = body.indexOf(END);
  if (start < 0 || end < start) throw new Error(`The file needs ${BEGIN} and ${END} markers.`);
  return `${body.slice(0, start)}${generated}${body.slice(end + END.length)}`;
}

export async function comparisonOutputs(root = process.cwd()) {
  const data = JSON.parse(await readFile(path.join(root, SOURCE), 'utf8'));
  const markdown = await readFile(path.join(root, MARKDOWN), 'utf8');
  const website = await readFile(path.join(root, WEBSITE), 'utf8');
  return {
    [MARKDOWN]: replaceGenerated(markdown, renderMarkdown(data)),
    [WEBSITE]: replaceGenerated(website, renderWebsite(data)),
  };
}

export async function main({ root = process.cwd(), check = process.argv.includes('--check'), log = console.log, error = console.error } = {}) {
  const outputs = await comparisonOutputs(root);
  let changed = 0;
  for (const [file, expected] of Object.entries(outputs)) {
    const target = path.join(root, file);
    const current = await readFile(target, 'utf8');
    if (current === expected) continue;
    changed += 1;
    if (!check) await writeFile(target, expected);
    else error(`${file} is not generated from ${SOURCE}. Run npm run generate:comparison.`);
  }
  if (!changed) log('Comparison: the documentation and website match the shared source.');
  else if (!check) log(`Comparison: updated ${changed} published surface(s) from ${SOURCE}.`);
  return check && changed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}
