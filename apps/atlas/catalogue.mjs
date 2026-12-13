// Registry IDs predate several app names. Only replace descriptions shipped for that ID.
const previousDescriptions = {
  agora: ["People and teams"],
  athena: ["GTD productivity management"],
  atlas: ["This workspace", "The workspace: devices, connections, apps and the contracts between them"],
  chronos: ["The calendar", "The calendar, the single source of truth for his time"],
  dio: ["Films, series and videos"],
  hermes: ["Mail, read and sorted"],
  dot: ["Threads, inbox and the brain"],
  ktesios: ["Private server files and their versions"],
  echo: ["Music", "Music: a Discovery playlist every morning, and swiping"],
  mnemo: ["The brain, read", "The brain, read: search, notes, links, context and history"],
  browser: ["The browser"],
  talos: ["Approved implementation plans and builds", "Implementation plans and builds"],
};

export function reconcileCatalogue(registry, shippedApps) {
  const saved = new Map(registry.apps.map(app => [app.id, app]));
  for (const shipped of shippedApps) {
    const app = saved.get(shipped.id);
    if (app?.id === 'deadalus' && app.name === 'Deadalus' && app.path === shipped.path)
      app.name = shipped.name;
    if (!app) {
      registry.apps.push(structuredClone(shipped));
    } else if (app.about == null || previousDescriptions[app.id]?.includes(app.about)) {
      app.about = shipped.about;
    }
  }
  return registry;
}
