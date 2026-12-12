// A user-selected pause can have any condition, including identical wording.
// Only the marker set here authorizes automatic reactivation.
export function maintainProjects(tree, definition) {
  const spec = definition.types.project;
  if (!spec?.transitions?.active?.includes('paused') || !spec.transitions.paused?.includes('active')) return false;
  const actionable = new Set(tree.nodes.filter(n => n.type === 'next-action' && n.state === 'active' && !n.archived)
    .map(n => n.parent));
  const pending = new Map();
  let changed = false;
  for (const project of tree.nodes) {
    if (project.type !== 'project' || project.archived) continue;
    if (project.state === 'active' && !actionable.has(project.id)) {
      project.state = 'paused';
      project.condition = 'Needs a next action';
      project.pausedForAction = true;
      changed = true;
    } else if (project.state === 'paused' && project.pausedForAction && actionable.has(project.id)) {
      project.state = 'active';
      delete project.condition;
      delete project.pausedForAction;
      changed = true;
    }
    if (project.pausedForAction && project.state === 'paused') pending.set(project.id, project);
  }
  for (const [id, request] of Object.entries(tree.echo?.requests || {})) {
    if (!request.firstActionFor) continue;
    const project = pending.get(request.firstActionFor);
    if (!project) {
      delete tree.echo.requests[id];
      changed = true;
    } else {
      const question = 'What is the first action for “' + project.title + '”?';
      if (request.question !== question) {
        request.question = question;
        changed = true;
      }
    }
  }
  return changed;
}

// Only newly requested projects get a question. Pausing an imported project
// or completing the last action should never generate a flood of inbox cards.
export function askFirstAction(tree, id, record) {
  const key = 'first-action-' + id;
  tree.echo.requests[key] = { id:key, firstActionFor:id, source:record.source, sourceId:record.id,
    reason:'The project is paused until it has a next action.' };
}
