// A folder guide can define an ordinary tree without installing a workflow.
// Structured workflows retain their stricter transition checks.
export const treeKey=name=>/^[a-z0-9][a-z0-9-]*$/i.test(name) ? name.toLowerCase() : undefined;
export function guidedTree(instructions) {
  return {instructions,types:{
    branch:{parents:[null,'branch'],initial:'active',transitions:{active:['done'],done:['active']}},
    item:{parents:[null,'branch'],initial:'active',transitions:{active:['done'],done:['active']}}
  }};
}
