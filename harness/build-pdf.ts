/** Renders docs/design/design-doc.html to docs/AapdaSetu-design.pdf (A4) and reports the page count. */
import { chromium } from '@playwright/test';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
const root = resolve(import.meta.dirname, '../..');
const b = await chromium.launch();
const p = await b.newPage();
await p.goto(`file://${root}/docs/design/design-doc.html`);
const out = `${root}/docs/AapdaSetu-design.pdf`;
await p.pdf({ path: out, format: 'A4', printBackground: true, preferCSSPageSize: true });
await b.close();
const pages = (readFileSync(out, 'latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length;
console.log(`${out}: ${pages} page(s)`);
process.exit(pages <= 2 ? 0 : 1);
