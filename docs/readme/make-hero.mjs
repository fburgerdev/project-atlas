// Draws the README's banner from the apps' own icons:  node docs/readme/make-hero.mjs
// The icons are inlined (an SVG shown through <img> on GitHub cannot load other files).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const C = { night: '#1b1d2a', moon: '#c9cde0', amber: '#f5b75c', sea: '#2fbfb0', lilac: '#c3a6ff' };

const icon = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')
  .replace(/<!--[\s\S]*?-->/g, '').trim()
  .replace(/^<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');

const W = 1280, H = 480;
const centre = { x: 940, y: 240 };
const ring = [
  ['apps/chronos/public/icon.svg', 'Chronos'],
  ['apps/hermes/public/icon.svg', 'Hermes'],
  ['apps/hestia/public/icon.svg', 'Hestia'],
  ['apps/lyra/public/icon.svg', 'Lyra'],
  ['apps/odysseus/assets/icon.svg', 'Odysseus'],
  ['packages/lib-ui/icons/brain.svg', 'Brain'],
];
const R = 172, small = 92, big = 148;

// A fixed field of faint stars, the same on every run.
let seed = 7;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
let field = '';
for (let i = 0; i < 90; i++) {
  const x = rnd() * W, y = rnd() * H, r = 0.6 + rnd() * 1.4, o = 0.15 + rnd() * 0.45;
  field += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r.toFixed(2)}" fill="${C.moon}" opacity="${o.toFixed(2)}"/>`;
}

const pos = ring.map((_, i) => {
  const a = (-90 + i * 60) * Math.PI / 180;
  return { x: centre.x + R * Math.cos(a), y: centre.y + R * Math.sin(a) };
});

let links = '', orbit = '';
orbit += `<circle cx="${centre.x}" cy="${centre.y}" r="${R}" fill="none" stroke="${C.moon}" stroke-width="1" stroke-dasharray="2 7" opacity="0.35"/>`;
for (const p of pos) links += `<line x1="${centre.x}" y1="${centre.y}" x2="${p.x.toFixed(1)}" y2="${p.y.toFixed(1)}" stroke="${C.moon}" stroke-width="1.4" opacity="0.28"/>`;

const tile = (rel, x, y, size) =>
  `<svg x="${(x - size / 2).toFixed(1)}" y="${(y - size / 2).toFixed(1)}" width="${size}" height="${size}" viewBox="0 0 100 100">${icon(rel)}<rect width="100" height="100" rx="22.5" fill="none" stroke="${C.moon}" stroke-opacity="0.22" stroke-width="1.2"/></svg>`;

let tiles = '';
ring.forEach(([rel], i) => { tiles += tile(rel, pos[i].x, pos[i].y, small); });
tiles += `<circle cx="${centre.x}" cy="${centre.y}" r="${big * 0.78}" fill="${C.amber}" opacity="0.035"/>`;
tiles += tile('apps/atlas/public/icon.svg', centre.x, centre.y, big);

const serif = `font-family="Literata, Georgia, 'Times New Roman', serif"`;
const sans = `font-family="'Instrument Sans', 'Segoe UI', Helvetica, Arial, sans-serif"`;
const mono = `font-family="'JetBrains Mono', Consolas, Menlo, monospace"`;
const text = `
  <text x="78" y="168" ${serif} font-size="68" fill="#eef0f8">Software is over.</text>
  <text x="80" y="236" ${sans} font-size="30" fill="${C.moon}">Introducing <tspan ${serif} font-size="48" fill="${C.amber}">Project Atlas</tspan></text>
  <text x="80" y="292" ${sans} font-size="21" fill="${C.moon}" opacity="0.75">One home for all your software: one login, one look,</text>
  <text x="80" y="320" ${sans} font-size="21" fill="${C.moon}" opacity="0.75">one place for your data.</text>
  <line x1="80" y1="358" x2="560" y2="358" stroke="${C.moon}" stroke-opacity="0.2"/>
  <text x="80" y="392" ${mono} font-size="14" letter-spacing="1" fill="${C.moon}" opacity="0.75">ATLAS · CHRONOS · HERMES · HESTIA · LYRA · ODYSSEUS</text>`;

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`
  + `<rect width="${W}" height="${H}" rx="24" fill="${C.night}"/>`
  + `<g>${field}</g>${orbit}${links}${tiles}${text}</svg>\n`;

fs.writeFileSync(path.join(here, 'hero.svg'), svg);
console.log('hero.svg written');
