// Draws every app icon and Hestia's brain mark on lib-ui's icon grid (README, Icons) into icons/:  node icons/make-icons.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
process.chdir(path.dirname(fileURLToPath(import.meta.url)));

const rot = (x, y, deg, cx = 50, cy = 50) => { const a = deg * Math.PI / 180, dx = x - cx, dy = y - cy; return [cx + dx * Math.cos(a) - dy * Math.sin(a), cy + dx * Math.sin(a) + dy * Math.cos(a)]; };
const hex = [[69.9,33.3],[74.4,58.9],[54.5,75.6],[30.1,66.7],[25.6,41.1],[45.5,24.4]];
// Smooth closed curve through the points (Catmull-Rom as cubic Béziers), and a gently bent line.
const f = (v) => +v.toFixed(1);
const smooth = (pts) => 'M' + pts[0].join(',') + pts.map((p1, i) => {
  const p0 = pts[(i - 1 + pts.length) % pts.length], p2 = pts[(i + 1) % pts.length], p3 = pts[(i + 2) % pts.length];
  return ` C${f(p1[0] + (p2[0] - p0[0]) / 6)},${f(p1[1] + (p2[1] - p0[1]) / 6)} ${f(p2[0] - (p3[0] - p1[0]) / 6)},${f(p2[1] - (p3[1] - p1[1]) / 6)} ${p2.join(',')}`;
}).join('');
const bend = ([x1, y1], [x2, y2], off) => { const l = Math.hypot(x2 - x1, y2 - y1); return `M${x1},${y1} Q${f((x1 + x2) / 2 - (y2 - y1) / l * off)},${f((y1 + y2) / 2 + (x2 - x1) / l * off)} ${x2},${y2}`; };
// The brain (Mnemo, Hestia's brain mark): a soft dome through seven stars, spokes from the Deep Sea centre (07-12-2026, A1).
const dome = [[46,20],[24,32],[16,60],[48,60],[74,62],[84,44],[70,24]], hub = [50,42];
const br = { top: rot(50,18,30), right: rot(64,50,30), bottom: rot(50,82,30), left: rot(36,50,30) };

const FIG = {
  talos: { box: [14, 23, 86, 77],
    paths: ['M30,33 L14,50 L30,67', 'M70,33 L86,50 L70,67', 'M59,23 L41,77'],
    stars: [[59,23,'amber'], [41,77,'sea']] },
  athena: {
    lines: [[52.5,21,30,48], [52.5,21,75,48], [30,48,15,76], [30,48,45,76]],
    stars: [[52.5,21,'amber'], [30,48,'sea'], [75,48,'moon'], [15,76,'moon'], [45,76,'moon']] },
  deadalus: {
    lines: [[18,78,40,44], [40,44,60,60], [60,60,82,20]],
    stars: [[18,78,'moon'], [40,44,'sea'], [60,60,'moon'], [82,20,'amber']] },
  atlas: { optical: 1.25,
    lines: [...hex.map((p, i) => [...p, ...hex[(i + 1) % 6]]), [65,8.7,54.1,38.7], [45.9,61.3,35,91.3]],
    stars: [...hex.map(([x, y]) => [x, y, 'moon']), [65,8.7,'sea'], [35,91.3,'moon'], [50,50,'amber']] },
  hestia: { box: [12, 12, 52, 52],
    paths: ['M37.18,12.68 A20,20 0 0 1 51.32,37.18', 'M46.14,46.14 A20,20 0 0 1 17.86,46.14', 'M12.68,37.18 A20,20 0 0 1 26.82,12.68'],
    stars: [[32,12,'moon'], [49.3,42,'sea'], [14.7,42,'moon'], [32,32,'amber']] },
  dio: { box: [19.5, 22, 75.5, 78], optical: 0.8,
    lines: [[24,22,24,78], [24,78,76,50], [76,50,24,22]],
    stars: [[24,22,'moon'], [24,78,'sea'], [76,50,'amber']] },
  lyra: {
    lines: [[31,75.5,35,29], [35,29,72.5,18], [72.5,18,68.5,64.5]],
    stars: [[31,75.5,'amber'], [35,29,'moon'], [72.5,18,'moon'], [68.5,64.5,'sea']] },
  browser: {
    lines: [[...br.top, ...br.right], [...br.right, ...br.bottom], [...br.bottom, ...br.left], [...br.left, ...br.top], [...br.left, ...br.right]],
    stars: [[...br.right, 'moon'], [...br.left, 'moon'], [...br.bottom, 'sea'], [...br.top, 'amber']] },
  brain: {
    paths: [smooth(dome), bend(hub, [24,32], 4), bend(hub, [74,62], 4), bend(hub, [70,24], -4)],
    stars: [[24,32,'amber'],[46,20,'moon'],[70,24,'moon'],[84,44,'moon'],[74,62,'moon'],[48,60,'moon'],[16,60,'moon'],[50,42,'sea']] },
};

const C = { night: '#1b1d2a', moon: '#c9cde0', amber: '#f5b75c', sea: '#2fbfb0' };
const G = { box: 56, line: 3.4, amber: 8.5, sea: 5.8, moon: 5, halo: 3 };
const n = (v) => +v.toFixed(2);

function draw(fig, { tile = 'rx="22.5" ', open = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">', bare = false } = {}) {
  const xs = fig.stars.map((s) => s[0]), ys = fig.stars.map((s) => s[1]);
  const [x0, y0, x1, y1] = fig.box || [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  const s = G.box * (fig.optical || 1) / Math.max(x1 - x0, y1 - y0);
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, k = (v) => +(v / s).toFixed(3);
  const lines = (fig.lines || []).map(([a, b, c, d]) => `<line x1="${n(a)}" y1="${n(b)}" x2="${n(c)}" y2="${n(d)}"/>`).join('')
    + (fig.paths || []).map((d) => `<path d="${d}"/>`).join('');
  const stars = fig.stars.map(([x, y, r]) => `<circle cx="${n(x)}" cy="${n(y)}" r="${k(G[r])}" ${bare ? `style="fill:${r === 'moon' ? `var(--mark-moon, ${C.moon})` : C[r]};stroke:var(--mark-ground, ${C.night})"` : `fill="${C[r]}" stroke="${C.night}"`} stroke-width="${k(G.halo)}" paint-order="stroke"/>`).join('');
  return `${open}${bare ? '' : `<rect width="100" height="100" ${tile}fill="${C.night}"/>`}`
    + `<g transform="translate(50 50) scale(${+s.toFixed(4)}) translate(${n(-cx)} ${n(-cy)})">`
    + `<g fill="none" ${bare ? `style="stroke:var(--mark-moon, ${C.moon})"` : `stroke="${C.moon}"`} stroke-width="${k(G.line)}" stroke-linecap="round" stroke-linejoin="round">${lines}</g>${stars}</g></svg>`;
}

for (const app of ['atlas', 'hestia', 'lyra', 'browser', 'dio', 'deadalus', 'athena', 'talos']) fs.writeFileSync(`./${app}.svg`, draw(FIG[app]) + '\n');
// The brain mark sits inside Hestia's buttons with no tile: lines and halos take the button's colours (--mark-moon, --mark-ground).
fs.writeFileSync('./brain-mark.txt', draw(FIG.brain, { bare: true, open: '<svg class="mark" viewBox="0 0 100 100" aria-hidden="true">' }));
fs.writeFileSync('./brain.svg', draw(FIG.brain) + '\n');
console.log('done');
