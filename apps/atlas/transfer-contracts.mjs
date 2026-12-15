// Reviewed runner entry points and portable state. A manifest opts in to a
// contract, but cannot expand its file permissions or opt arbitrary code in.
const contracts = new Map([
  ['athena', { lifecycle:'athena-ipc-v1', dataEnv:'ATHENA_DATA',
    localFiles:/^gtd-before-(area-parents|wait-correction|compaction)\.json$/,
    files:/^(trees\/[a-zA-Z0-9][a-zA-Z0-9-]*\/AGENT\.md|calendar\.json|consumer\.json|waiting\.json|dashboard-history\.json|(trees|workflows)\/[a-z0-9][a-z0-9-]*\.json)$/,
    directories:/^(trees|trees\/[a-zA-Z0-9][a-zA-Z0-9-]*|workflows)$/ }],
  ['lyra', { lifecycle:'lyra-ipc-v1', dataEnv:'MUSIC_DATA', entry:'server/index.js', publication:true }],
  ['agora', { dataEnv:'AGORA_DATA', loginEnv:'AGORA_OWNER_LOGIN' }],
  ['chronos', { dataEnv:'CHRONOS_DATA', localFiles:/^calendar-before-outbound\.json$/, files:/^(calendar|entries|calendar-sync|calendar-transfer|consumer)\.json$/ }],
  ['deadalus', { loginEnv:'DAEDALUS_OWNER_LOGIN', files:/^((consumer|echo-publication|threads|decisions)\.json|Artifacts\/(?:[^/]+\/)*[^/]+\.md)$/,
    directories:/^Artifacts(?:\/[^/]+)*$/,
    // Daedalus seeds its folder from the entire brain Artifacts directory,
    // but reads and publishes only visible Markdown. Keep attachments local.
    localFiles:/^(?:\.DS_Store|Thumbs\.db|desktop\.ini|(?:consumer|echo-publication|threads|decisions)\.json\.tmp|Artifacts\/(?:.*\/)?(?:\.[^/]+|(?![^/]*\.md$)[^/]+))$/,
    localDirectories:/^(?:Artifacts\.[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}|Artifacts\/(?:.*\/)?\.(?:obsidian|trash|idea|vscode))$/,
    note:'Markdown and thread feedback move. Attachments and editor settings stay on each device.' }],
  ['dio', {}],
  // The externally installed inbox owns a mixed private directory. Only
  // its portable conversation records and text artifacts are in scope.
  ['hestia', { lifecycle:'hestia-ipc-v1', dataEnv:'APP_AI_DATA', entry:'server/index.js',
    privateProfile:true, browserSocket:'/walk/ws', maxBytes:128 << 20,
    files:/^((?:state|hermes-inbox(?:-other|-gmail-[a-f0-9]+)?|repairs|someday-labels)\.json|(?:plan|usage)\.jsonl|(?:scratchpad|notes-for-claude)\.md|athena-waiting-active|chronos-origin|threads\/[^/]+\/(?:(?:thread|artifacts)\.json|messages\.jsonl|(?:artifacts|versions)\/[^/]+\.(?:md|html|svg|txt|rtf|json))|(?:cards|drafts|reports|queue|talos|codekit-data)\/[^/]+\.(?:jsonl?|md)|(?:extractions|project-files)\/[^/]+\/[^/]+\.(?:json|md|html|svg|txt))$/,
    directories:/^(threads(?:\/[^/]+(?:\/(artifacts|versions))?)?|cards|drafts|reports|queue|talos|codekit-data|(?:extractions|project-files)(?:\/[^/]+)?)$/,
    note:'Move idle conversations and text artifacts. The assigned ChatGPT account follows Hestia and must be signed in on the destination. Same-account peers can fill in a missing Google connection. Uploads and working copies stay local.' }],
  ['hermes', { dataEnv:'HERMES_DATA', compressed:true, maxBytes:128 << 20,
    files:/^(?:(consumer|items|messages|contacts|contact-corrections|inbox-feed\/\d+)\.json|(?:Conversations\/(?:Gmail|Outlook)\/[^/]+\/\d{4}|Junk\/\d{4}-\d{2})\/[^/]+\.mail)$/,
    directories:/^(?:inbox-feed|Conversations(?:\/(?:Gmail|Outlook)(?:\/[^/]+(?:\/\d{4})?)?)?|Junk(?:\/\d{4}-\d{2})?)$/, localFiles:/^(tokens\.css|whatsapp\.on)$/, localDirectory:'whatsapp-auth',
    note:'Mail and chat history move. Account connections and WhatsApp linking stay on each device.' }],
  ['ktesios', { loginEnv:'KTESIOS_OWNER_LOGIN', serviceOnly:true, note:'Only the service moves. Private folders, files and version history stay on each device.' }],
  ['mnemo', { serviceOnly:true, note:'The reader uses the destination’s brain. The vault stays in the data home.' }],
  ['talos', { loginEnv:'TALOS_OWNER_LOGIN', note:'The dashboard moves. The plan ledger stays with the Hestia executor.' }],
]);
// Derived checkpoint folders can be present in a freshly seeded profile.
// They never override a live owner's records during a handover.
const generated = {
  athena:/^(trees\/GTD|System)$/,
  chronos:/^(Calendars|System)$/,
  hermes:/^(Contacts|Conversations\/WhatsApp)$/,
  deadalus:/^Hestia$/,
  hestia:/^(threads\/\d{4}|Recovered)$/
};
export const checkpointFolder=(app,rel)=>generated[app]?.test(rel);
export const transferApps = [...contracts.keys()];
export const contractFor = name => contracts.get(name);
export const supervised = name => contracts.has(name);
export const supportsTransferData = name => contracts.has(name) && !contracts.get(name).publication;
export const lifecycleFor = name => contracts.get(name)?.lifecycle || 'http-ipc-v1';
