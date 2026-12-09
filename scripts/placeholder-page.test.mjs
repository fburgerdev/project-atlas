import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

test('the placeholder shows the app name and its approved Atlas icon', () => {
  const { name } = JSON.parse(readFileSync('atlas.json', 'utf8'));
  const html = readFileSync('public/index.html', 'utf8');
  assert.ok(html.includes(`<h1>${name}</h1>`));
  assert.match(html, /<img\s+src="icon\.svg"/);
  const icon = path.join('../../packages/lib-ui/icons', path.basename(process.cwd()) + '.svg');
  assert.equal(readFileSync('public/icon.svg', 'utf8'), readFileSync(icon, 'utf8'));
});
