/**
 * Renders a simple Markdown file (headings, tables, lists, code blocks, quotes, bold, inline code)
 * to a PDF with Chromium. Used for docs/video-script.pdf.
 * Usage: npx tsx harness/md-to-pdf.ts <in.md> <out.pdf> [--landscape]
 */
import { chromium } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const [inp, out] = process.argv.slice(2).map((p) => resolve(process.cwd(), p));
const landscape = process.argv.includes('--landscape');
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const inline = (s: string) =>
  esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1');

const lines = readFileSync(inp, 'utf8').split('\n');
const html: string[] = [];
for (let i = 0; i < lines.length; i++) {
  const l = lines[i];
  if (l.startsWith('```')) {
    const code: string[] = [];
    while (++i < lines.length && !lines[i].startsWith('```')) code.push(esc(lines[i]));
    html.push(`<pre>${code.join('\n')}</pre>`);
  } else if (/^#{1,4} /.test(l)) {
    const n = l.match(/^#+/)![0].length;
    html.push(`<h${n}>${inline(l.slice(n + 1))}</h${n}>`);
  } else if (l.startsWith('|')) {
    const rows: string[][] = [];
    for (; i < lines.length && lines[i].startsWith('|'); i++) rows.push(lines[i].slice(1, -1).split(/(?<!\\)\|/).map((c) => c.trim()));
    i--;
    const [head, , ...body] = rows;
    html.push(`<table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${body.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
  } else if (/^\s*- /.test(l)) {
    const items: string[] = [];
    for (; i < lines.length && /^\s*- /.test(lines[i]); i++) items.push(`<li>${inline(lines[i].replace(/^\s*- /, ''))}</li>`);
    i--;
    html.push(`<ul>${items.join('')}</ul>`);
  } else if (/^\d+\. /.test(l)) {
    const items: string[] = [];
    for (; i < lines.length && (/^\d+\. /.test(lines[i]) || /^\s{3,}\S/.test(lines[i])); i++) {
      if (/^\d+\. /.test(lines[i])) items.push(inline(lines[i].replace(/^\d+\. /, '')));
      else items[items.length - 1] += ' ' + inline(lines[i].trim());
    }
    i--;
    html.push(`<ol>${items.map((x) => `<li>${x}</li>`).join('')}</ol>`);
  } else if (l.startsWith('> ')) html.push(`<blockquote>${inline(l.slice(2))}</blockquote>`);
  else if (l.trim() === '---') html.push('<hr/>');
  else if (l.trim()) html.push(`<p>${inline(l)}</p>`);
}

const page = `<!doctype html><meta charset="utf-8"><style>
@page { size: A4 ${landscape ? 'landscape' : 'portrait'}; margin: 10mm 12mm; }
body { font: 9.6pt/1.4 "Helvetica Neue", Helvetica, Arial, sans-serif; color: #151515; }
h1 { font-size: 17pt; margin: 0 0 6px; } h2 { font-size: 12pt; margin: 14px 0 4px; border-bottom: 1.5px solid #c0392b; padding-bottom: 2px; break-after: avoid; }
h3 { font-size: 10.5pt; margin: 10px 0 3px; break-after: avoid; }
table { border-collapse: collapse; width: 100%; margin: 4px 0 8px; font-size: 9pt; }
th, td { border: 0.6px solid #ccc; padding: 4px 6px; vertical-align: top; text-align: left; }
th { background: #f3efe9; } tr { break-inside: avoid; }
td:first-child { white-space: nowrap; font-weight: 700; width: 46px; } td:nth-child(2) { width: 15%; } td:nth-child(3) { width: 30%; }
code { font: 8.6pt Menlo, monospace; background: #f2f2f2; padding: 0 2px; }
pre { font: 8.6pt Menlo, monospace; background: #f6f6f6; border: 0.6px solid #ddd; padding: 5px 7px; white-space: pre-wrap; }
blockquote { margin: 6px 0; padding: 4px 8px; border-left: 3px solid #c0392b; background: #fbf6f4; }
ul, ol { margin: 3px 0 6px; padding-left: 18px; } li { margin: 1px 0; } p { margin: 3px 0 5px; } hr { border: 0; border-top: 0.6px solid #ccc; margin: 10px 0; }
</style><body>${html.join('\n')}</body>`;

const b = await chromium.launch();
const p = await b.newPage();
await p.setContent(page);
await p.pdf({ path: out, preferCSSPageSize: true, printBackground: true });
await b.close();
const pages = (readFileSync(out, 'latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length;
console.log(`${out}: ${pages} page(s)`);
