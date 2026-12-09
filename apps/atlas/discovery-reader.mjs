// Isolated discovery-only instance for same-machine testing. No installs, Git or service runner.
import http from 'node:http';
import { mkdir } from 'node:fs/promises';
import { cachedDirectory, discoveryRoute } from './discovery.mjs';

const { ATLAS_DATA, ATLAS_PORT, ATLAS_COORDINATOR } = process.env;
if (!ATLAS_DATA || !ATLAS_PORT || !ATLAS_COORDINATOR) throw new Error('Set ATLAS_DATA, ATLAS_PORT and ATLAS_COORDINATOR');
const coordinator = new URL(ATLAS_COORDINATOR);
if (coordinator.hostname !== '127.0.0.1') throw new Error('Use a same-machine test coordinator');
await mkdir(ATLAS_DATA, { recursive: true });
const directory = cachedDirectory(coordinator, ATLAS_DATA);
const server = http.createServer((req, res) => discoveryRoute(req, res, req.url.split('?')[0], directory));
server.listen(Number(ATLAS_PORT), '127.0.0.1', () => {
  console.log('Discovery reader on port ' + server.address().port);
  if (process.send) process.send({ listening: server.address().port });
});
