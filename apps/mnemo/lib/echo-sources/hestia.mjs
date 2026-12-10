import { parseMail } from '../../../hestia/server/mail.js';

// Hestia exports redacted conversations itself. Do not copy raw messages.jsonl:
// those files also hold tools, stack threads and automated prompts.
// The Atlas mirror holds Hestia's selected working files and shown drafts at
// checkpoint time. Skip completed projects, whose Work has moved to Archive.
export async function collectHestia(io, out) {
  const archived = new Set(await io.names('apps/mnemo/Archive/Work', true));
  for (const project of await io.names('apps/hestia/project-files', true)) {
    if (archived.has(project)) continue;
    const source = 'apps/hestia/project-files/' + project;
    for (const name of await io.names(source)) {
      if (!/\.md$/i.test(name) || name.startsWith('.') || name === 'Message.md') continue;
      const content = await io.text(source + '/' + name);
      if (content !== null && !parseMail(content)) out.files.push({ path: 'Work/' + project + '/' + name, content });
    }
  }
  for (const thread of await io.names('apps/hestia/threads', true)) {
    const source = 'apps/hestia/threads/' + thread;
    const meta = await io.json(source + '/thread.json');
    if (!meta || meta.stackOf || meta.kind === 'card') continue;
    const index = await io.json(source + '/artifacts.json');
    for (const [name, info] of Object.entries(index || {})) {
      if (!/^[^/\\:]+\.md$/i.test(name) || name.startsWith('.') || info.mail?.sentAt ||
          !['you', 'claude'].includes(info.versions?.at(-1)?.by)) continue;
      const content = await io.text(source + '/artifacts/' + name);
      if (parseMail(content)) out.files.push({ path: 'Artifacts/Mails/Hestia/' + thread + '/' + name, content });
    }
  }
}
