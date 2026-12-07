import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readAreas } from '../brainareas.mjs';

test('areas come from Core/Areas in the order of the Projects Index', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'atlas-areas-'));
  const core = path.join(dir, 'apps', 'mnemo', 'Core');
  mkdirSync(path.join(core, 'Areas'), { recursive: true });
  mkdirSync(path.join(core, 'Projects'), { recursive: true });
  writeFileSync(path.join(core, 'Areas', 'Maths.md'), 'goal: pass\n');
  writeFileSync(path.join(core, 'Areas', 'KStW.md'), 'goal: win the canteens\nstarted x\n');
  writeFileSync(path.join(core, 'Areas', 'Zeta.md'), '');
  writeFileSync(path.join(core, 'Projects', 'Projects Index.md'), '# Projects Index\n\n## [[KStW]]\n\n## [[Maths]]\n\n## No area\n');
  const areas = await readAreas(dir);
  assert.deepEqual(areas, [{ name: 'KStW', goal: 'win the canteens' }, { name: 'Maths', goal: 'pass' }, { name: 'Zeta', goal: '' }]);
  assert.equal(await readAreas(path.join(dir, 'nothing')), null);
});
