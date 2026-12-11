import assert from 'node:assert/strict';

// Enumerate the service's actual dispatch table and its peer clients independently
// of the catalog. Keep any administrative/UI-only exclusions explicit in that app.
export function assertOperationCoverage(catalog, inventory) {
  function signature({from, to, method, route}) {
    return [from, to, method, route].join(' ');
  }
  assert.deepEqual(catalog.operations.map(signature).sort(), inventory.map(signature).sort(),
    'Update the inspector catalog or its audited service inventory');
}
