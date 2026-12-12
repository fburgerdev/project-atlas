// Reviewed runner entry points and portable state. A manifest opts in to a
// contract, but cannot expand its file permissions or opt arbitrary code in.
const contracts = new Map([
  ['athena', { lifecycle:'athena-ipc-v1', dataEnv:'ATHENA_DATA',
    files:/^(consumer\.json|waiting\.json|dashboard-history\.json|(trees|workflows)\/[a-z0-9][a-z0-9-]*\.json)$/,
    directories:/^(trees|workflows)$/ }],
  ['lyra', { lifecycle:'lyra-ipc-v1', dataEnv:'MUSIC_DATA', entry:'server/index.js', publication:true }],
  ['agora', { dataEnv:'AGORA_DATA' }],
  ['chronos', { dataEnv:'CHRONOS_DATA', files:/^(calendar|entries|calendar-sync|consumer)\.json$/ }],
  ['deadalus', { loginEnv:'DAEDALUS_OWNER_LOGIN', files:/^((consumer|echo-publication|threads)\.json|Artifacts\/(?:[^/]+\/)*[^/]+\.md)$/,
    directories:/^Artifacts(?:\/[^/]+)*$/ }],
  ['dio', {}],
  ['hermes', { dataEnv:'HERMES_DATA',
    files:/^(consumer|items|messages|contacts|contact-corrections|inbox-feed\/\d+)\.json$/,
    directories:/^inbox-feed$/, localFiles:/^(tokens\.css|whatsapp\.on)$/, localDirectory:'whatsapp-auth',
    note:'Mail and chat history move. Account connections and WhatsApp linking stay on each device.' }],
  ['ktesios', { loginEnv:'KTESIOS_OWNER_LOGIN', serviceOnly:true, note:'Only the service moves. Private folders, files and version history stay on each device.' }],
  ['mnemo', { serviceOnly:true, note:'The reader uses the destination’s brain. The vault stays in the data home.' }],
  ['talos', { loginEnv:'TALOS_OWNER_LOGIN', note:'The dashboard moves. The plan ledger stays with the Hestia executor.' }],
]);
export const transferApps = [...contracts.keys()];
export const contractFor = name => contracts.get(name);
export const supervised = name => contracts.has(name);
export const supportsTransferData = name => contracts.has(name) && !contracts.get(name).publication;
export const lifecycleFor = name => contracts.get(name)?.lifecycle || 'http-ipc-v1';
