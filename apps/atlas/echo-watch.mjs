import { watch } from 'node:fs';
import path from 'node:path';

const layers = ['Agent', 'Archive', 'Artifacts', 'Brain', 'Browsing', 'Claude', 'Contacts', 'Core', 'Files', 'Messages', 'Threads', 'Work'];
const sources = {
  athena: ['calendar.json'], chronos: ['entries.json','calendar.json'], deadalus: [],
  hermes: ['items.json','messages.json','contacts.json'], hestia: [], odysseus: [],
};

// A new data home can start before any of the publishers have created their
// folders. Watch their parents too, and rebind after a restore replaces a tree.
export function watchEchoSources(root, changed, log, { paired = false } = {}) {
  const handles = [];
  let stopped = false, refresh;
  function close() {
    for (const watcher of handles.splice(0)) watcher.close();
  }
  function observe(relative, recursive, accepts, rebind = false) {
    if (paired) relative = relative.replace(/^apps(?=\/|$)/, 'paired-apps');
    try {
      const watcher = watch(path.join(root, relative), { recursive, persistent:false }, (_event,file) => {
        if (stopped || (file && !accepts(String(file).replaceAll('\\','/')))) return;
        if (rebind && !refresh) refresh = setTimeout(() => {
          refresh = null;
          close();
          attach();
          signal();
        },50).unref();
        signal();
      });
      watcher.on('error',error => log('Echo watcher:',error.message));
      handles.push(watcher);
    } catch (error) { if (error.code !== 'ENOENT') log('Echo watcher:',error.message); }
  }
  function signal() {
    try { changed(); } catch (error) { log('Echo change signal:',error.message); }
  }
  function attach() {
    observe('apps',false,name => name === 'mnemo' || Object.hasOwn(sources,name),true);
    observe('apps/mnemo',false,name => layers.includes(name),true);
    for (const layer of layers) observe('apps/mnemo/' + layer,true,name => !name.endsWith('.tmp'));
    for (const [app,names] of Object.entries(sources))
      observe('apps/' + app,false,name => name === 'echo-publication.json' || names.includes(name));
    const treeDirs = ['workflows','trees'];
    observe('apps/athena',false,name => treeDirs.includes(name),true);
    for (const dir of treeDirs) observe('apps/athena/' + dir,false,name => name.endsWith('.json'));
  }
  attach();
  return () => { stopped = true; clearTimeout(refresh); close(); };
}
