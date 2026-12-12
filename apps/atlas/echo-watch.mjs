import { watch } from 'node:fs';
import path from 'node:path';

// Watch the actual publication inputs. Recursive watches on a whole restore
// mirror would include transient files, credentials and Hestia tool logs.
export function watchEchoSources(root, changed, log) {
  const handles = [];
  function observe(relative, recursive, accepts) {
    try {
      const watcher = watch(path.join(root, relative), { recursive, persistent: false }, (_event, file) => {
        if (!file || accepts(String(file).replaceAll('\\', '/'))) {
          try { changed(); } catch (error) { log('Echo change signal:', error.message); }
        }
      });
      watcher.on('error', error => log('Echo watcher:', error.message));
      handles.push(watcher);
    } catch (error) { if (error.code !== 'ENOENT') log('Echo watcher:', error.message); }
  }
  for (const layer of ['Agent', 'Archive', 'Artifacts', 'Brain', 'Browsing', 'Claude', 'Contacts', 'Core', 'Files', 'Messages', 'Threads', 'Work']) {
    observe('apps/mnemo/' + layer, true, name => !name.endsWith('.tmp'));
  }
  for (const [app, names] of Object.entries({
    athena: [], chronos: ['entries.json','calendar.json'], deadalus: [], hermes: ['items.json', 'messages.json','contacts.json'], hestia: [], odysseus: [],
  })) {
    observe('apps/' + app, false, name => name === 'echo-publication.json' || names.includes(name));
  }
  for (const dir of ['workflows', 'trees']) observe('apps/athena/' + dir, false, name => name.endsWith('.json'));
  return () => { for (const watcher of handles) watcher.close(); };
}
