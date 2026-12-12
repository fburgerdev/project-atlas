import { registerHooks } from 'node:module';

// Model the independent unit across Atlas restarts. Exercise normal service
// verification before injecting a failure exactly at the stop boundary.
async function inspectStandaloneLyra({dataDirs, inspectLibrary}) {
  if (!process.env.FIXTURE_STANDALONE || fsSync.existsSync(path.join(process.env.ATLAS_DATA,'fixture-standalone-stopped')))
    return null;
  return {unit:'app-music-ai.service', dir:dataDirs[0], snapshot:(await inspectLibrary(dataDirs[0])).snapshot};
}

async function verifyLyraService(options) {
  await originalService(options);
  if (options.adoption && process.env.FIXTURE_STANDALONE) {
    const stopped = path.join(process.env.ATLAS_DATA,'fixture-standalone-stopped');
    if (!fsSync.existsSync(stopped)) {
      fsSync.writeFileSync(stopped,'1');
      if (process.env.FIXTURE_INTERRUPT) throw new Error('fixture interrupted after service stop');
    }
  }
}

registerHooks({load(url, context, next) {
  const loaded = next(url, context);
  let replacement;
  if (url.endsWith('/director-readiness.mjs')) replacement = verifyLyraService;
  if (url.endsWith('/lyra-adoption.mjs')) replacement = inspectStandaloneLyra;
  if (!replacement) return loaded;
  const source = String(loaded.source).replace('export async function '+replacement.name, 'async function originalService') +
    "\nimport fsSync from 'node:fs';\nexport " + replacement.toString();
  return {...loaded, source};
}});
